package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func newArenaAccountsServer(t *testing.T, personas ...string) (*Server, *appstate.Service, *sql.DB) {
	t.Helper()
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "accounts.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	for i, persona := range personas {
		// Each account has one more match than the one before it.
		for n := 0; n <= i; n++ {
			if _, err := database.ExecContext(ctx, `
				INSERT INTO matches (arena_match_id, persona_id, result, started_at, created_at, updated_at)
				VALUES (?, ?, 'win', ?, 'now', 'now')
			`, persona+"-"+string(rune('a'+n)), persona, "2026-11-0"+string(rune('1'+i))+"T10:00:00Z"); err != nil {
				t.Fatal(err)
			}
		}
	}
	store := db.NewStore(database)
	service, err := appstate.NewService(appstate.Options{Store: store, DBPath: dbPath, SupportDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	return NewServer(store, "", service), service, database
}

func selectArenaAccount(t *testing.T, service *appstate.Service, selection string) {
	t.Helper()
	cfg := service.Config()
	cfg.ArenaAccount = selection
	if _, err := service.UpdateConfig(cfg); err != nil {
		t.Fatal(err)
	}
}

func getOverviewTotal(t *testing.T, handler http.Handler) int64 {
	t.Helper()
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, localRequest(http.MethodGet, "/api/overview", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("overview: %d %s", rec.Code, rec.Body.String())
	}
	var overview model.Overview
	if err := json.Unmarshal(rec.Body.Bytes(), &overview); err != nil {
		t.Fatal(err)
	}
	return overview.TotalMatches
}

func TestArenaAccountSettingScopesData(t *testing.T) {
	server, service, _ := newArenaAccountsServer(t, "ACCOUNT_A", "ACCOUNT_B")
	handler := server.Handler()

	// Automatic, with no live log: every account.
	if got := getOverviewTotal(t, handler); got != 3 {
		t.Fatalf("automatic total = %d, want 3", got)
	}

	selectArenaAccount(t, service, "ACCOUNT_A")
	if got := getOverviewTotal(t, handler); got != 1 {
		t.Fatalf("account A total = %d, want 1", got)
	}

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, localRequest(http.MethodGet, "/api/arena-accounts", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("arena accounts: %d %s", rec.Code, rec.Body.String())
	}
	var accounts arenaAccountsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &accounts); err != nil {
		t.Fatal(err)
	}
	if len(accounts.Accounts) != 2 || accounts.Selection != "ACCOUNT_A" || accounts.ActiveAccount != "ACCOUNT_A" || !accounts.CanSelect {
		t.Fatalf("arena accounts = %+v", accounts)
	}

	selectArenaAccount(t, service, appstate.ArenaAccountAll)
	if got := getOverviewTotal(t, handler); got != 3 {
		t.Fatalf("all accounts total = %d, want 3", got)
	}

	// An account that no longer exists falls back to the automatic choice.
	selectArenaAccount(t, service, "GONE")
	if got := getOverviewTotal(t, handler); got != 3 {
		t.Fatalf("missing account total = %d, want 3", got)
	}
}

func TestArenaAccountSettingIgnoredWithOneAccount(t *testing.T) {
	server, service, database := newArenaAccountsServer(t, "ACCOUNT_A")
	// Untagged rows stay visible while there is nothing to choose between.
	if _, err := database.ExecContext(context.Background(), `
		INSERT INTO matches (arena_match_id, created_at, updated_at) VALUES ('untagged', 'now', 'now')
	`); err != nil {
		t.Fatal(err)
	}
	selectArenaAccount(t, service, "ACCOUNT_A")
	if got := getOverviewTotal(t, server.Handler()); got != 2 {
		t.Fatalf("single-account total = %d, want 2", got)
	}
}

