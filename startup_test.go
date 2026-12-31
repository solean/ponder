package main

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/api"
	"github.com/solean/ponder/internal/db"
)

// startupHealth asks the API for its status, as the startup screen does.
func startupHealth(t *testing.T, app *App) (string, api.StartupFailure) {
	t.Helper()
	response := httptest.NewRecorder()
	app.APIMiddleware(http.NotFoundHandler()).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://localhost/api/health", nil))
	var body struct {
		Status  string
		Failure api.StartupFailure
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("health body %q: %v", response.Body, err)
	}
	return body.Status, body.Failure
}

func writeTestDatabase(t *testing.T, path string, statements ...string) {
	t.Helper()
	database, err := db.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := db.Init(t.Context(), database); err != nil {
		t.Fatal(err)
	}
	execAll(t, database, statements...)
}

func execAll(t *testing.T, database *sql.DB, statements ...string) {
	t.Helper()
	for _, statement := range statements {
		if _, err := database.ExecContext(t.Context(), statement); err != nil {
			t.Fatal(err)
		}
	}
}

func TestStartupFailuresLeaveFilesAlone(t *testing.T) {
	junk := []byte(strings.Repeat("not a database. ", 512))
	for _, tc := range []struct {
		name string
		want db.OpenFailure
		// prepare breaks supportDir, which starts as an empty folder.
		prepare func(t *testing.T, supportDir, dbPath string)
	}{
		{"newer version's database", db.OpenFailureNewer, func(t *testing.T, _, dbPath string) {
			writeTestDatabase(t, dbPath, `PRAGMA user_version = 99`)
		}},
		{"unfinished legacy database", db.OpenFailureLegacy, func(t *testing.T, _, dbPath string) {
			database, err := db.Open(dbPath)
			if err != nil {
				t.Fatal(err)
			}
			defer database.Close()
			execAll(t, database, `CREATE TABLE matches (id INTEGER)`)
		}},
		{"not a database", db.OpenFailureDamaged, func(t *testing.T, _, dbPath string) {
			if err := os.WriteFile(dbPath, junk, 0o600); err != nil {
				t.Fatal(err)
			}
		}},
		{"damaged database", db.OpenFailureDamaged, func(t *testing.T, _, dbPath string) {
			writeTestDatabase(t, dbPath)
			data, err := os.ReadFile(dbPath)
			if err != nil {
				t.Fatal(err)
			}
			copy(data[100:4096], junk)
			if err := os.WriteFile(dbPath, data, 0o600); err != nil {
				t.Fatal(err)
			}
		}},
		{"folder on a disconnected drive", db.OpenFailureStorage, func(t *testing.T, supportDir, _ string) {
			if err := os.Remove(supportDir); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(filepath.Join(t.TempDir(), "unplugged", "ponder"), supportDir); err != nil {
				t.Fatal(err)
			}
		}},
		{"folder without access", db.OpenFailureStorage, func(t *testing.T, supportDir, dbPath string) {
			writeTestDatabase(t, dbPath)
			chmodForTest(t, supportDir, 0)
		}},
		{"read-only folder", db.OpenFailureStorage, func(t *testing.T, supportDir, dbPath string) {
			writeTestDatabase(t, dbPath)
			chmodForTest(t, supportDir, 0o500)
		}},
		{"read-only database", db.OpenFailureStorage, func(t *testing.T, _, dbPath string) {
			writeTestDatabase(t, dbPath)
			chmodForTest(t, dbPath, 0o400)
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if os.Geteuid() == 0 {
				t.Skip("root ignores file permissions")
			}
			home := t.TempDir()
			t.Setenv("HOME", home)
			t.Setenv(desktopDBEnvVar, "")
			supportDir := filepath.Join(home, "Library", "Application Support", "ponder")
			dbPath := filepath.Join(supportDir, "ponder.db")
			if err := os.MkdirAll(supportDir, 0o755); err != nil {
				t.Fatal(err)
			}
			tc.prepare(t, supportDir, dbPath)
			// Reading it back needs access that a case may have taken away.
			fingerprint := func() (sum [32]byte) {
				if info, err := os.Stat(supportDir); err == nil {
					mode := info.Mode().Perm()
					_ = os.Chmod(supportDir, 0o700)
					defer func() { _ = os.Chmod(supportDir, mode) }()
				}
				data, err := os.ReadFile(dbPath)
				if err != nil {
					return sum
				}
				return sha256.Sum256(data)
			}
			before := fingerprint()

			app := NewApp(nil, "")
			app.startup()

			status, failure := startupHealth(t, app)
			if status != "failed" || failure.Kind != tc.want {
				t.Fatalf("status = %q, kind = %q, want failed, %q (%s)", status, failure.Kind, tc.want, failure.Message)
			}
			if failure.DatabasePath != dbPath {
				t.Errorf("DatabasePath = %q, want %q", failure.DatabasePath, dbPath)
			}
			if fingerprint() != before {
				t.Error("the failed startup changed the database file")
			}
		})
	}
}

func chmodForTest(t *testing.T, path string, mode os.FileMode) {
	t.Helper()
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	// Runs before TempDir's cleanup, which needs access to delete it.
	t.Cleanup(func() { _ = os.Chmod(path, 0o700) })
}

func TestRetryStartupRunsStartupAgain(t *testing.T) {
	started := make(chan struct{})
	finish := make(chan error)
	finished := make(chan struct{})
	app := NewApp(nil, "")
	app.start = func() {
		started <- struct{}{}
		if err := <-finish; err != nil {
			app.failStartup("open database", err, "")
		} else {
			app.mu.Lock()
			app.apiHandler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(`{"status":"ok"}`))
			})
			app.mu.Unlock()
		}
		finished <- struct{}{}
	}
	retry := func() {
		t.Helper()
		response := httptest.NewRecorder()
		app.APIMiddleware(http.NotFoundHandler()).ServeHTTP(response, httptest.NewRequest(http.MethodPost, "http://localhost/api/startup/retry", nil))
		if response.Code != http.StatusAccepted {
			t.Fatalf("retry = %d %s", response.Code, response.Body)
		}
	}
	wantStatus := func(want string) {
		t.Helper()
		if status, _ := startupHealth(t, app); status != want {
			t.Fatalf("status = %q, want %q", status, want)
		}
	}

	app.failStartup("open database", os.ErrPermission, "")
	wantStatus("failed")

	retry()
	// The old failure is gone before the retry finishes, so the page waits.
	wantStatus("starting")
	<-started
	app.retryStartup() // A second press while starting. A second start would block forever.
	finish <- os.ErrPermission
	<-finished
	wantStatus("failed")

	retry()
	<-started
	finish <- nil
	<-finished
	wantStatus("ok")
	app.retryStartup() // Too late: Ponder is running.
	wantStatus("ok")
	select {
	case <-started:
		t.Fatal("startup ran again without a failure to retry")
	default:
	}

	app.failStartup("open database", os.ErrPermission, "")
	app.shuttingDown = true
	app.retryStartup()
	select {
	case <-started:
		t.Fatal("startup ran while quitting")
	default:
	}
}
