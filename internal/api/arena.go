package api

import (
	"net/http"

	"github.com/solean/ponder/internal/appstate"
)

// SetArenaLocator replaces the install-path check behind /api/runtime/arena,
// so the desktop app can ask Launch Services instead. Call before Handler.
func (s *Server) SetArenaLocator(locate appstate.ArenaLocator) {
	s.arenaLocator = locate
}

// SetArenaDeckViewSource supplies the deck view an Arena account last used.
// Without one the view stays unknown. Call before Handler.
func (s *Server) SetArenaDeckViewSource(load func(account string) appstate.ArenaDeckView) {
	s.arenaDeckView = load
}

// liveArenaDeckView returns the deck view of the account now in Arena, or ""
// if it isn't known.
func (s *Server) liveArenaDeckView() appstate.ArenaDeckView {
	if s.arenaDeckView == nil || s.appState == nil {
		return ""
	}
	account := s.appState.LiveArenaAccount()
	if account == "" {
		return ""
	}
	return s.arenaDeckView(account)
}

func (s *Server) locateArena() appstate.ArenaStatus {
	if s.arenaLocator != nil {
		return s.arenaLocator()
	}
	return appstate.LocateArena()
}

// handleRuntimeArena reports whether MTG Arena is installed and running, for
// the first-run setup checklist.
func (s *Server) handleRuntimeArena(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, s.locateArena())
}

func (s *Server) handleRuntimeArenaLaunch(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	status := s.locateArena()
	if !status.Installed || !status.CanLaunch {
		writeError(w, http.StatusBadRequest, "MTG Arena isn't installed on this Mac")
		return
	}
	launch := s.arenaLauncher
	if launch == nil {
		launch = appstate.LaunchArena
	}
	if err := launch(); err != nil {
		writeInternalError(w, "open MTG Arena", err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}
