package api

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/solean/ponder/internal/db"
)

type startupDesktop struct {
	Desktop
	opened []string
	err    error
}

func (d *startupDesktop) RevealPath(path string) error {
	d.opened = append(d.opened, path)
	return d.err
}

func (d *startupDesktop) OpenURL(rawURL string) error {
	d.opened = append(d.opened, rawURL)
	return d.err
}

func TestDescribeStartupFailureFindsBackups(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	databasePath := filepath.Join(dir, "ponder.db")
	backups := filepath.Join(dir, "backups")
	if err := os.MkdirAll(filepath.Join(backups, "folder.db"), 0o755); err != nil {
		t.Fatal(err)
	}
	write := func(path, content string, age time.Duration) {
		t.Helper()
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		at := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC).Add(-age)
		if err := os.Chtimes(path, at, at); err != nil {
			t.Fatal(err)
		}
	}
	write(databasePath, "12345", 0)
	write(filepath.Join(backups, "ponder-old-v5.db"), "1", 48*time.Hour)
	write(filepath.Join(backups, "before-restore-ponder-new.db"), "123", 24*time.Hour)
	// Unfinished copies and other files aren't backups.
	write(filepath.Join(backups, "ponder-v6.db.partial"), "1", 0)
	write(filepath.Join(backups, "notes.txt"), "1", 0)

	got := DescribeStartupFailure(db.OpenFailureDamaged, "broken", databasePath, "")
	if !got.DatabaseExists || got.DatabaseSizeBytes != 5 {
		t.Errorf("database = %v, %d bytes, want 5", got.DatabaseExists, got.DatabaseSizeBytes)
	}
	want := StartupBackup{Name: "before-restore-ponder-new.db", ModifiedAt: "2026-11-30T12:00:00Z", SizeBytes: 3}
	if got.BackupCount != 2 || got.NewestBackup == nil || *got.NewestBackup != want {
		t.Errorf("backups = %d, newest %+v, want 2, %+v", got.BackupCount, got.NewestBackup, want)
	}

	missing := DescribeStartupFailure(db.OpenFailureStorage, "gone", filepath.Join(dir, "unplugged", "ponder.db"), "")
	if missing.DatabaseExists || missing.BackupCount != 0 || missing.NewestBackup != nil {
		t.Errorf("missing folder = %+v", missing)
	}
}

func TestStartupRecovery(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	databasePath := filepath.Join(dir, "ponder.db")
	if err := os.WriteFile(databasePath, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	setup := func(databasePath string) (*startupDesktop, http.Handler, chan string) {
		desktop := &startupDesktop{}
		calls := make(chan string, 2)
		return desktop, StartupRecovery{
			Failure: StartupFailure{Kind: db.OpenFailureNewer, Message: "too new", DatabasePath: databasePath, AppLogPath: "/logs/ponder.log"},
			Desktop: desktop,
			Retry:   func() { calls <- "retry" },
			Quit:    func() { calls <- "quit" },
		}.Handler(), calls
	}
	send := func(handler http.Handler, method, path, body string, header ...string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(method, "http://localhost"+path, strings.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		for i := 0; i < len(header); i += 2 {
			request.Header.Set(header[i], header[i+1])
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}

	t.Run("every other request reports the failure", func(t *testing.T) {
		_, handler, _ := setup(databasePath)
		for _, path := range []string{"/api/health", "/api/matches", "/api/startup/retry"} {
			response := send(handler, http.MethodGet, path, "")
			var body struct {
				Status, Error string
				Failure       StartupFailure
			}
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if response.Code != http.StatusServiceUnavailable || body.Status != "failed" || body.Error != "too new" || body.Failure.Kind != "newer" {
				t.Errorf("GET %s = %d %+v", path, response.Code, body)
			}
			if response.Header().Get("Cache-Control") != "no-store" {
				t.Errorf("GET %s can be cached", path)
			}
		}
	})

	t.Run("retry and quit", func(t *testing.T) {
		_, handler, calls := setup(databasePath)
		for _, action := range []string{"retry", "quit"} {
			if response := send(handler, http.MethodPost, "/api/startup/"+action, ""); response.Code != http.StatusAccepted {
				t.Fatalf("%s = %d", action, response.Code)
			}
			if got := <-calls; got != action {
				t.Fatalf("called %q, want %q", got, action)
			}
		}
	})

	t.Run("opens only known places", func(t *testing.T) {
		desktop, handler, _ := setup(databasePath)
		for target, want := range map[string]string{
			"database": databasePath,
			"backups":  filepath.Join(dir, "backups"),
			"log":      "/logs/ponder.log",
			"update":   "https://github.com/solean/ponder/releases/latest",
		} {
			desktop.opened = nil
			response := send(handler, http.MethodPost, "/api/startup/open", `{"target":"`+target+`"}`)
			if response.Code != http.StatusOK || len(desktop.opened) != 1 || desktop.opened[0] != want {
				t.Errorf("open %s = %d, opened %q, want %q", target, response.Code, desktop.opened, want)
			}
		}
		desktop.opened = nil
		if response := send(handler, http.MethodPost, "/api/startup/open", `{"target":"/etc"}`); response.Code != http.StatusBadRequest || len(desktop.opened) != 0 {
			t.Errorf("open /etc = %d, opened %q", response.Code, desktop.opened)
		}
		desktop.err = errors.New("no Finder")
		if response := send(handler, http.MethodPost, "/api/startup/open", `{"target":"log"}`); response.Code != http.StatusBadGateway {
			t.Errorf("failed open = %d", response.Code)
		}
	})

	t.Run("opens the folder when the database can't be reached", func(t *testing.T) {
		desktop, handler, _ := setup(filepath.Join(dir, "gone.db"))
		send(handler, http.MethodPost, "/api/startup/open", `{"target":"database"}`)
		if len(desktop.opened) != 1 || desktop.opened[0] != dir {
			t.Errorf("opened %q, want %q", desktop.opened, dir)
		}
	})

	t.Run("rejects other sites", func(t *testing.T) {
		_, handler, calls := setup(databasePath)
		response := send(handler, http.MethodPost, "/api/startup/quit", "", "Origin", "https://example.com")
		if response.Code != http.StatusForbidden || len(calls) != 0 {
			t.Errorf("cross-site quit = %d", response.Code)
		}
	})
}
