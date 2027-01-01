package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/solean/ponder/internal/checkpoint"
	"modernc.org/sqlite"
	sqlite3 "modernc.org/sqlite/lib"
)

// ErrNotPonderBackup means a file chosen for restore isn't a Ponder database.
var ErrNotPonderBackup = errors.New("that file isn't a Ponder backup")

// ErrBackupDamaged means a file chosen for restore failed SQLite's integrity check.
var ErrBackupDamaged = errors.New("that backup is damaged and can't be restored")

// ErrSameFileAsDatabase means a backup or restore named the live database itself.
var ErrSameFileAsDatabase = errors.New("choose a file other than the database Ponder is using")

// keepOnDeleteAll lists tables exempt from wholesale deletion. We reset
// parser state and account names separately so cursors and maintenance
// markers survive alongside the reference caches.
var keepOnDeleteAll = map[string]bool{
	"ingest_state":        true,
	"app_metadata":        true,
	"card_catalog":        true,
	"card_name_misses":    true,
	"card_types":          true,
	"card_metadata":       true,
	"card_previews":       true,
	"card_stat_snapshots": true,
	"set_catalog":         true,
}

// DatabasePath is the file the store's main database lives in, or "" for an
// in-memory database.
func (s *Store) DatabasePath(ctx context.Context) (string, error) {
	var path string
	if err := s.db.QueryRowContext(ctx, `SELECT file FROM pragma_database_list WHERE name = 'main'`).Scan(&path); err != nil {
		return "", fmt.Errorf("locate database file: %w", err)
	}
	return path, nil
}

// BackupTo writes a consistent copy of the database to dest, replacing any
// file there. VACUUM INTO reads through the WAL, so the copy has every
// committed row even while the WAL hasn't been checkpointed into the main file.
func (s *Store) BackupTo(ctx context.Context, dest string) error {
	dest, err := filepath.Abs(dest)
	if err != nil {
		return err
	}
	if err := s.refuseLiveDatabase(ctx, dest); err != nil {
		return err
	}
	return vacuumInto(ctx, s.db, dest)
}

// SafetyBackup copies the database into the backups folder beside it before a
// restore or delete replaces its contents. Earlier copies stay until
// PruneSafetyBackups, which callers run once the change has succeeded. It
// returns "" for an in-memory database.
func (s *Store) SafetyBackup(ctx context.Context, reason string) (string, error) {
	path, err := s.DatabasePath(ctx)
	if err != nil || path == "" {
		return "", err
	}
	dir, stem := safetyBackupName(path, reason)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	dest := filepath.Join(dir, fmt.Sprintf("%s-%s.db", stem, time.Now().UTC().Format("20060102-150405.000")))
	if err := vacuumInto(ctx, s.db, dest); err != nil {
		return "", err
	}
	return dest, nil
}

// PruneSafetyBackups deletes the safety backups SafetyBackup made for reason,
// except the files named in keep.
func (s *Store) PruneSafetyBackups(ctx context.Context, reason string, keep ...string) error {
	path, err := s.DatabasePath(ctx)
	if err != nil || path == "" {
		return err
	}
	// Compare files rather than paths, which can differ for the same file
	// through a symlink or on a case-insensitive disk.
	var kept []os.FileInfo
	for _, name := range keep {
		info, err := os.Stat(name)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		kept = append(kept, info)
	}
	dir, stem := safetyBackupName(path, reason)
	names, err := backupNames(dir, stem)
	if err != nil {
		return err
	}
	for _, name := range names {
		backup := filepath.Join(dir, name)
		info, err := os.Stat(backup)
		if err != nil {
			return err
		}
		if slices.ContainsFunc(kept, func(k os.FileInfo) bool { return os.SameFile(k, info) }) {
			continue
		}
		if err := os.Remove(backup); err != nil {
			return err
		}
	}
	return nil
}

// safetyBackupName returns the folder and name stem of the safety backups made
// for reason. The reason leads the name so the pre-migration backups' pruning,
// which matches "<stem>-", never mistakes these for its own.
func safetyBackupName(databasePath, reason string) (dir, stem string) {
	base := filepath.Base(databasePath)
	return filepath.Join(filepath.Dir(databasePath), "backups"),
		reason + "-" + strings.TrimSuffix(base, filepath.Ext(base))
}

// PreparedRestore is a checked, upgraded copy of a backup, ready to replace
// the database's contents. It no longer needs the file it came from.
type PreparedRestore struct {
	store *Store
	dir   string
	path  string
}

