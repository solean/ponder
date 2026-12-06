package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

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
