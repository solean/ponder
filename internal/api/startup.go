package api

import (
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/version"
)

const latestReleaseURL = "https://github.com/" + updateCheckRepo + "/releases/latest"

// StartupFailure describes why the desktop app couldn't start, and what the
// user has to recover with. The startup screen turns Kind into instructions.
type StartupFailure struct {
	Kind db.OpenFailure `json:"kind"`
	// Message is the underlying error, for the details section and bug reports.
	Message           string         `json:"message"`
	DatabasePath      string         `json:"databasePath,omitempty"`
	DatabaseExists    bool           `json:"databaseExists"`
	DatabaseSizeBytes int64          `json:"databaseSizeBytes"`
	BackupCount       int            `json:"backupCount"`
	NewestBackup      *StartupBackup `json:"newestBackup,omitempty"`
	AppLogPath        string         `json:"appLogPath,omitempty"`
	Version           string         `json:"version"`
	OSVersion         string         `json:"osVersion,omitempty"`
}

// StartupBackup is a database copy in the backups folder.
type StartupBackup struct {
	Name       string `json:"name"`
	ModifiedAt string `json:"modifiedAt"`
	SizeBytes  int64  `json:"sizeBytes"`
}

// DescribeStartupFailure looks at what is on disk, without opening or changing
// any of it. databasePath and appLogPath may be "" when unknown.
func DescribeStartupFailure(kind db.OpenFailure, message, databasePath, appLogPath string) StartupFailure {
	failure := StartupFailure{
		Kind:         kind,
		Message:      message,
		DatabasePath: databasePath,
		AppLogPath:   appLogPath,
		Version:      version.Version,
		OSVersion:    appstate.OSVersion(),
	}
	if databasePath == "" {
		return failure
	}
	if info, err := os.Stat(databasePath); err == nil {
		failure.DatabaseExists = true
		failure.DatabaseSizeBytes = info.Size()
	}
	entries, _ := os.ReadDir(startupBackupDir(databasePath))
	var newest time.Time
	for _, entry := range entries {
		// Unfinished copies end in .partial.
		if !entry.Type().IsRegular() || strings.HasPrefix(entry.Name(), ".") || filepath.Ext(entry.Name()) != ".db" {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		failure.BackupCount++
		if failure.NewestBackup == nil || info.ModTime().After(newest) {
			newest = info.ModTime()
			failure.NewestBackup = &StartupBackup{
				Name:       entry.Name(),
				ModifiedAt: newest.UTC().Format(time.RFC3339),
				SizeBytes:  info.Size(),
			}
		}
	}
	return failure
}

func startupBackupDir(databasePath string) string {
	return filepath.Join(filepath.Dir(databasePath), "backups")
}

// StartupRecovery serves the API while the app has no database: every read
// reports the failure, and a few actions help the user out of it.
type StartupRecovery struct {
	Failure StartupFailure
	Desktop Desktop
	// Retry starts the app again in the background, so the next health check
	// already reports that it's starting.
	Retry func()
	Quit  func()
}

func (s StartupRecovery) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/startup/retry", func(w http.ResponseWriter, _ *http.Request) {
		s.Retry()
		writeJSON(w, http.StatusAccepted, map[string]string{"status": "starting"})
	})
	mux.HandleFunc("POST /api/startup/quit", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusAccepted, map[string]string{"status": "quitting"})
		// Quitting waits for this request to finish.
		go s.Quit()
	})
	mux.HandleFunc("POST /api/startup/open", s.handleOpen)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"status":  "failed",
			"error":   s.Failure.Message,
			"failure": s.Failure,
		})
	})
	return requestPolicy{desktop: true}.wrap(mux)
}

// handleOpen takes a name rather than a path, so a page can only ever open
// these places.
func (s StartupRecovery) handleOpen(w http.ResponseWriter, r *http.Request) {
	var payload struct {
		Target string `json:"target"`
	}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}
	var err error
	switch payload.Target {
	case "database":
		path := s.Failure.DatabasePath
		// Without access to the folder the file can't be selected in it.
		if _, statErr := os.Stat(path); statErr != nil {
			path = filepath.Dir(path)
		}
		err = s.Desktop.RevealPath(path)
	case "backups":
		err = s.Desktop.RevealPath(startupBackupDir(s.Failure.DatabasePath))
	case "log":
		err = s.Desktop.RevealPath(s.Failure.AppLogPath)
	case "update":
		err = s.Desktop.OpenURL(latestReleaseURL)
	default:
		writeError(w, http.StatusBadRequest, "target must be database, backups, log, or update")
		return
	}
	if err != nil {
		log.Printf("open %s from the startup screen: %v", payload.Target, err)
		writeError(w, http.StatusBadGateway, "Couldn’t open that.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