// PrepareRestore copies the backup at src beside the database and brings the
// copy up to this build's schema, so a damaged, foreign, or newer-version file
// is refused before anything live changes. Callers must Close the result.
func (s *Store) PrepareRestore(ctx context.Context, src string) (*PreparedRestore, error) {
	src, err := filepath.Abs(src)
	if err != nil {
		return nil, err
	}
	if err := s.refuseLiveDatabase(ctx, src); err != nil {
		return nil, err
	}
	livePath, err := s.DatabasePath(ctx)
	if err != nil {
		return nil, err
	}
	stageDir := os.TempDir()
	if livePath != "" {
		stageDir = filepath.Dir(livePath)
	}
	// A folder of its own also catches the backups folder that upgrading an
	// older backup's schema writes beside it.
	dir, err := os.MkdirTemp(stageDir, ".restore-*")
	if err != nil {
		return nil, err
	}
	prepared := &PreparedRestore{store: s, dir: dir, path: filepath.Join(dir, "restore.db")}
	if err := prepared.stage(ctx, src); err != nil {
		_ = prepared.Close()
		return nil, err
	}
	return prepared, nil
}

// Close deletes the prepared copy.
func (p *PreparedRestore) Close() error {
	return os.RemoveAll(p.dir)
}

func (p *PreparedRestore) stage(ctx context.Context, src string) error {
	if err := stageBackup(ctx, src, p.path); err != nil {
		return err
	}
	if err := migrateStaged(ctx, p.path); err != nil {
		return err
	}

	var livePageSize int64
	if err := p.store.db.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&livePageSize); err != nil {
		return fmt.Errorf("read page size: %w", err)
	}
	stagedPageSize, err := filePageSize(ctx, p.path)
	if err != nil {
		return err
	}
	// A WAL database can't change its page size, so the backup API refuses a
	// source whose pages differ. Ponder never changes the default.
	if stagedPageSize != livePageSize {
		return fmt.Errorf("the backup uses %d-byte pages but this database uses %d-byte pages", stagedPageSize, livePageSize)
	}
	return nil
}

// Apply replaces the database's contents with the prepared copy through
// SQLite's backup API in one write transaction, so the open connection pool
// stays valid and every reader sees either all of the old data or all of the
// new.
//
// Callers must stop anything else that writes (log ingest) first.
func (p *PreparedRestore) Apply(ctx context.Context) error {
	release, err := p.store.AcquireWriter(ctx)
	if err != nil {
		return err
	}
	defer release()
	conn, err := p.store.db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire restore connection: %w", err)
	}
	defer conn.Close()

	return conn.Raw(func(driverConn any) error {
		restorer, ok := driverConn.(interface {
			NewRestore(srcURI string) (*sqlite.Backup, error)
		})
		if !ok {
			return fmt.Errorf("sqlite driver does not support restore")
		}
		backup, err := restorer.NewRestore(p.path)
		if err != nil {
			return fmt.Errorf("start restore: %w", err)
		}
		// -1 copies every page in one step, under one write lock.
		if _, err := backup.Step(-1); err != nil {
			_ = backup.Finish()
			return fmt.Errorf("restore database: %w", err)
		}
		if err := backup.Finish(); err != nil {
			return fmt.Errorf("finish restore: %w", err)
		}
		return nil
	})
}

