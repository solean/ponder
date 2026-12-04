package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
)

// dialogDesktop answers every save or open dialog with a fixed path.
type dialogDesktop struct {
	testDesktop
	savePath, openPath string
	saved, opened      []FileDialog
}

func (d *dialogDesktop) ChooseSavePath(options FileDialog) (string, error) {
	d.saved = append(d.saved, options)
	return d.savePath, nil
}

func (d *dialogDesktop) ChooseOpenPath(options FileDialog) (string, error) {
	d.opened = append(d.opened, options)
	return d.openPath, nil
}

func newDataFilesTestServer(t *testing.T) (*Server, *dialogDesktop, *sql.DB, string) {
	t.Helper()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "ponder.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(context.Background(), database); err != nil {
		t.Fatal(err)
	}
	store := db.NewStore(database)
	service, err := appstate.NewService(appstate.Options{Store: store, DBPath: dbPath, SupportDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(store, "", service)
	desktop := &dialogDesktop{}
	server.SetDesktop(desktop)
	return server, desktop, database, dir
}

func addDataFilesTestMatch(t *testing.T, database *sql.DB, arenaID string) {
	t.Helper()
	if _, err := database.Exec(`
		INSERT INTO matches (arena_match_id, event_name, result, started_at, created_at, updated_at)
		VALUES (?, 'Ladder', 'win', '2026-11-01T10:00:00Z', 'now', 'now')
	`, arenaID); err != nil {
		t.Fatal(err)
	}
}

func countMatches(t *testing.T, database *sql.DB) int {
	t.Helper()
	var n int
	if err := database.QueryRow(`SELECT COUNT(*) FROM matches`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func postData(t *testing.T, server *Server, endpoint, body string) (*httptest.ResponseRecorder, appstate.DataFileResult) {
	t.Helper()
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, localRequest(http.MethodPost, "/api/runtime/data/"+endpoint, strings.NewReader(body)))
	var result appstate.DataFileResult
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
			t.Fatalf("decode %s response: %v", endpoint, err)
		}
	}
	return rec, result
}

func TestDataBackupRestoreRoundTrip(t *testing.T) {
	server, desktop, database, dir := newDataFilesTestServer(t)
	addDataFilesTestMatch(t, database, "before")

	backupPath := filepath.Join(dir, "chosen", "my backup.db")
	if err := os.MkdirAll(filepath.Dir(backupPath), 0o755); err != nil {
		t.Fatal(err)
	}
	desktop.savePath = backupPath
	rec, result := postData(t, server, "backup", "")
	if rec.Code != http.StatusOK || result.Path != backupPath {
		t.Fatalf("backup = %d %s", rec.Code, rec.Body.String())
	}
	if len(desktop.saved) != 1 || !strings.HasSuffix(desktop.saved[0].DefaultName, ".db") {
		t.Fatalf("save dialog = %+v", desktop.saved)
	}
	if result.Status.LastDataFile != backupPath {
		t.Fatalf("status.lastDataFile = %q", result.Status.LastDataFile)
	}

	addDataFilesTestMatch(t, database, "after")
	desktop.openPath = backupPath
	rec, result = postData(t, server, "restore", "")
	if rec.Code != http.StatusOK {
		t.Fatalf("restore = %d %s", rec.Code, rec.Body.String())
	}
	if n := countMatches(t, database); n != 1 {
		t.Fatalf("matches after restore = %d, want 1", n)
	}
	if result.SafetyBackupPath == "" {
		t.Fatal("restore reported no safety backup")
	}
	if !revealablePath(result.Status, result.SafetyBackupPath) || !revealablePath(result.Status, backupPath) {
		t.Fatal("the safety backup and chosen file should be revealable")
	}
	safety, err := sql.Open("sqlite", "file:"+result.SafetyBackupPath+"?mode=ro")
	if err != nil {
		t.Fatal(err)
	}
	defer safety.Close()
	if n := countMatches(t, safety); n != 2 {
		t.Fatalf("safety backup has %d matches, want the 2 that were replaced", n)
	}
}

