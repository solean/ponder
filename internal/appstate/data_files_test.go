package appstate

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/db"
)

func newDataFilesTestService(t *testing.T) (*Service, *sql.DB, string) {
	t.Helper()
	// SQLite reports resolved paths, and macOS temp folders are symlinked.
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(dir, "ponder.db")
	database := openDataFilesTestDB(t, dbPath)
	service, err := NewService(Options{Store: db.NewStore(database), DBPath: dbPath, SupportDir: filepath.Join(dir, "support")})
	if err != nil {
		t.Fatal(err)
	}
	return service, database, dir
}

func openDataFilesTestDB(t *testing.T, path string) *sql.DB {
	t.Helper()
	database, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(context.Background(), database); err != nil {
		t.Fatal(err)
	}
	return database
}

func addTestMatch(t *testing.T, database *sql.DB, arenaID string) {
	t.Helper()
	if _, err := database.Exec(`
		INSERT INTO matches (arena_match_id, event_name, result, started_at, created_at, updated_at)
		VALUES (?, 'Ladder', 'win', '2026-11-01T10:00:00Z', 'now', 'now')
	`, arenaID); err != nil {
		t.Fatal(err)
	}
}

func wantMatches(t *testing.T, database *sql.DB, want string) {
	t.Helper()
	var got string
	if err := database.QueryRow(`
		SELECT COALESCE(GROUP_CONCAT(arena_match_id, ','), '')
		FROM (SELECT arena_match_id FROM matches ORDER BY arena_match_id)
	`).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != want {
		t.Fatalf("matches = %q, want %q", got, want)
	}
}

func wantBackupMatches(t *testing.T, path, want string) {
	t.Helper()
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("backup is gone: %v", err)
	}
	database, err := sql.Open("sqlite", "file:"+path+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	wantMatches(t, database, want)
}

func safetyBackups(t *testing.T, dir, reason string) []string {
	t.Helper()
	paths, err := filepath.Glob(filepath.Join(dir, "backups", reason+"-*.db"))
	if err != nil {
		t.Fatal(err)
	}
	return paths
}

func backUp(t *testing.T, service *Service, path string) string {
	t.Helper()
	if _, err := service.BackupDatabase(context.Background(), path); err != nil {
		t.Fatalf("BackupDatabase: %v", err)
	}
	return path
}

func restore(t *testing.T, service *Service, path string) string {
	t.Helper()
	result, err := service.RestoreDatabase(context.Background(), path)
	if err != nil {
		t.Fatalf("RestoreDatabase(%s): %v", filepath.Base(path), err)
	}
	if result.SafetyBackupPath == "" {
		t.Fatal("restore reported no safety backup")
	}
	return result.SafetyBackupPath
}

func TestRestoreSafetyBackupUndoesRestore(t *testing.T) {
	service, database, dir := newDataFilesTestService(t)
	empty := backUp(t, service, filepath.Join(dir, "empty.db"))
	addTestMatch(t, database, "a")

	undo := restore(t, service, empty)
	wantMatches(t, database, "")

	redo := restore(t, service, undo)
	wantMatches(t, database, "a")
	// Settings still shows the restored file, so it has to outlive the restore.
	wantBackupMatches(t, undo, "a")

	restore(t, service, redo)
	wantMatches(t, database, "")
}

func TestSuccessiveRestoresKeepOnlyNewestSafetyBackup(t *testing.T) {
	service, database, dir := newDataFilesTestService(t)
	empty := backUp(t, service, filepath.Join(dir, "empty.db"))

	for _, id := range []string{"a", "b", "c"} {
		addTestMatch(t, database, id)
		safety := restore(t, service, empty)
		if got := safetyBackups(t, dir, "before-restore"); !slices.Equal(got, []string{safety}) {
			t.Fatalf("safety backups = %v, want only %s", got, safety)
		}
		wantBackupMatches(t, safety, id)
	}
	if _, err := os.Stat(empty); err != nil {
		t.Fatalf("the user's own backup is gone: %v", err)
	}
}