// DeleteAllData clears every table of tracked history (matches, games,
// replays, decks, drafts, events, economy, rank, AI reviews, raw log events)
// and the account names, then compacts the file so the deleted rows don't
// linger in free pages. Card reference caches and log offsets stay; see
// keepOnDeleteAll.
//
// Callers must stop anything else that writes (log ingest) first.
func (s *Store) DeleteAllData(ctx context.Context) error {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return err
	}
	defer release()

	conn, err := s.db.Conn(ctx)
	if err != nil {
		return fmt.Errorf("acquire delete connection: %w", err)
	}
	defer conn.Close()

	tables, err := deletableTables(ctx, conn)
	if err != nil {
		return err
	}

	// Deleting parents and children in any order needs foreign keys off, and
	// the pragma is a no-op inside a transaction.
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		return fmt.Errorf("disable foreign keys: %w", err)
	}
	defer func() { _, _ = conn.ExecContext(context.WithoutCancel(ctx), `PRAGMA foreign_keys = ON`) }()

	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin delete: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, table := range tables {
		if _, err := tx.ExecContext(ctx, `DELETE FROM `+quoteIdentifier(table)); err != nil {
			return fmt.Errorf("clear %s: %w", table, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM app_metadata WHERE key LIKE ? ESCAPE '\'`,
		strings.ReplaceAll(appMetadataPlayerNameKey, "_", `\_`)+"%"); err != nil {
		return fmt.Errorf("clear account names: %w", err)
	}
	if err := resetIngestCheckpoints(ctx, tx); err != nil {
		return fmt.Errorf("reset ingest checkpoints: %w", err)
	}
	// New rows start from id 1 again, as in a new database.
	var hasSequence bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'sqlite_sequence')`).Scan(&hasSequence); err != nil {
		return fmt.Errorf("check sqlite_sequence: %w", err)
	}
	if hasSequence {
		for _, table := range tables {
			if _, err := tx.ExecContext(ctx, `DELETE FROM sqlite_sequence WHERE name = ?`, table); err != nil {
				return fmt.Errorf("reset %s ids: %w", table, err)
			}
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit delete: %w", err)
	}

	if _, err := conn.ExecContext(ctx, `VACUUM`); err != nil {
		return fmt.Errorf("compact database: %w", err)
	}
	var busy, logFrames, checkpointed int64
	_ = conn.QueryRowContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`).Scan(&busy, &logFrames, &checkpointed)
	return nil
}

func resetIngestCheckpoints(ctx context.Context, tx *sql.Tx) error {
	// Arena may still send updates for the last match in each log or a
	// second result for a match awaiting rank. Ignore those across files.
	checkpoints, err := parserCheckpoints(ctx, tx)
	if err != nil {
		return err
	}
	deleted := make(checkpoint.DeletedMatches)
	var prior checkpoint.DeletedMatches
	for _, data := range checkpoints {
		var wire struct {
			ActiveMatchID           string
			PendingCompletedMatches []string
			DeletedMatchHashes      checkpoint.DeletedMatches
		}
		if !checkpoint.Decode(data, &wire) {
			continue
		}
		deleted.Add(wire.ActiveMatchID)
		for _, matchID := range wire.PendingCompletedMatches {
			deleted.Add(matchID)
		}
		if len(wire.DeletedMatchHashes) != 0 {
			prior = wire.DeletedMatchHashes
		}
	}
	// Deleting twice before the next match must not reopen the first one.
	if len(deleted) == 0 {
		deleted = prior
	}

	// A missing or invalid context means a legacy cursor: the parser would
	// reconstruct all the deleted state from the prefix on its next read.
	empty := fmt.Sprintf(`{"Version":%d}`, checkpoint.Version)
	if _, err := tx.ExecContext(ctx, `UPDATE ingest_state SET context_json = ?`, empty); err != nil {
		return err
	}
	if len(deleted) == 0 {
		_, err := tx.ExecContext(ctx, `DELETE FROM app_metadata WHERE key = 'parser_checkpoint'`)
		return err
	}
	data, err := json.Marshal(struct {
		Version            int
		DeletedMatchHashes checkpoint.DeletedMatches
	}{checkpoint.Version, deleted})
	if err != nil {
		return err
	}
	return saveParserCheckpoint(ctx, tx, string(data))
}

func deletableTables(ctx context.Context, conn *sql.Conn) ([]string, error) {
	rows, err := conn.QueryContext(ctx, `
		SELECT name FROM sqlite_master
		WHERE type = 'table' AND name NOT LIKE 'sqlite\_%' ESCAPE '\'
		ORDER BY name
	`)
	if err != nil {
		return nil, fmt.Errorf("list tables: %w", err)
	}
	defer rows.Close()
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, fmt.Errorf("scan table name: %w", err)
		}
		if !keepOnDeleteAll[name] {
			tables = append(tables, name)
		}
	}
	return tables, rows.Err()
}