func TestDisplayedAccountGuardsHistoryRoutes(t *testing.T) {
	server, service, database := newArenaAccountsServer(t, "ACCOUNT_A", "ACCOUNT_B")
	handler := server.Handler()
	if _, err := database.Exec(`
		INSERT INTO decks (id, arena_deck_id, persona_id, created_at, updated_at) VALUES (1,'deck-a','ACCOUNT_A','now','now');
		INSERT INTO draft_sessions (id, event_name, persona_id, is_bot_draft, created_at, updated_at)
		VALUES (1,'QuickDraft_FDN_20261101','ACCOUNT_A',1,'now','now');
		INSERT INTO draft_picks (draft_session_id, pack_number, pick_number, picked_card_ids, created_at)
		VALUES (1,1,1,'[123]','now');
	`); err != nil {
		t.Fatal(err)
	}
	request := func(path, body string, want int) string {
		t.Helper()
		method := http.MethodGet
		if body != "" {
			method = http.MethodPost
		}
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(method, "/api/"+path, strings.NewReader(body)))
		if rec.Code != want {
			t.Fatalf("%s %s: got %d, want %d: %s", method, path, rec.Code, want, rec.Body.String())
		}
		return rec.Body.String()
	}
	selectArenaAccount(t, service, "ACCOUNT_A")
	request("matches/1/tags", `{"tags":["alpha"]}`, http.StatusOK)
	request("decks/1/notes", `{"kind":"general","title":"Keep","content":"original"}`, http.StatusCreated)
	selectArenaAccount(t, service, "ACCOUNT_B")
	for _, path := range []string{
		"matches/1", "matches/1/timeline", "matches/1/replay", "matches/1/replay-status", "matches/1/review?game=1",
		"decks/1", "decks/1/notes", "decks/1/analytics", "decks/1/analytics/games", "decks/1/matchups", "decks/1/matchups/refs", "decks/1/primer",
		"drafts/1/picks",
	} {
		request(path, "", http.StatusNotFound)
	}
	for path, body := range map[string]string{
		"matches/1/bookmark":           `{"saved":true}`,
		"matches/1/tags":               `{"tags":[]}`,
		"matches/1/opponent-archetype": `{"archetype":""}`,
		"decks/1/notes":                `{"kind":"general","title":"Other","content":"other"}`,
		"decks/1/notes/1":              `{"kind":"general","title":"Change","content":"changed"}`,
		"decks/1/notes/1/delete":       `{}`,
	} {
		request(path, body, http.StatusNotFound)
	}
	if tags := request("match-tags", "", http.StatusOK); strings.Contains(tags, "alpha") {
		t.Fatalf("other account's tag in suggestions: %s", tags)
	}
	request("matches/2", "", http.StatusOK)
	selectArenaAccount(t, service, appstate.ArenaAccountAll)
	request("decks/1", "", http.StatusOK)
	if picks := request("drafts/1/picks", "", http.StatusOK); !strings.Contains(picks, "123") {
		t.Fatalf("missing picks: %s", picks)
	}
	if tags := request("match-tags", "", http.StatusOK); !strings.Contains(tags, "alpha") {
		t.Fatalf("missing tag: %s", tags)
	}
	if notes := request("decks/1/notes", "", http.StatusOK); !strings.Contains(notes, "original") || strings.Contains(notes, "other") {
		t.Fatalf("notes changed: %s", notes)
	}
}

func TestLiveOverlayFollowsPlayButTitlebarFollowsDisplayedAccount(t *testing.T) {
	server, service, database := newArenaAccountsServer(t, "ACCOUNT_A", "ACCOUNT_B")
	if _, err := database.Exec(`UPDATE matches SET result=NULL, started_at=? WHERE id=1`, time.Now().UTC().Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}
	handler := server.Handler()
	check := func(path string, wantLive bool) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(http.MethodGet, path, nil))
		var out struct {
			Live *model.LiveMatch `json:"live"`
		}
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil || (out.Live != nil) != wantLive {
			t.Fatalf("%s: %d %s, want live=%t", path, rec.Code, rec.Body.String(), wantLive)
		}
	}
	selectArenaAccount(t, service, "ACCOUNT_B")
	check("/api/live", true)
	check("/api/live?view=titlebar", false)
	selectArenaAccount(t, service, "ACCOUNT_A")
	check("/api/live?view=titlebar", true)
}
