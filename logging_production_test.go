//go:build production

package main

import (
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSetupLoggingWritesToLibraryLogs(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	prevOut, prevFlags := log.Writer(), log.Flags()
	t.Cleanup(func() {
		log.SetOutput(prevOut)
		log.SetFlags(prevFlags)
	})

	wailsLogger, logDir := setupLogging()
	if wailsLogger == nil {
		t.Fatal("setupLogging returned no Wails logger")
	}
	if want := filepath.Join(home, "Library", "Logs", appDisplayName); logDir != want {
		t.Errorf("log dir = %q, want %q", logDir, want)
	}
	log.Printf("app message")
	wailsLogger.Info("wails info")
	wailsLogger.Error("wails error")

	data, err := os.ReadFile(filepath.Join(home, "Library", "Logs", appDisplayName, "ponder.log"))
	if err != nil {
		t.Fatalf("read log file: %v", err)
	}
	got := string(data)
	for _, want := range []string{"starting; logging to", "app message", "wails error"} {
		if !strings.Contains(got, want) {
			t.Errorf("log file is missing %q:\n%s", want, got)
		}
	}
	if strings.Contains(got, "wails info") {
		t.Errorf("log file has Wails info noise:\n%s", got)
	}
}

func TestStartupFailureKeepsPathsOutOfTheLogFile(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	prevOut := log.Writer()
	t.Cleanup(func() { log.SetOutput(prevOut) })
	_, logDir := setupLogging()

	app := &App{}
	app.failStartup("open database", errors.New("open "+home+"/custom/ponder.db: permission denied"), home+"/custom/ponder.db")

	data, err := os.ReadFile(filepath.Join(logDir, "ponder.log"))
	if err != nil {
		t.Fatalf("read log file: %v", err)
	}
	if got := string(data); strings.Contains(got, home) || !strings.Contains(got, "open ~/custom/ponder.db: permission denied") {
		t.Errorf("log file was not redacted:\n%s", got)
	}
	// The window shows this one, where the full path is what the user needs.
	if !strings.Contains(app.startupErr, home+"/custom/ponder.db") {
		t.Errorf("startup error lost its path: %q", app.startupErr)
	}
}
