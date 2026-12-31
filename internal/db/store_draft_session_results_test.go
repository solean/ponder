package db

import (
	"context"
	"fmt"
	"testing"
	"time"
)

func TestListDraftSessionsIncludesMatchedDeckResults(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}

	store := NewStore(database)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}

	sessionID, err := store.EnsureDraftSession(ctx, tx, "PremierDraft_TMT_20260303", ptrString("draft-results"), false, "2026-04-04T00:33:13.720644Z")
	if err != nil {
		t.Fatalf("EnsureDraftSession: %v", err)
	}
	if err := store.CompleteDraftSession(ctx, tx, "PremierDraft_TMT_20260303", ptrString("draft-results"), false, "2026-04-04T00:46:25.744975Z"); err != nil {
		t.Fatalf("CompleteDraftSession: %v", err)
	}
	if err := store.InsertDraftPick(ctx, tx, sessionID, 1, 1, []int64{1001}, nil, "2026-04-04T00:33:13.720644Z"); err != nil {
		t.Fatalf("InsertDraftPick: %v", err)
	}

	deckID, err := store.UpsertDeck(ctx, tx, "draft-deck-results", "PremierDraft_TMT_20260303", "Draft Deck", "Draft", "test", "2026-04-04T00:49:51.310561Z", nil)
	if err != nil {
		t.Fatalf("UpsertDeck: %v", err)
	}

	matchStarts := []struct {
		id     string
		result string
		start  string
		end    string
	}{
		{"match-1", "win", "2026-04-04T00:50:21.247Z", "2026-04-04T00:58:26.522Z"},
		{"match-2", "win", "2026-04-04T00:59:03.113Z", "2026-04-04T01:11:00.737Z"},
		{"match-3", "loss", "2026-04-04T01:12:12.386Z", "2026-04-04T01:17:44.007Z"},
	}
	for _, match := range matchStarts {
		if _, err := store.UpsertMatchStart(ctx, tx, match.id, "PremierDraft_TMT_20260303", 1, match.start); err != nil {
			t.Fatalf("UpsertMatchStart(%s): %v", match.id, err)
		}
		if _, _, _, err := store.UpdateMatchEnd(ctx, tx, match.id, 1, map[string]int64{"win": 1, "loss": 2}[match.result], 0, 0, "", match.end); err != nil {
			t.Fatalf("UpdateMatchEnd(%s): %v", match.id, err)
		}
		if err := store.LinkMatchToLatestDeckByEvent(ctx, tx, match.id, "PremierDraft_TMT_20260303", "test"); err != nil {
			t.Fatalf("LinkMatchToLatestDeckByEvent(%s): %v", match.id, err)
		}
	}

	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}

	rows, err := store.ListDraftSessions(ctx)
	if err != nil {
		t.Fatalf("ListDraftSessions: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("len(ListDraftSessions) = %d, want 1", len(rows))
	}
	if rows[0].Wins == nil || *rows[0].Wins != 2 {
		t.Fatalf("Wins = %v, want 2", rows[0].Wins)
	}
	if rows[0].Losses == nil || *rows[0].Losses != 1 {
		t.Fatalf("Losses = %v, want 1", rows[0].Losses)
	}
	if rows[0].DeckID == nil || *rows[0].DeckID != deckID {
		t.Fatalf("DeckID = %v, want %d", rows[0].DeckID, deckID)
	}
}