func quoteIdentifier(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func (s *Store) refuseLiveDatabase(ctx context.Context, path string) error {
	live, err := s.DatabasePath(ctx)
	if err != nil {
		return err
	}
	if live == "" {
		return nil
	}
	if filepath.Clean(live) == filepath.Clean(path) {
		return ErrSameFileAsDatabase
	}
	liveInfo, liveErr := os.Stat(live)
	pathInfo, pathErr := os.Stat(path)
	if liveErr == nil && pathErr == nil && os.SameFile(liveInfo, pathInfo) {
		return ErrSameFileAsDatabase
	}
	return nil
}

// vacuumInto writes a compacted, consistent copy of q's main database to dest,
// replacing any file there only once the copy is complete.
func vacuumInto(ctx context.Context, q interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}, dest string) error {
	partial, err := reserveTempPath(filepath.Dir(dest), "."+filepath.Base(dest)+"-*.partial")
	if err != nil {
		return err
	}
	if _, err := q.ExecContext(ctx, `VACUUM INTO ?`, partial); err != nil {
		_ = os.Remove(partial)
		return fmt.Errorf("copy database: %w", err)
	}
	if err := os.Rename(partial, dest); err != nil {
		_ = os.Remove(partial)
		return err
	}
	return nil
}

// reserveTempPath returns an unused path in dir. VACUUM INTO refuses to write
// over an existing file, so the placeholder is removed again.
func reserveTempPath(dir, pattern string) (string, error) {
	file, err := os.CreateTemp(dir, pattern)
	if err != nil {
		return "", err
	}
	path := file.Name()
	_ = file.Close()
	if err := os.Remove(path); err != nil {
		return "", err
	}
	return path, nil
}

// openReadOnly opens a database file without writing to it, so a backup the
// user picked is never changed by being restored.
func openReadOnly(path string) (*sql.DB, error) {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path), RawQuery: "mode=ro&_pragma=busy_timeout(5000)"}
	database, err := sql.Open("sqlite", u.String())
	if err != nil {
		return nil, err
	}
	database.SetMaxOpenConns(1)
	return database, nil
}

// stageBackup checks that src is an intact Ponder database this build can
// open, then copies it to dest, folding in any WAL beside it.
func stageBackup(ctx context.Context, src, dest string) error {
	if info, err := os.Stat(src); err != nil {
		return err
	} else if info.IsDir() {
		return ErrNotPonderBackup
	}
	source, err := openReadOnly(src)
	if err != nil {
		return err
	}
	defer source.Close()

	var check string
	if err := source.QueryRowContext(ctx, `PRAGMA quick_check`).Scan(&check); err != nil {
		return backupReadError("check backup", err)
	}
	if check != "ok" {
		return ErrBackupDamaged
	}

	var ponderTables int
	if err := source.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM sqlite_master
		WHERE type = 'table' AND name IN ('matches', 'ingest_state', 'app_metadata')
	`).Scan(&ponderTables); err != nil {
		return backupReadError("check backup tables", err)
	}
	if ponderTables != 3 {
		return ErrNotPonderBackup
	}
	version, err := readSchemaVersion(ctx, source)
	if err != nil {
		return err
	}
	if version > SchemaVersion() {
		return &NewerSchemaError{Version: version, Supported: SchemaVersion()}
	}

	if _, err := source.ExecContext(ctx, `VACUUM INTO ?`, dest); err != nil {
		return backupReadError("copy backup", err)
	}
	return nil
}

// backupReadError turns SQLite's errors about the file itself into ones that
// tell the user to pick another.
func backupReadError(action string, err error) error {
	var sqliteErr *sqlite.Error
	if errors.As(err, &sqliteErr) {
		// The low byte is the primary code; the rest narrows it down.
		switch sqliteErr.Code() & 0xff {
		case sqlite3.SQLITE_NOTADB:
			return ErrNotPonderBackup
		case sqlite3.SQLITE_CORRUPT:
			return ErrBackupDamaged
		}
	}
	return fmt.Errorf("%s: %w", action, err)
}

// migrateStaged brings a staged backup up to this build's schema and runs the
// launch repairs on it, as Init would on the next launch.
func migrateStaged(ctx context.Context, path string) error {
	staged, err := Open(path)
	if err != nil {
		return err
	}
	defer staged.Close()
	if err := Init(ctx, staged); err != nil {
		return fmt.Errorf("upgrade backup: %w", err)
	}
	// Fold the WAL into the file the backup API reads.
	if _, err := staged.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`); err != nil {
		return fmt.Errorf("checkpoint staged backup: %w", err)
	}
	return nil
}

func filePageSize(ctx context.Context, path string) (int64, error) {
	database, err := openReadOnly(path)
	if err != nil {
		return 0, err
	}
	defer database.Close()
	var size int64
	if err := database.QueryRowContext(ctx, `PRAGMA page_size`).Scan(&size); err != nil {
		return 0, fmt.Errorf("read backup page size: %w", err)
	}
	return size, nil
}
