package api

import (
	"net/http"
	"net/url"
	"path/filepath"
	"strings"

	"github.com/solean/ponder/internal/appstate"
)

// Desktop provides native-shell integrations (file dialogs, revealing files in
// Finder), and opening external links, when the API runs inside the desktop app.
// Nil in headless serve mode.
type Desktop interface {
	// PickLogFile opens a native file dialog and returns the chosen path, or
	// "" if the user cancelled.
	PickLogFile() (string, error)
	// RevealPath shows the file or directory in the system file manager.
	RevealPath(path string) error
	// OpenURL opens a URL in the user's default browser.
	OpenURL(rawURL string) error
	// ChooseSavePath opens a native save dialog and returns the chosen path,
	// or "" if the user cancelled. The dialog confirms replacing a file.
	ChooseSavePath(options FileDialog) (string, error)
	// ChooseOpenPath opens a native open dialog for one file and returns its
	// path, or "" if the user cancelled.
	ChooseOpenPath(options FileDialog) (string, error)
}

// FileDialog describes a native save or open dialog.
type FileDialog struct {
	Title       string
	ButtonText  string
	DefaultName string // Save dialogs only.
	Filters     []FileFilter
}

// FileFilter limits a dialog to files matching Pattern ("*.db;*.sqlite").
type FileFilter struct {
	DisplayName string
	Pattern     string
}

// SetDesktop enables the desktop-only runtime endpoints. Call before Handler.
func (s *Server) SetDesktop(desktop Desktop) {
	s.desktop = desktop
}

func (s *Server) handleRuntimePickLog(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if s.desktop == nil {
		writeError(w, http.StatusBadRequest, "file picker is only available in the desktop app")
		return
	}

	path, err := s.desktop.PickLogFile()
	if err != nil {
		writeInternalError(w, "open the file picker", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"path": path})
}

func (s *Server) handleRuntimeReveal(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if s.desktop == nil {
		writeError(w, http.StatusBadRequest, "reveal is only available in the desktop app")
		return
	}

	payload := struct {
		Path string `json:"path"`
	}{}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}

	if !revealablePath(s.appState.Status(), payload.Path) {
		writeError(w, http.StatusBadRequest, "path is not revealable")
		return
	}

	if err := s.desktop.RevealPath(payload.Path); err != nil {
		writeInternalError(w, "show the file in Finder", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) handleRuntimeOpenURL(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if s.desktop == nil {
		writeError(w, http.StatusBadRequest, "opening URLs is only available in the desktop app")
		return
	}

	payload := struct {
		URL string `json:"url"`
	}{}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}
	parsed, err := url.Parse(strings.TrimSpace(payload.URL))
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		writeError(w, http.StatusBadRequest, "URL must be an absolute HTTP(S) URL")
		return
	}

	if err := s.desktop.OpenURL(parsed.String()); err != nil {
		writeInternalError(w, "open the link", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// revealablePath allows only paths the status payload itself advertises, so
// the endpoint can't be used to poke at arbitrary filesystem locations.
func revealablePath(status appstate.Status, requested string) bool {
	requested = strings.TrimSpace(requested)
	if requested == "" {
		return false
	}
	cleaned := filepath.Clean(requested)
	for _, allowed := range status.RevealablePaths() {
		allowed = strings.TrimSpace(allowed)
		if allowed != "" && filepath.Clean(allowed) == cleaned {
			return true
		}
	}
	return false
}