func TestListDraftSessionsGivesReentriesTheirOwnDeck(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}

	store := NewStore(database)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}

	const event = "PremierDraft_HOB_20260811"
	drafts := []struct {
		draftID, started, completed, deckArenaID, deckTS string
	}{
		{"draft-a", "2026-09-01T10:00:00Z", "2026-09-01T10:20:00Z", "deck-a", "2026-09-01T10:25:00Z"},
		{"draft-b", "2026-09-03T10:00:00Z", "2026-09-03T10:20:00Z", "deck-b", "2026-09-03T10:25:00Z"},
		// Abandoned before building: must not borrow draft-c's deck.
		{"draft-abandoned", "2026-09-05T10:00:00Z", "2026-09-05T10:20:00Z", "", ""},
		{"draft-c", "2026-09-07T10:00:00Z", "2026-09-07T10:20:00Z", "deck-c", "2026-09-07T10:25:00Z"},
	}
	deckIDs := map[string]int64{}
	for _, draft := range drafts {
		if _, err := store.EnsureDraftSession(ctx, tx, event, ptrString(draft.draftID), false, draft.started); err != nil {
			t.Fatalf("EnsureDraftSession(%s): %v", draft.draftID, err)
		}
		if err := store.CompleteDraftSession(ctx, tx, event, ptrString(draft.draftID), false, draft.completed); err != nil {
			t.Fatalf("CompleteDraftSession(%s): %v", draft.draftID, err)
		}
		if draft.deckArenaID == "" {
			continue
		}
		deckID, err := store.UpsertDeck(ctx, tx, draft.deckArenaID, event, "Draft Deck", "Draft", "test", draft.deckTS, nil)
		if err != nil {
			t.Fatalf("UpsertDeck(%s): %v", draft.deckArenaID, err)
		}
		deckIDs[draft.draftID] = deckID
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}

	rows, err := store.ListDraftSessions(ctx)
	if err != nil {
		t.Fatalf("ListDraftSessions: %v", err)
	}
	if len(rows) != 4 {
		t.Fatalf("len(ListDraftSessions) = %d, want 4", len(rows))
	}
	for _, row := range rows {
		want, hasDeck := deckIDs[*row.DraftID]
		if !hasDeck {
			if row.DeckID != nil {
				t.Fatalf("session %s DeckID = %d, want none", *row.DraftID, *row.DeckID)
			}
			continue
		}
		if row.DeckID == nil || *row.DeckID != want {
			t.Fatalf("session %s DeckID = %v, want %d", *row.DraftID, row.DeckID, want)
		}
	}
}

func TestListDraftSessionsLinksUndatedDraftByPool(t *testing.T) {
	t.Parallel()

	const event = "PremierDraft_HOB_20260811"
	cards := func(first, count int64) []int64 {
		ids := make([]int64, count)
		for i := range ids {
			ids[i] = first + int64(i)
		}
		return ids
	}
	// Re-entries of one event share some commons.
	shared := cards(1, 15)
	pool := append(cards(100, 27), shared...)
	otherPool := append(cards(200, 27), shared...)

	type deck struct {
		arenaID string
		cards   []int64
	}
	for _, tc := range []struct {
		name  string
		picks []int64
		// dated drafts come first, each with a deck built right after it.
		dated []deck
		// loose decks belong to no dated draft.
		loose []deck
		want  string
	}{
		{name: "the deck with this pool", picks: pool, loose: []deck{{"other", otherPool}, {"mine", pool}}, want: "mine"},
		{name: "a deck missing a few picks", picks: pool, loose: []deck{{"other", otherPool}, {"mine", pool[:38]}}, want: "mine"},
		{name: "a deck missing too many picks", picks: pool, loose: []deck{{"other", otherPool}, {"near", pool[:37]}}},
		{name: "identical decks tie", picks: pool, loose: []deck{{"first", pool}, {"second", pool}}},
		{name: "nothing submitted", picks: pool, loose: []deck{{"other", otherPool}, {"another", otherPool}}},
		{name: "no shared cards", picks: pool, loose: []deck{{"a", cards(500, 42)}, {"b", cards(600, 42)}}},
		{name: "too few picks to be sure", picks: pool[:19], loose: []deck{{"other", otherPool}, {"mine", pool}}},
		{name: "enough picks to be sure", picks: pool[:20], loose: []deck{{"other", otherPool}, {"mine", pool}}, want: "mine"},
		{name: "a deck another draft claimed", picks: pool, dated: []deck{{"theirs", pool}}, loose: []deck{{"other", otherPool}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			assertUndatedDraftDeck(t, event, tc.picks, func(add func(arenaID string, dated bool, cards []int64)) {
				for _, d := range tc.dated {
					add(d.arenaID, true, d.cards)
				}
				for _, d := range tc.loose {
					add(d.arenaID, false, d.cards)
				}
			}, tc.want)
		})
	}

	t.Run("many re-entries", func(t *testing.T) {
		t.Parallel()
		assertUndatedDraftDeck(t, event, pool, func(add func(arenaID string, dated bool, cards []int64)) {
			for i := range int64(60) {
				add(fmt.Sprintf("dated-%d", i), true, append(cards(1000+100*i, 27), shared...))
			}
			add("other", false, otherPool)
			add("mine", false, pool)
		}, "mine")
	})
}

