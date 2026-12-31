package db

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"testing"
)

// The history that hid old matches: a few more than one full page. Several
// matches share each start time, and the oldest is saved, tagged and named.
func TestMatchHistoryReachesMatchesPastOnePage(t *testing.T) {
	ctx := context.Background()
	conn := openTempSQLiteDB(t)
	if err := Init(ctx, conn); err != nil {
		t.Fatal(err)
	}
	const total, pageSize = 20015, 20000
	for _, statement := range []string{
		`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 20015)
		 INSERT INTO matches (id, arena_match_id, event_name, opponent_name, result, started_at, created_at, updated_at)
		 SELECT i, 'match-' || i, 'Ladder', CASE i WHEN 1 THEN 'Oldfriend' ELSE 'Opponent' END, 'win',
			strftime('%Y-%m-%dT%H:%M:%SZ', '2021-03-04', '+' || (i / 4) || ' hours'), 'now', 'now' FROM seq`,
		`INSERT INTO decks (id, arena_deck_id, name, format, created_at, updated_at) VALUES (1, 'd', 'First Deck', 'Standard', 'now', 'now')`,
		`INSERT INTO match_decks (match_id, deck_id, snapshot_reason, created_at) VALUES (1, 1, 'test', 'now')`,
	} {
		if _, err := conn.ExecContext(ctx, statement); err != nil {
			t.Fatal(err)
		}
	}
	store := NewStore(conn)
	if err := store.SetMatchBookmark(ctx, 1, true); err != nil {
		t.Fatal(err)
	}
	if err := store.SetMatchTags(ctx, 1, []string{"comeback"}); err != nil {
		t.Fatal(err)
	}

	first, err := store.ListMatches(ctx, pageSize, "", "")
	if err != nil {
		t.Fatal(err)
	}
	// A match recorded between pages must not shift the next one.
	if _, err := conn.ExecContext(ctx, `INSERT INTO matches (arena_match_id, started_at, created_at, updated_at) VALUES ('newest', '2030-01-01T00:00:00Z', 'now', 'now')`); err != nil {
		t.Fatal(err)
	}
	second, err := store.ListMatchesBefore(ctx, first[len(first)-1].ID, pageSize, "", "")
	if err != nil {
		t.Fatal(err)
	}
	all := slices.Concat(first, second)
	if len(all) != total {
		t.Fatalf("two pages hold %d matches, want %d", len(all), total)
	}
	for index, match := range all {
		if want := int64(total - index); match.ID != want {
			t.Fatalf("match at %d = %d, want %d", index, match.ID, want)
		}
	}
	oldest := all[total-1]
	if oldest.Opponent != "Oldfriend" || !oldest.Saved || !slices.Equal(oldest.Tags, []string{"comeback"}) ||
		oldest.DeckName == nil || *oldest.DeckName != "First Deck" || oldest.StartedAt != "2021-03-04T00:00:00Z" {
		t.Fatalf("oldest match = %+v", oldest)
	}

	index, err := store.ListMatchIndex(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(index) != total+1 {
		t.Fatalf("index holds %d matches, want %d", len(index), total+1)
	}
	entry := index[total]
	if entry.ID != 1 || entry.Opponent != "Oldfriend" || entry.DeckName != "First Deck" || entry.Format != "Standard" ||
		entry.Result != "win" || !slices.Equal(entry.Tags, []string{"comeback"}) {
		t.Fatalf("oldest index entry = %+v", entry)
	}
}

func TestMatchPagesAndIndexStayInTheAccount(t *testing.T) {
	conn := openTempSQLiteDB(t)
	seedTwoArenaAccounts(t, conn)
	store := NewStore(conn)
	alpha := WithArenaAccount(context.Background(), "ACCOUNT_A")

	index, err := store.ListMatchIndex(alpha)
	if err != nil {
		t.Fatal(err)
	}
	if len(index) != 2 || index[0].ID != 2 || index[1].ID != 1 {
		t.Fatalf("index = %+v, want alpha's two matches", index)
	}
	page, err := store.ListMatchesBefore(alpha, 2, 10, "", "")
	if err != nil || len(page) != 1 || page[0].ID != 1 {
		t.Fatalf("page after match 2 = %+v, %v; want match 1", page, err)
	}
	if _, err := store.ListMatchesBefore(alpha, 3, 10, "", ""); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("paging from another account's match: err = %v, want ErrNoRows", err)
	}
}
