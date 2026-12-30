package api

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

// arenaAccountsTTL bounds how long the list of known accounts is reused when
// scoping requests. A new account appears only when a new log is ingested,
// so a short delay before the scope notices it is harmless.
const arenaAccountsTTL = 15 * time.Second

type arenaAccountsResponse struct {
	Accounts []model.ArenaAccount `json:"accounts"`
	// Selection is the saved setting: "" (automatic), "all", or a persona ID.
	Selection string `json:"selection"`
	// ActiveAccount is the account lists and stats show now; "" means all.
	ActiveAccount string `json:"activeAccount,omitempty"`
	// LiveAccount is the account in the log live tracking reads, if any.
	LiveAccount string `json:"liveAccount,omitempty"`
	// CanSelect is false in headless serve mode, which has no settings.
	CanSelect bool `json:"canSelect"`
}

func (s *Server) handleArenaAccounts(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	accounts, err := s.store.ListArenaAccounts(r.Context())
	if err != nil {
		writeInternalError(w, "load Arena accounts", err)
		return
	}
	s.cacheArenaAccounts(accounts)

	out := arenaAccountsResponse{Accounts: accounts, CanSelect: s.appState != nil}
	if s.appState != nil {
		out.Selection = s.appState.Config().ArenaAccount
		out.LiveAccount = s.appState.LiveArenaAccount()
	}
	out.ActiveAccount = s.activeArenaAccount(accounts)
	writeJSON(w, http.StatusOK, out)
}

// withArenaAccount scopes history, including the title bar's match link.
// The overlay follows the game and draft being played even while browsing
// another account. Runtime controls and the account list also read all data.
func (s *Server) withArenaAccount(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Without runtime settings there is no selection: show everything.
		if s.appState == nil || s.store == nil ||
			!strings.HasPrefix(r.URL.Path, "/api/") ||
			strings.HasPrefix(r.URL.Path, "/api/runtime/") ||
			r.URL.Path == "/api/live/draft" ||
			(r.URL.Path == "/api/live" && r.URL.Query().Get("view") != "titlebar") ||
			r.URL.Path == "/api/arena-accounts" {
			next.ServeHTTP(w, r)
			return
		}
		if personaID := s.activeArenaAccount(s.knownArenaAccounts(r.Context())); personaID != "" {
			r = r.WithContext(db.WithArenaAccount(r.Context(), personaID))
		}
		next.ServeHTTP(w, r)
	})
}

// activeArenaAccount resolves the account setting against the accounts this
// database holds. With fewer than two accounts there is nothing to choose
// between, so every account is shown, exactly as before accounts existed.
// The automatic setting follows the live log only while Arena is running.
func (s *Server) activeArenaAccount(accounts []model.ArenaAccount) string {
	if s.appState == nil || len(accounts) < 2 {
		return ""
	}
	known := func(personaID string) bool {
		for _, account := range accounts {
			if account.PersonaID == personaID {
				return true
			}
		}
		return false
	}

	selection := s.appState.Config().ArenaAccount
	switch {
	case selection == appstate.ArenaAccountAll:
		return ""
	case selection != "" && known(selection):
		return selection
	}
	live := s.appState.LiveArenaAccount()
	if live == "" || !known(live) || !s.arenaRunning() {
		return ""
	}
	return live
}

// arenaRunning reports whether MTG Arena is open. Builds that can't tell
// (headless serve) count it as running, leaving live tracking to decide.
func (s *Server) arenaRunning() bool {
	running := s.locateArena().Running
	return running == nil || *running
}

func (s *Server) knownArenaAccounts(ctx context.Context) []model.ArenaAccount {
	s.arenaAccountsMu.Lock()
	cached, at := s.arenaAccounts, s.arenaAccountsAt
	s.arenaAccountsMu.Unlock()
	if !at.IsZero() && time.Since(at) < arenaAccountsTTL {
		return cached
	}
	accounts, err := s.store.ListArenaAccounts(ctx)
	if err != nil {
		logRequestError("list arena accounts: %v", err)
		return cached
	}
	s.cacheArenaAccounts(accounts)
	return accounts
}

func (s *Server) cacheArenaAccounts(accounts []model.ArenaAccount) {
	s.arenaAccountsMu.Lock()
	s.arenaAccounts = accounts
	s.arenaAccountsAt = time.Now()
	s.arenaAccountsMu.Unlock()
}