// assertUndatedDraftDeck lists an undated draft of picks beside the decks seed
// adds, and checks which deck it links to. Each dated deck gets its own draft,
// which must keep it. The deck "mine" has a 1-0 record.
func assertUndatedDraftDeck(
	t *testing.T,
	event string,
	picks []int64,
	seed func(add func(arenaID string, dated bool, cards []int64)),
	want string,
) {
	t.Helper()
	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}
	store := NewStore(database)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	addDraft := func(draftID string, start time.Time, picks []int64) int64 {
		id, err := store.EnsureDraftSession(ctx, tx, event, &draftID, false, start.Format(time.RFC3339))
		must(err)
		must(store.CompleteDraftSession(ctx, tx, event, &draftID, false, start.Add(20*time.Minute).Format(time.RFC3339)))
		for i, card := range picks {
			must(store.InsertDraftPick(ctx, tx, id, int64(i/14+1), int64(i%14+1), []int64{card}, nil, start.Format(time.RFC3339)))
		}
		return id
	}

	start := time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)
	deckIDs := map[string]int64{}
	datedDrafts := map[int64]string{}
	seed(func(arenaID string, dated bool, cardIDs []int64) {
		start = start.Add(24 * time.Hour)
		built := start.Add(-12 * time.Hour)
		if dated {
			datedDrafts[addDraft("draft-"+arenaID, start, cardIDs)] = arenaID
			built = start.Add(30 * time.Minute)
		} else if len(datedDrafts) > 0 {
			// Before every dated draft, so only the pool can place it.
			built = time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
		}
		var deckCards []DeckCard
		for i, card := range cardIDs {
			section := "main"
			if i >= 23 {
				section = "sideboard"
			}
			deckCards = append(deckCards, DeckCard{Section: section, CardID: card, Quantity: 1})
		}
		deckIDs[arenaID], err = store.UpsertDeck(ctx, tx, arenaID, event, arenaID, "Draft", "test", built.Format(time.RFC3339), deckCards)
		must(err)
	})
	undated := addDraft("draft-undated", start.Add(48*time.Hour), picks)
	_, err = tx.ExecContext(ctx, `UPDATE draft_sessions SET started_at = NULL, completed_at = NULL WHERE id = ?`, undated)
	must(err)
	if deckID, ok := deckIDs["mine"]; ok {
		matchID, err := store.UpsertMatchStart(ctx, tx, "match-mine", event, 1, "2026-10-30T10:00:00Z")
		must(err)
		_, _, _, err = store.UpdateMatchEnd(ctx, tx, "match-mine", 1, 1, 0, 0, "", "2026-10-30T10:10:00Z")
		must(err)
		_, err = tx.ExecContext(ctx, `INSERT OR REPLACE INTO match_decks (match_id, deck_id, snapshot_reason, created_at) VALUES (?, ?, 'test', '2026-10-30T10:00:00Z')`, matchID, deckID)
		must(err)
	}
	must(tx.Commit())

	rows, err := store.ListDraftSessions(ctx)
	must(err)
	if len(rows) != len(datedDrafts)+1 {
		t.Fatalf("len(ListDraftSessions) = %d, want %d", len(rows), len(datedDrafts)+1)
	}
	for _, row := range rows {
		name := want
		if row.ID != undated {
			name = datedDrafts[row.ID]
		}
		if name == "" {
			if row.DeckID != nil {
				t.Errorf("draft %s DeckID = %d, want none", *row.DraftID, *row.DeckID)
			}
			continue
		}
		if row.DeckID == nil || *row.DeckID != deckIDs[name] {
			t.Errorf("draft %s DeckID = %v, want %d", *row.DraftID, row.DeckID, deckIDs[name])
		}
		if row.ID == undated && (row.Wins == nil || *row.Wins != 1 || row.Losses == nil || *row.Losses != 0) {
			t.Errorf("undated draft record = %v-%v, want 1-0", row.Wins, row.Losses)
		}
	}
}
