package db

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// openDataFilesTestStore opens an initialized database with the normal
// four-connection pool, so restore runs against other pooled connections the
// way it does in the app.
func openDataFilesTestStore(t *testing.T) (*sql.DB, *Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "ponder.db")
	database, err := Open(path)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := Init(context.Background(), database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	return database, NewStore(database), path
}

func restoreFrom(ctx context.Context, store *Store, src string) error {
	prepared, err := store.PrepareRestore(ctx, src)
	if err != nil {
		return err
	}
	defer prepared.Close()
	return prepared.Apply(ctx)
}

func insertTestMatch(t *testing.T, database *sql.DB, arenaID string) {
	t.Helper()
	if _, err := database.Exec(`
		INSERT INTO matches (arena_match_id, event_name, opponent_name, started_at, result, created_at, updated_at)
		VALUES (?, 'Ladder', 'Opp', '2026-11-01T10:00:00Z', 'win', 'now', 'now')
	`, arenaID); err != nil {
		t.Fatalf("insert match %s: %v", arenaID, err)
	}
}

func matchIDs(t *testing.T, database *sql.DB) []string {
	t.Helper()
	rows, err := database.Query(`SELECT arena_match_id FROM matches ORDER BY arena_match_id`)
	if err != nil {
		t.Fatalf("list matches: %v", err)
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	return ids
}

func tableRowCount(t *testing.T, database *sql.DB, table string) int {
	t.Helper()
	var n int
	if err := database.QueryRow(`SELECT COUNT(*) FROM ` + quoteIdentifier(table)).Scan(&n); err != nil {
		t.Fatalf("count %s: %v", table, err)
	}
	return n
}

func TestBackupToIncludesUncheckpointedWAL(t *testing.T) {
	ctx := context.Background()
	database, store, _ := openDataFilesTestStore(t)
	// Keep the rows in the WAL: a copy of ponder.db alone would miss them.
	if _, err := database.Exec(`PRAGMA wal_autocheckpoint = 0`); err != nil {
		t.Fatal(err)
	}
	insertTestMatch(t, database, "in-wal")

	dest := filepath.Join(t.TempDir(), "backup.db")
	if err := os.WriteFile(dest, []byte("old file"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := store.BackupTo(ctx, dest); err != nil {
		t.Fatalf("BackupTo: %v", err)
	}

	backup, err := openReadOnly(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	if got := matchIDs(t, backup); len(got) != 1 || got[0] != "in-wal" {
		t.Fatalf("backup matches = %v, want [in-wal]", got)
	}
	leftovers, _ := filepath.Glob(filepath.Join(filepath.Dir(dest), "*.partial"))
	if len(leftovers) != 0 {
		t.Fatalf("partial files left behind: %v", leftovers)
	}
}

func TestBackupToRefusesLiveDatabase(t *testing.T) {
	_, store, path := openDataFilesTestStore(t)
	if err := store.BackupTo(context.Background(), path); !errors.Is(err, ErrSameFileAsDatabase) {
		t.Fatalf("BackupTo(live) error = %v, want ErrSameFileAsDatabase", err)
	}
}

func TestRestoreFromReplacesContents(t *testing.T) {
	ctx := context.Background()
	database, store, livePath := openDataFilesTestStore(t)
	insertTestMatch(t, database, "kept")
	backupPath := filepath.Join(t.TempDir(), "backup.db")
	if err := store.BackupTo(ctx, backupPath); err != nil {
		t.Fatalf("BackupTo: %v", err)
	}
	insertTestMatch(t, database, "after-backup")

	// Hold other pooled connections open across the restore, as API readers do.
	busy, err := database.Conn(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := restoreFrom(ctx, store, backupPath); err != nil {
		t.Fatalf("restore: %v", err)
	}
	var seen int
	if err := busy.QueryRowContext(ctx, `SELECT COUNT(*) FROM matches`).Scan(&seen); err != nil {
		t.Fatalf("query on a pooled connection after restore: %v", err)
	}
	_ = busy.Close()
	if seen != 1 {
		t.Fatalf("pooled connection sees %d matches, want 1", seen)
	}
	if got := matchIDs(t, database); len(got) != 1 || got[0] != "kept" {
		t.Fatalf("matches after restore = %v, want [kept]", got)
	}

	// Writes keep working, and nothing is left beside the database.
	insertTestMatch(t, database, "new")
	entries, _ := os.ReadDir(filepath.Dir(livePath))
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".restore-") {
			t.Fatalf("staging left behind: %s", entry.Name())
		}
	}
	// The source file is untouched.
	backup, err := openReadOnly(backupPath)
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	if got := matchIDs(t, backup); len(got) != 1 {
		t.Fatalf("backup file changed: %v", got)
	}
}

func TestRestoreFromUpgradesOlderSchema(t *testing.T) {
	ctx := context.Background()
	database, store, _ := openDataFilesTestStore(t)

	oldPath := filepath.Join(t.TempDir(), "old.db")
	old, err := Open(oldPath)
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateTo(ctx, old, migrations[:1]); err != nil {
		t.Fatalf("migrate old backup to v1: %v", err)
	}
	insertTestMatch(t, old, "from-v1")
	_ = old.Close()

	if err := restoreFrom(ctx, store, oldPath); err != nil {
		t.Fatalf("restore v1: %v", err)
	}
	version, err := readSchemaVersion(ctx, database)
	if err != nil {
		t.Fatal(err)
	}
	if version != SchemaVersion() {
		t.Fatalf("schema version after restore = %d, want %d", version, SchemaVersion())
	}
	if got := matchIDs(t, database); len(got) != 1 || got[0] != "from-v1" {
		t.Fatalf("matches after restore = %v", got)
	}
}

func TestRestoreFromRefusesBadFiles(t *testing.T) {
	ctx := context.Background()
	database, store, livePath := openDataFilesTestStore(t)
	insertTestMatch(t, database, "precious")
	dir := t.TempDir()

	text := filepath.Join(dir, "notes.txt")
	if err := os.WriteFile(text, bytes.Repeat([]byte("not sqlite "), 1000), 0o644); err != nil {
		t.Fatal(err)
	}
	other := filepath.Join(dir, "other.db")
	otherDB, err := Open(other)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := otherDB.Exec(`CREATE TABLE notes (body TEXT)`); err != nil {
		t.Fatal(err)
	}
	_ = otherDB.Close()

	newer := filepath.Join(dir, "newer.db")
	newerDB, err := Open(newer)
	if err != nil {
		t.Fatal(err)
	}
	if err := Init(ctx, newerDB); err != nil {
		t.Fatal(err)
	}
	if _, err := newerDB.Exec(`PRAGMA user_version = 999`); err != nil {
		t.Fatal(err)
	}
	_ = newerDB.Close()

	intact := filepath.Join(dir, "intact.db")
	if err := store.BackupTo(ctx, intact); err != nil {
		t.Fatal(err)
	}
	contents, err := os.ReadFile(intact)
	if err != nil {
		t.Fatal(err)
	}
	const pageSize = 4096
	overwritten := func(name string, from, to int) string {
		damaged := bytes.Clone(contents)
		copy(damaged[from:to], bytes.Repeat([]byte{0xff}, to-from))
		path := filepath.Join(dir, name)
		if err := os.WriteFile(path, damaged, 0o644); err != nil {
			t.Fatal(err)
		}
		return path
	}
	// SQLite reports damage to one page as the check's result, but gives up on
	// the check itself when it can't read enough of the file.
	onePage := overwritten("one-page.db", len(contents)-pageSize, len(contents))
	secondHalf := overwritten("second-half.db", len(contents)/2, len(contents))

	var newerErr *NewerSchemaError
	cases := []struct {
		name  string
		path  string
		check func(error) bool
	}{
		{"text file", text, func(err error) bool { return errors.Is(err, ErrNotPonderBackup) }},
		{"other sqlite", other, func(err error) bool { return errors.Is(err, ErrNotPonderBackup) }},
		{"directory", dir, func(err error) bool { return errors.Is(err, ErrNotPonderBackup) }},
		{"one page overwritten", onePage, func(err error) bool { return errors.Is(err, ErrBackupDamaged) }},
		{"second half overwritten", secondHalf, func(err error) bool { return errors.Is(err, ErrBackupDamaged) }},
		{"newer schema", newer, func(err error) bool { return errors.As(err, &newerErr) }},
		{"live database", livePath, func(err error) bool { return errors.Is(err, ErrSameFileAsDatabase) }},
		{"missing", filepath.Join(dir, "missing.db"), func(err error) bool { return errors.Is(err, os.ErrNotExist) }},
	}
	for _, tc := range cases {
		err := restoreFrom(ctx, store, tc.path)
		if err == nil || !tc.check(err) {
			t.Errorf("%s: restore error = %v", tc.name, err)
		}
	}
	if got := matchIDs(t, database); len(got) != 1 || got[0] != "precious" {
		t.Fatalf("a refused restore changed the database: %v", got)
	}
}

func TestDeleteAllDataKeepsCachesAndOffsets(t *testing.T) {
	ctx := context.Background()
	database, store, _ := openDataFilesTestStore(t)
	insertTestMatch(t, database, "gone")
	for _, stmt := range []string{
		`INSERT INTO games (match_id, game_number, result, derived_at) SELECT id, 1, 'win', 'now' FROM matches`,
		`INSERT INTO match_tags (match_id, tag, created_at) SELECT id, 'flood', 'now' FROM matches`,
		`INSERT INTO draft_sessions (event_name, draft_id, is_bot_draft, created_at, updated_at) VALUES ('QuickDraft', 'd1', 1, 'now', 'now')`,
		`INSERT INTO card_catalog (arena_id, name, updated_at) VALUES (1, 'Island', 'now')`,
		`INSERT INTO ingest_state (log_path, byte_offset, updated_at) VALUES ('/logs/Player.log', 4096, 'now')`,
		`INSERT INTO app_metadata (key, value, updated_at) VALUES ('player_name:ABC', 'Me', 'now'), ('utc_log_header_backfill_v1', '1', 'now')`,
	} {
		if _, err := database.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}

	if err := store.DeleteAllData(ctx); err != nil {
		t.Fatalf("DeleteAllData: %v", err)
	}

	for _, table := range []string{"matches", "games", "match_tags", "draft_sessions"} {
		if n := tableRowCount(t, database, table); n != 0 {
			t.Errorf("%s has %d rows after delete", table, n)
		}
	}
	for _, table := range []string{"card_catalog", "ingest_state"} {
		if n := tableRowCount(t, database, table); n != 1 {
			t.Errorf("%s has %d rows after delete, want 1", table, n)
		}
	}
	var keys []string
	rows, err := database.Query(`SELECT key FROM app_metadata ORDER BY key`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var key string
		_ = rows.Scan(&key)
		keys = append(keys, key)
	}
	rows.Close()
	for _, key := range keys {
		if strings.HasPrefix(key, "player_name") {
			t.Errorf("account name %q survived delete", key)
		}
	}

	// Ids start over and foreign keys are back on.
	insertTestMatch(t, database, "fresh")
	var id int64
	if err := database.QueryRow(`SELECT id FROM matches`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if id != 1 {
		t.Errorf("first match after delete has id %d, want 1", id)
	}
	if _, err := database.Exec(`INSERT INTO games (match_id, game_number, derived_at) VALUES (999, 1, 'now')`); err == nil {
		t.Error("foreign keys are off after delete")
	}
}

func TestPruneSafetyBackupsKeepsNamedFiles(t *testing.T) {
	ctx := context.Background()
	database, store, livePath := openDataFilesTestStore(t)
	insertTestMatch(t, database, "m")
	backup := func(reason string) string {
		t.Helper()
		path, err := store.SafetyBackup(ctx, reason)
		if err != nil {
			t.Fatalf("SafetyBackup: %v", err)
		}
		return path
	}
	otherReason := backup("before-delete")
	oldest, middle, last := backup("before-restore"), backup("before-restore"), backup("before-restore")
	for _, path := range []string{oldest, middle, last} {
		if _, err := os.Stat(path); err != nil {
			t.Fatalf("SafetyBackup removed an earlier copy: %v", err)
		}
	}

	// Name one of the files through a symlinked folder.
	dir := filepath.Join(filepath.Dir(livePath), "backups")
	link := filepath.Join(t.TempDir(), "link")
	if err := os.Symlink(dir, link); err != nil {
		t.Fatal(err)
	}
	if err := store.PruneSafetyBackups(ctx, "before-restore", filepath.Join(link, filepath.Base(oldest)), last); err != nil {
		t.Fatalf("PruneSafetyBackups: %v", err)
	}
	if _, err := os.Stat(middle); !errors.Is(err, os.ErrNotExist) {
		t.Errorf("unnamed copy still there: %v", err)
	}
	for _, path := range []string{oldest, last, otherReason} {
		if _, err := os.Stat(path); err != nil {
			t.Errorf("pruning removed %s", filepath.Base(path))
		}
	}
	// The pre-migration pruning ("ponder-" prefix) must not touch it.
	if err := pruneBackups(dir, "ponder", 0); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(last); err != nil {
		t.Fatalf("migration pruning removed the safety backup: %v", err)
	}
}

func TestExportMatchesCSVAndJSON(t *testing.T) {
	ctx := context.Background()
	database, store, _ := openDataFilesTestStore(t)
	insertTestMatch(t, database, "a")
	if _, err := database.Exec(`UPDATE matches SET opponent_name = '=HYPERLINK("x")'`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO match_tags (match_id, tag, created_at) VALUES (1, 'mana screw', 'now'), (1, 'flood', 'now')`); err != nil {
		t.Fatal(err)
	}

	var csvOut bytes.Buffer
	n, err := store.Export(ctx, ExportMatches, ExportCSV, &csvOut)
	if err != nil || n != 1 {
		t.Fatalf("Export csv = %d, %v", n, err)
	}
	lines := strings.Split(strings.TrimSpace(csvOut.String()), "\n")
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "match_id,arena_match_id,started_at") {
		t.Fatalf("csv = %q", csvOut.String())
	}
	if !strings.Contains(lines[1], `'=HYPERLINK`) || !strings.Contains(lines[1], "flood; mana screw") {
		t.Fatalf("csv row = %q", lines[1])
	}

	var jsonOut bytes.Buffer
	if _, err := store.Export(ctx, ExportMatches, ExportJSON, &jsonOut); err != nil {
		t.Fatal(err)
	}
	var decoded []map[string]any
	if err := json.Unmarshal(jsonOut.Bytes(), &decoded); err != nil {
		t.Fatalf("json export doesn't parse: %v\n%s", err, jsonOut.String())
	}
	if len(decoded) != 1 || decoded[0]["arena_match_id"] != "a" || decoded[0]["opponent_name"] != `=HYPERLINK("x")` || decoded[0]["result"] != "win" {
		t.Fatalf("json = %v", decoded)
	}
}

func TestExportDraftsAndEconomy(t *testing.T) {
	ctx := context.Background()
	database, store, _ := openDataFilesTestStore(t)
	for _, stmt := range []string{
		`INSERT INTO card_catalog (arena_id, name, updated_at) VALUES (10, 'Island', 'now')`,
		`INSERT INTO draft_sessions (id, event_name, draft_id, is_bot_draft, started_at, created_at, updated_at) VALUES (1, 'QuickDraft', 'd1', 1, '2026-11-01', 'now', 'now')`,
		`INSERT INTO draft_picks (draft_session_id, pack_number, pick_number, picked_card_ids, pack_card_ids, created_at) VALUES (1, 1, 1, '[10]', '[10,11]', 'now')`,
		`INSERT INTO economy_snapshots (id, log_path, line_no, observed_at, gold, gems, created_at) VALUES (1, '/p', 1, '2026-11-01', 500, 20, 'now')`,
		`INSERT INTO economy_transactions (snapshot_id, change_index, observed_at, source, gold_delta, created_at) VALUES (1, 0, '2026-11-01', 'EventReward', 250, 'now')`,
	} {
		if _, err := database.Exec(stmt); err != nil {
			t.Fatalf("%s: %v", stmt, err)
		}
	}

	var drafts bytes.Buffer
	if _, err := store.Export(ctx, ExportDrafts, ExportJSON, &drafts); err != nil {
		t.Fatal(err)
	}
	var picks []map[string]any
	if err := json.Unmarshal(drafts.Bytes(), &picks); err != nil {
		t.Fatalf("drafts json: %v\n%s", err, drafts.String())
	}
	if len(picks) != 1 || picks[0]["picked_cards"] != "Island" || picks[0]["pack_cards"] != "Island; 11" {
		t.Fatalf("draft picks = %v", picks)
	}
	if ids, ok := picks[0]["pack_card_ids"].([]any); !ok || len(ids) != 2 {
		t.Fatalf("pack_card_ids should be a JSON array, got %#v", picks[0]["pack_card_ids"])
	}

	var economy bytes.Buffer
	if n, err := store.Export(ctx, ExportEconomy, ExportCSV, &economy); err != nil || n != 1 {
		t.Fatalf("economy export = %d, %v", n, err)
	}
	if !strings.Contains(economy.String(), "EventReward") || !strings.Contains(economy.String(), ",500,20,") {
		t.Fatalf("economy csv = %s", economy.String())
	}

	var empty bytes.Buffer
	if _, err := NewStore(database).Export(ctx, "decks", ExportCSV, &empty); !errors.Is(err, ErrUnknownExport) {
		t.Fatalf("unknown dataset error = %v", err)
	}
}

func TestExportEmptyJSONIsAnArray(t *testing.T) {
	_, store, _ := openDataFilesTestStore(t)
	var out bytes.Buffer
	if _, err := store.Export(context.Background(), ExportMatches, ExportJSON, &out); err != nil {
		t.Fatal(err)
	}
	if strings.TrimSpace(out.String()) != "[]" {
		t.Fatalf("empty export = %q", out.String())
	}
}