func TestRefusedRestoreKeepsSafetyBackup(t *testing.T) {
	service, database, dir := newDataFilesTestService(t)
	empty := backUp(t, service, filepath.Join(dir, "empty.db"))
	addTestMatch(t, database, "a")
	safety := restore(t, service, empty)
	addTestMatch(t, database, "b")

	text := filepath.Join(dir, "notes.txt")
	if err := os.WriteFile(text, []byte(strings.Repeat("not sqlite ", 1000)), 0o644); err != nil {
		t.Fatal(err)
	}

	damaged := filepath.Join(dir, "damaged.db")
	contents, err := os.ReadFile(empty)
	if err != nil {
		t.Fatal(err)
	}
	// The header and schema page stay readable; everything after them doesn't.
	for i := len(contents) / 2; i < len(contents); i++ {
		contents[i] = 0xff
	}
	if err := os.WriteFile(damaged, contents, 0o644); err != nil {
		t.Fatal(err)
	}

	newer := filepath.Join(dir, "newer.db")
	newerDB := openDataFilesTestDB(t, newer)
	if _, err := newerDB.Exec(`PRAGMA user_version = 999`); err != nil {
		t.Fatal(err)
	}
	_ = newerDB.Close()

	otherPages := filepath.Join(dir, "other-pages.db")
	pagesDB, err := sql.Open("sqlite", "file:"+empty)
	if err != nil {
		t.Fatal(err)
	}
	pagesDB.SetMaxOpenConns(1)
	if _, err := pagesDB.Exec(`PRAGMA page_size = 8192`); err != nil {
		t.Fatal(err)
	}
	if _, err := pagesDB.Exec(`VACUUM INTO ?`, otherPages); err != nil {
		t.Fatal(err)
	}
	_ = pagesDB.Close()

	for name, path := range map[string]string{
		"text file":       text,
		"damaged backup":  damaged,
		"missing file":    filepath.Join(dir, "missing.db"),
		"newer schema":    newer,
		"other page size": otherPages,
		"live database":   filepath.Join(dir, "ponder.db"),
	} {
		t.Run(name, func(t *testing.T) {
			result, err := service.RestoreDatabase(context.Background(), path)
			if err == nil {
				t.Fatal("restore succeeded")
			}
			t.Logf("refused: %v", err)
			if path == damaged && !errors.Is(err, db.ErrBackupDamaged) {
				t.Errorf("error = %v, want %v", err, db.ErrBackupDamaged)
			}
			if result.SafetyBackupPath != "" {
				t.Errorf("refused restore reported safety backup %s", result.SafetyBackupPath)
			}
			if got := safetyBackups(t, dir, "before-restore"); !slices.Equal(got, []string{safety}) {
				t.Errorf("safety backups = %v, want only %s", got, safety)
			}
			wantMatches(t, database, "b")
		})
	}
	if leftovers, _ := filepath.Glob(filepath.Join(dir, ".restore-*")); len(leftovers) != 0 {
		t.Errorf("staging folders left behind: %v", leftovers)
	}

	restore(t, service, safety)
	wantMatches(t, database, "a")
}

func TestFailedChangeKeepsEarlierSafetyBackup(t *testing.T) {
	service, database, dir := newDataFilesTestService(t)
	empty := backUp(t, service, filepath.Join(dir, "empty.db"))
	addTestMatch(t, database, "a")
	earlier := restore(t, service, empty)
	addTestMatch(t, database, "b")

	failure := errors.New("disk full")
	latest, err := service.replaceData(context.Background(), "before-restore", func() error { return failure })
	if !errors.Is(err, failure) {
		t.Fatalf("replaceData error = %v", err)
	}
	wantBackupMatches(t, earlier, "a")
	wantBackupMatches(t, latest, "b")

	// The next success cleans up after the failure.
	safety := restore(t, service, empty)
	if got := safetyBackups(t, dir, "before-restore"); !slices.Equal(got, []string{safety}) {
		t.Fatalf("safety backups = %v, want only %s", got, safety)
	}
}

func TestFailedDeleteKeepsEarlierSafetyBackup(t *testing.T) {
	ctx := context.Background()
	service, database, dir := newDataFilesTestService(t)
	addTestMatch(t, database, "a")
	first, err := service.DeleteAllData(ctx)
	if err != nil {
		t.Fatal(err)
	}
	wantBackupMatches(t, first.SafetyBackupPath, "a")

	addTestMatch(t, database, "b")
	if _, err := database.Exec(`CREATE TRIGGER block_delete BEFORE DELETE ON matches BEGIN SELECT RAISE(ABORT, 'blocked'); END`); err != nil {
		t.Fatal(err)
	}
	if _, err := service.DeleteAllData(ctx); err == nil {
		t.Fatal("delete succeeded despite the trigger")
	}
	wantMatches(t, database, "b")
	wantBackupMatches(t, first.SafetyBackupPath, "a")

	if _, err := database.Exec(`DROP TRIGGER block_delete`); err != nil {
		t.Fatal(err)
	}
	last, err := service.DeleteAllData(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if got := safetyBackups(t, dir, "before-delete"); !slices.Equal(got, []string{last.SafetyBackupPath}) {
		t.Fatalf("safety backups = %v, want only %s", got, last.SafetyBackupPath)
	}
}