func TestDataDialogCancelDoesNothing(t *testing.T) {
	server, desktop, database, _ := newDataFilesTestServer(t)
	addDataFilesTestMatch(t, database, "kept")
	for _, endpoint := range []string{"backup", "restore"} {
		rec, result := postData(t, server, endpoint, "")
		if rec.Code != http.StatusOK || result.Path != "" {
			t.Fatalf("%s cancel = %d %s", endpoint, rec.Code, rec.Body.String())
		}
	}
	rec, result := postData(t, server, "export", `{"dataset":"matches","format":"csv"}`)
	if rec.Code != http.StatusOK || result.Path != "" {
		t.Fatalf("export cancel = %d %s", rec.Code, rec.Body.String())
	}
	if len(desktop.saved) != 2 || len(desktop.opened) != 1 {
		t.Fatalf("dialogs shown: saved=%d opened=%d", len(desktop.saved), len(desktop.opened))
	}
	if n := countMatches(t, database); n != 1 {
		t.Fatalf("cancel changed data: %d matches", n)
	}
}

func TestDataRestoreRejectsForeignFile(t *testing.T) {
	server, desktop, database, dir := newDataFilesTestServer(t)
	addDataFilesTestMatch(t, database, "kept")
	notes := filepath.Join(dir, "notes.txt")
	if err := os.WriteFile(notes, []byte(strings.Repeat("hello ", 2000)), 0o644); err != nil {
		t.Fatal(err)
	}
	desktop.openPath = notes
	rec, _ := postData(t, server, "restore", "")
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), db.ErrNotPonderBackup.Error()) {
		t.Fatalf("restore of a text file = %d %s", rec.Code, rec.Body.String())
	}
	if n := countMatches(t, database); n != 1 {
		t.Fatalf("refused restore changed data: %d matches", n)
	}
}

func TestDataDeleteRequiresConfirmation(t *testing.T) {
	server, _, database, _ := newDataFilesTestServer(t)
	addDataFilesTestMatch(t, database, "gone")

	for _, body := range []string{"", `{}`, `{"confirm":"yes"}`} {
		rec, _ := postData(t, server, "delete", body)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("delete with %q = %d, want 400", body, rec.Code)
		}
	}
	if n := countMatches(t, database); n != 1 {
		t.Fatal("unconfirmed delete removed data")
	}

	rec, result := postData(t, server, "delete", `{"confirm":"delete all data"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete = %d %s", rec.Code, rec.Body.String())
	}
	if n := countMatches(t, database); n != 0 {
		t.Fatalf("matches after delete = %d", n)
	}
	if result.SafetyBackupPath == "" || !strings.Contains(filepath.Base(result.SafetyBackupPath), "before-delete") {
		t.Fatalf("safety backup = %q", result.SafetyBackupPath)
	}
}

func TestDataExportSavesAndDownloads(t *testing.T) {
	server, desktop, database, dir := newDataFilesTestServer(t)
	addDataFilesTestMatch(t, database, "m1")

	dest := filepath.Join(dir, "matches.json")
	desktop.savePath = dest
	rec, result := postData(t, server, "export", `{"dataset":"matches","format":"json"}`)
	if rec.Code != http.StatusOK || result.Rows != 1 || result.Path != dest {
		t.Fatalf("export = %d %s", rec.Code, rec.Body.String())
	}
	if got := desktop.saved[0]; !strings.HasSuffix(got.DefaultName, ".json") || got.Filters[0].Pattern != "*.json" {
		t.Fatalf("export dialog = %+v", got)
	}
	written, err := os.ReadFile(dest)
	if err != nil {
		t.Fatal(err)
	}
	var rows []map[string]any
	if err := json.Unmarshal(written, &rows); err != nil || len(rows) != 1 {
		t.Fatalf("exported file = %s (%v)", written, err)
	}

	rec = httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/runtime/data/export?dataset=economy&format=csv", nil))
	if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Header().Get("Content-Disposition"), "attachment;") ||
		!strings.HasPrefix(rec.Body.String(), "observed_at,source") {
		t.Fatalf("download = %d %v %q", rec.Code, rec.Header(), rec.Body.String())
	}

	for _, body := range []string{`{"dataset":"decks","format":"csv"}`, `{"dataset":"matches","format":"xlsx"}`} {
		if rec, _ := postData(t, server, "export", body); rec.Code != http.StatusBadRequest {
			t.Fatalf("export %s = %d, want 400", body, rec.Code)
		}
	}
}

func TestDataEndpointsNeedDesktopForDialogs(t *testing.T) {
	server, _, _, _ := newDataFilesTestServer(t)
	server.SetDesktop(nil)
	for _, endpoint := range []string{"backup", "restore"} {
		if rec, _ := postData(t, server, endpoint, ""); rec.Code != http.StatusBadRequest {
			t.Fatalf("%s without desktop = %d, want 400", endpoint, rec.Code)
		}
	}
}
