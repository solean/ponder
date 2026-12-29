package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/solean/ponder/internal/appstate"
)

func TestRuntimeArenaUsesLocator(t *testing.T) {
	running := true
	server := NewServer(nil, "", &appstate.Service{})
	server.SetArenaLocator(func() appstate.ArenaStatus {
		return appstate.ArenaStatus{Installed: true, AppPath: "/Applications/MTGA.app", Running: &running, CanLaunch: true}
	})

	rec := httptest.NewRecorder()
	server.handleRuntimeArena(rec, localRequest(http.MethodGet, "/api/runtime/arena", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", rec.Code, http.StatusOK)
	}
	var got appstate.ArenaStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Installed || got.AppPath != "/Applications/MTGA.app" || got.Running == nil || !*got.Running {
		t.Fatalf("arena = %+v", got)
	}
}

func TestRuntimeArenaLaunchRequiresInstall(t *testing.T) {
	launched := false
	server := NewServer(nil, "", &appstate.Service{})
	server.arenaLauncher = func() error { launched = true; return nil }
	server.SetArenaLocator(func() appstate.ArenaStatus { return appstate.ArenaStatus{} })

	rec := httptest.NewRecorder()
	server.handleRuntimeArenaLaunch(rec, localRequest(http.MethodPost, "/api/runtime/arena/launch", nil))
	if rec.Code != http.StatusBadRequest || launched {
		t.Fatalf("status = %d launched = %v, want 400 without launching", rec.Code, launched)
	}

	server.SetArenaLocator(func() appstate.ArenaStatus { return appstate.ArenaStatus{Installed: true, CanLaunch: true} })
	rec = httptest.NewRecorder()
	server.handleRuntimeArenaLaunch(rec, localRequest(http.MethodPost, "/api/runtime/arena/launch", nil))
	if rec.Code != http.StatusOK || !launched {
		t.Fatalf("status = %d launched = %v, want 200 after launching", rec.Code, launched)
	}
}

func TestLiveArenaDeckViewNeedsAnAccount(t *testing.T) {
	server := NewServer(nil, "", &appstate.Service{})
	if got := server.liveArenaDeckView(); got != "" {
		t.Fatalf("deck view without a source = %q, want unknown", got)
	}
	server.SetArenaDeckViewSource(func(account string) appstate.ArenaDeckView {
		t.Errorf("asked for the deck view of account %q", account)
		return appstate.ArenaDeckViewList
	})
	if got := server.liveArenaDeckView(); got != "" {
		t.Fatalf("deck view without an account = %q, want unknown", got)
	}
}
