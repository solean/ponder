package db

import (
	"context"
	"database/sql"
	"testing"
)

// seedTwoArenaAccounts writes two accounts' matches, decks, drafts and
// economy: ACCOUNT_A ("alpha") with a win and a loss, ACCOUNT_B ("beta")
// with one win played later.
func seedTwoArenaAccounts(t *testing.T, conn *sql.DB) {
	t.Helper()
	ctx := context.Background()
	if err := Init(ctx, conn); err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`INSERT INTO matches (id, arena_match_id, persona_id, event_name, result, started_at, created_at, updated_at) VALUES
			(1, 'a-1', 'ACCOUNT_A', 'Ladder', 'win', '2026-11-01T10:00:00Z', 'now', 'now'),
			(2, 'a-2', 'ACCOUNT_A', 'QuickDraft_FDN_20261101', 'loss', '2026-11-02T10:00:00Z', 'now', 'now'),
			(3, 'b-1', 'ACCOUNT_B', 'Ladder', 'win', '2026-11-03T10:00:00Z', 'now', 'now')`,
		`INSERT INTO decks (id, arena_deck_id, persona_id, name, format, created_at, updated_at) VALUES
			(1, 'deck-a', 'ACCOUNT_A', 'Alpha Deck', 'Standard', 'now', 'now'),
			(2, 'deck-b', 'ACCOUNT_B', 'Beta Deck', 'Standard', 'now', 'now')`,
		`INSERT INTO match_decks (match_id, deck_id, snapshot_reason, created_at) VALUES
			(1, 1, 'test', 'now'), (3, 2, 'test', 'now')`,
		`INSERT INTO draft_sessions (event_name, draft_id, persona_id, is_bot_draft, started_at, created_at, updated_at) VALUES
			('QuickDraft_FDN_20261101', 'draft-a', 'ACCOUNT_A', 1, '2026-11-02T09:00:00Z', 'now', 'now')`,
		`INSERT INTO economy_snapshots (log_path, line_no, persona_id, observed_at, gold, created_at) VALUES
			('Player.log', 1, 'ACCOUNT_A', '2026-11-01T09:00:00Z', 1000, 'now'),
			('Player.log', 2, 'ACCOUNT_B', '2026-11-03T09:00:00Z', 50, 'now')`,
		`INSERT INTO app_metadata (key, value, updated_at) VALUES
			('player_name', 'beta', 'now'),
			('player_name:ACCOUNT_A', 'alpha', 'now'),
			('player_name:ACCOUNT_B', 'beta', 'now')`,
	}
	for _, statement := range statements {
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
}

func TestListArenaAccountsNamesAndCountsEachAccount(t *testing.T) {
	conn := openTempSQLiteDB(t)
	seedTwoArenaAccounts(t, conn)

	accounts, err := NewStore(conn).ListArenaAccounts(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(accounts) != 2 {
		t.Fatalf("accounts = %+v, want two", accounts)
	}
	// Most recently played first.
	if got := accounts[0]; got.PersonaID != "ACCOUNT_B" || got.PlayerName != "beta" || got.MatchCount != 1 {
		t.Fatalf("first account = %+v", got)
	}
	if got := accounts[1]; got.PersonaID != "ACCOUNT_A" || got.PlayerName != "alpha" || got.MatchCount != 2 {
		t.Fatalf("second account = %+v", got)
	}
}

func TestAccountScopeLimitsListsAndStats(t *testing.T) {
	conn := openTempSQLiteDB(t)
	seedTwoArenaAccounts(t, conn)
	store := NewStore(conn)
	all := context.Background()
	alpha := WithArenaAccount(all, "ACCOUNT_A")

	overview, err := store.Overview(alpha, 10)
	if err != nil {
		t.Fatal(err)
	}
	if overview.PlayerName != "alpha" || overview.TotalMatches != 2 || overview.Wins != 1 || overview.Losses != 1 || len(overview.Recent) != 2 {
		t.Fatalf("scoped overview = %+v", overview)
	}
	overview, err = store.Overview(all, 10)
	if err != nil {
		t.Fatal(err)
	}
	if overview.PlayerName != "beta" || overview.TotalMatches != 3 {
		t.Fatalf("unscoped overview = %+v", overview)
	}

	if count, err := store.CountMatches(alpha, "Ladder", ""); err != nil || count != 1 {
		t.Fatalf("scoped ladder count = %d, %v; want 1", count, err)
	}
	if count, err := store.CountMatches(all, "Ladder", ""); err != nil || count != 2 {
		t.Fatalf("unscoped ladder count = %d, %v; want 2", count, err)
	}

	decks, err := store.ListDecksByScope(alpha, "constructed")
	if err != nil {
		t.Fatal(err)
	}
	if len(decks) != 1 || decks[0].DeckName != "Alpha Deck" {
		t.Fatalf("scoped decks = %+v", decks)
	}

	drafts, err := store.ListDraftSessions(WithArenaAccount(all, "ACCOUNT_B"))
	if err != nil {
		t.Fatal(err)
	}
	if len(drafts) != 0 {
		t.Fatalf("account B drafts = %+v, want none", drafts)
	}

	history, err := store.ListEconomyHistory(alpha)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 1 || history[0].Gold != 1000 {
		t.Fatalf("scoped economy history = %+v", history)
	}

	matchups, err := store.ListMatchupMatchRows(WithArenaAccount(all, "ACCOUNT_B"), 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(matchups) != 1 || matchups[0].MatchID != 3 {
		t.Fatalf("account B matchup rows = %+v", matchups)
	}
}

func TestWithArenaAccountIgnoresInvalidIDs(t *testing.T) {
	ctx := WithArenaAccount(context.Background(), "x' OR '1'='1")
	if got := ArenaAccountFromContext(ctx); got != "" {
		t.Fatalf("invalid persona kept as %q", got)
	}
	if got := accountScope(ctx, "persona_id"); got != "1" {
		t.Fatalf("scope for invalid persona = %q, want 1", got)
	}
}
