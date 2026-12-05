package db

import (
	"context"
	"testing"

	"github.com/solean/ponder/internal/model"
)

const (
	elvesID       = 100
	elvesReprint  = 101
	forestID      = 200
	negateID      = 300
	unnamedCardID = 999
)

// seedCardUsage builds three decks:
//   - "Elves" (constructed): v1 runs 4 Llanowar Elves and wins a match; v2 cuts
//     them, sideboards Negate, and loses a match.
//   - a draft deck that mainboards the Llanowar Elves reprint and sideboards
//     Negate, and wins a match.
//   - "Control" (constructed): sideboards one Llanowar Elves, never played.
func seedCardUsage(t *testing.T) *Store {
	t.Helper()
	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}
	store := NewStore(database)
	if err := store.UpsertCardNames(ctx, map[int64]string{
		elvesID:      "Llanowar Elves",
		elvesReprint: "Llanowar Elves",
		forestID:     "Forest",
		negateID:     "Negate",
	}); err != nil {
		t.Fatalf("UpsertCardNames: %v", err)
	}

	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}
	defer tx.Rollback()

	upsertDeck := func(arenaID, event, name, format, updated string, cards []DeckCard) {
		t.Helper()
		if _, err := store.UpsertDeck(ctx, tx, arenaID, event, name, format, "test", updated, cards); err != nil {
			t.Fatalf("UpsertDeck %s: %v", arenaID, err)
		}
	}
	playMatch := func(arenaMatchID, event, arenaDeckID, startedAt, result string) {
		t.Helper()
		if _, err := store.UpsertMatchStart(ctx, tx, arenaMatchID, event, 1, startedAt); err != nil {
			t.Fatalf("UpsertMatchStart: %v", err)
		}
		if ok, err := store.LinkMatchToDeckByArenaDeckID(ctx, tx, arenaMatchID, arenaDeckID, "event_deck"); err != nil || !ok {
			t.Fatalf("LinkMatchToDeckByArenaDeckID = %v, %v", ok, err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE matches SET result = ? WHERE arena_match_id = ?`, result, arenaMatchID); err != nil {
			t.Fatalf("set result: %v", err)
		}
	}

	upsertDeck("elves", "Ladder", "Elves", "Standard", "2026-11-01T00:00:00Z", []DeckCard{
		{Section: "main", CardID: elvesID, Quantity: 4},
		{Section: "main", CardID: forestID, Quantity: 20},
		{Section: "main", CardID: unnamedCardID, Quantity: 1},
	})
	playMatch("m1", "Ladder", "elves", "2026-11-02T00:00:00Z", "win")
	upsertDeck("elves", "Ladder", "Elves", "Standard", "2026-11-03T00:00:00Z", []DeckCard{
		{Section: "main", CardID: forestID, Quantity: 20},
		{Section: "sideboard", CardID: negateID, Quantity: 2},
	})
	playMatch("m2", "Ladder", "elves", "2026-11-04T00:00:00Z", "loss")

	upsertDeck("draft", "PremierDraft_FDN_20261101", "Draft Deck", "Draft", "2026-11-05T00:00:00Z", []DeckCard{
		{Section: "main", CardID: elvesReprint, Quantity: 1},
		{Section: "sideboard", CardID: negateID, Quantity: 1},
	})
	playMatch("m3", "PremierDraft_FDN_20261101", "draft", "2026-11-06T00:00:00Z", "win")

	upsertDeck("control", "Ladder", "Control", "Standard", "2026-11-07T00:00:00Z", []DeckCard{
		{Section: "main", CardID: forestID, Quantity: 10},
		{Section: "sideboard", CardID: elvesID, Quantity: 1},
	})

	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}
	return store
}

func TestListDeckCardIndexGroupsPrintingsByName(t *testing.T) {
	t.Parallel()
	store := seedCardUsage(t)

	entries, err := store.ListDeckCardIndex(context.Background())
	if err != nil {
		t.Fatalf("ListDeckCardIndex: %v", err)
	}
	byName := make(map[string]model.CardIndexEntry)
	var names []string
	for _, entry := range entries {
		byName[entry.CardName] = entry
		names = append(names, entry.CardName)
	}
	if got, want := names, []string{"Forest", "Llanowar Elves", "Negate"}; !equalStrings(got, want) {
		t.Fatalf("names = %v, want %v (sorted, unnamed cards left out)", got, want)
	}

	elves := byName["Llanowar Elves"]
	if elves.CardID != elvesID || len(elves.CardIDs) != 2 || elves.CardIDs[1] != elvesReprint {
		t.Fatalf("elves printings = %d %v, want %d first of [%d %d]", elves.CardID, elves.CardIDs, elvesID, elvesID, elvesReprint)
	}
	if elves.ConstructedDecks != 1 || elves.DraftDecks != 1 || elves.SideboardDecks != 1 {
		t.Fatalf("elves counts = %+v, want 1 constructed (cut since), 1 draft, 1 sideboard-only", elves)
	}

	negate := byName["Negate"]
	if negate.ConstructedDecks != 0 || negate.DraftDecks != 0 || negate.SideboardDecks != 2 {
		t.Fatalf("negate counts = %+v, want 2 sideboard-only", negate)
	}
}

func TestListUnnamedDeckCardIDs(t *testing.T) {
	t.Parallel()
	store := seedCardUsage(t)

	ids, err := store.ListUnnamedDeckCardIDs(context.Background())
	if err != nil {
		t.Fatalf("ListUnnamedDeckCardIDs: %v", err)
	}
	if len(ids) != 1 || ids[0] != unnamedCardID {
		t.Fatalf("ids = %v, want [%d] (only in an old version)", ids, unnamedCardID)
	}
}

func TestListCardDeckUsage(t *testing.T) {
	t.Parallel()
	store := seedCardUsage(t)

	decks, err := store.ListCardDeckUsage(context.Background(), []int64{elvesID, elvesReprint})
	if err != nil {
		t.Fatalf("ListCardDeckUsage: %v", err)
	}
	if len(decks) != 3 {
		t.Fatalf("len = %d, want 3: %+v", len(decks), decks)
	}
	// Newest play first; the never-played deck last.
	draft, elves, control := decks[0], decks[1], decks[2]
	if draft.DeckName != "Draft Deck" || elves.DeckName != "Elves" || control.DeckName != "Control" {
		t.Fatalf("order = %q, %q, %q", draft.DeckName, elves.DeckName, control.DeckName)
	}

	if !draft.IsDraft || draft.MainQuantity != 1 || !draft.InMainboard || draft.Wins != 1 || draft.Matches != 1 {
		t.Fatalf("draft = %+v", draft)
	}

	if elves.IsDraft || elves.MainQuantity != 0 || elves.SideboardQuantity != 0 || elves.PeakMainQuantity != 4 || !elves.InMainboard {
		t.Fatalf("elves quantities = %+v, want cut after peaking at 4", elves)
	}
	if elves.VersionsWithCard != 1 || elves.VersionCount != 2 {
		t.Fatalf("elves versions = %d of %d, want 1 of 2", elves.VersionsWithCard, elves.VersionCount)
	}
	if elves.Matches != 1 || elves.Wins != 1 || elves.Losses != 0 || elves.DeckMatches != 2 {
		t.Fatalf("elves record = %+v, want 1–0 in 1 of 2 matches", elves)
	}
	if elves.LastPlayedAt != "2026-11-02T00:00:00Z" {
		t.Fatalf("elves last played = %q, want the match on v1", elves.LastPlayedAt)
	}

	if control.InMainboard || control.SideboardQuantity != 1 || control.Matches != 0 || control.LastPlayedAt != "" {
		t.Fatalf("control = %+v, want sideboard-only and unplayed", control)
	}
}

func TestListDeckCardIDsAmong(t *testing.T) {
	t.Parallel()
	store := seedCardUsage(t)

	ids, err := store.ListDeckCardIDsAmong(context.Background(), []int64{elvesID, elvesReprint, 424242})
	if err != nil {
		t.Fatalf("ListDeckCardIDsAmong: %v", err)
	}
	if len(ids) != 2 || ids[0] != elvesID || ids[1] != elvesReprint {
		t.Fatalf("ids = %v, want only the printings decks ran", ids)
	}
}

func TestListCardDeckUsageEmpty(t *testing.T) {
	t.Parallel()
	store := seedCardUsage(t)

	decks, err := store.ListCardDeckUsage(context.Background(), []int64{424242})
	if err != nil {
		t.Fatalf("ListCardDeckUsage: %v", err)
	}
	if decks == nil || len(decks) != 0 {
		t.Fatalf("decks = %#v, want an empty, non-nil slice", decks)
	}
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}
