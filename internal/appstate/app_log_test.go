package appstate

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"
	"time"

	"github.com/solean/ponder/internal/applog"
	"github.com/solean/ponder/internal/db"
)

func newAppLogTestService(t *testing.T, appLogDir string) *Service {
	t.Helper()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "ponder.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { database.Close() })
	if err := db.Init(context.Background(), database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	service, err := NewService(Options{
		Store:               db.NewStore(database),
		DBPath:              dbPath,
		SupportDir:          filepath.Join(tmpDir, "support"),
		DefaultLogPath:      filepath.Join(tmpDir, "Player.log"),
		DefaultPrevLogPath:  filepath.Join(tmpDir, "Player-prev.log"),
		DefaultPollInterval: time.Hour,
		AppLogDir:           appLogDir,
	})
	if err != nil {
		t.Fatalf("new service: %v", err)
	}
	return service
}

func TestStatusReportsAppLogs(t *testing.T) {
	t.Parallel()

	logDir := filepath.Join(t.TempDir(), "Logs", "Ponder")
	service := newAppLogTestService(t, logDir)

	status := service.Status()
	wantPath := filepath.Join(logDir, applog.FileName)
	if status.AppLogDir != logDir || status.AppLogPath != wantPath {
		t.Fatalf("app logs = %q, %q; want %q, %q", status.AppLogDir, status.AppLogPath, logDir, wantPath)
	}
	if status.AppLogPathExists {
		t.Fatal("app log should not exist yet")
	}
	if !slices.Contains(status.RevealablePaths(), logDir) {
		t.Fatal("app log folder should be revealable")
	}

	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(wantPath, []byte("starting\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if !service.Status().AppLogPathExists {
		t.Fatal("app log should exist once written")
	}
}

func TestStatusWithoutAppLogs(t *testing.T) {
	t.Parallel()

	status := newAppLogTestService(t, "").Status()
	if status.AppLogDir != "" || status.AppLogPath != "" || status.AppLogPathExists {
		t.Fatalf("app logs should be unset, got %q, %q, %v", status.AppLogDir, status.AppLogPath, status.AppLogPathExists)
	}
}

func TestStatusReportsOSVersion(t *testing.T) {
	t.Parallel()

	got := newAppLogTestService(t, "").Status().OSVersion
	if runtime.GOOS == "darwin" {
		if len(got) < len("macOS 1") || got[:6] != "macOS " {
			t.Fatalf("OS version = %q, want macOS <version>", got)
		}
		return
	}
	if got == "" {
		t.Fatal("OS version should not be empty")
	}
}
