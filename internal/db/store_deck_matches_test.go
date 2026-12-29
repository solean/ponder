package db

import (
	"context"
	"reflect"
	"testing"
)

// The deck page and the match list draw the same table, so a deck's matches
// have to carry the same fields as the list's.
func TestGetDeckDetailMatchesCarryMatchListFields(t *testing.T) {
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
	if _, err := store.UpsertDeck(ctx, tx, "deck", "Traditional_Ladder", "Deck", "Standard",
		"test", "2026-07-25T00:00:00Z", nil); err != nil {
		t.Fatalf("UpsertDeck: %v", err)
	}
	matchIDs := map[string]int64{}
	for arenaID, startedAt := range map[string]string{
		"plain":  "2026-07-25T01:00:00Z",
		"marked": "2026-07-25T02:00:00Z",
	} {
		matchID, err := store.UpsertMatchStart(ctx, tx, arenaID, "Traditional_Ladder", 1, startedAt)
		if err != nil {
			t.Fatalf("UpsertMatchStart(%s): %v", arenaID, err)
		}
		if linked, err := store.LinkMatchToDeckByArenaDeckID(ctx, tx, arenaID, "deck", "event_deck"); err != nil || !linked {
			t.Fatalf("LinkMatchToDeckByArenaDeckID(%s) = %v, %v", arenaID, linked, err)
		}
		matchIDs[arenaID] = matchID
	}
	// An odd first turn played by us means we were on the play.
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO match_card_plays (match_id, game_number, instance_id, card_id, owner_seat_id, first_public_zone, turn_number, created_at)
		VALUES (?, 1, 1, 100, 1, 'battlefield', 1, '2026-07-25T02:00:00Z')
	`, matchIDs["marked"]); err != nil {
		t.Fatalf("insert card play: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}
	if err := store.SetMatchBookmark(ctx, matchIDs["marked"], true); err != nil {
		t.Fatalf("SetMatchBookmark: %v", err)
	}
	if err := store.SetMatchTags(ctx, matchIDs["marked"], []string{"flood", "misplay"}); err != nil {
		t.Fatalf("SetMatchTags: %v", err)
	}

	deck, err := store.GetDeckDetail(ctx, 1, 10)
	if err != nil {
		t.Fatalf("GetDeckDetail: %v", err)
	}
	if len(deck.Matches) != 2 {
		t.Fatalf("deck matches = %d, want 2", len(deck.Matches))
	}
	marked, plain := deck.Matches[0], deck.Matches[1]
	if marked.ArenaMatchID != "marked" || !marked.Saved || marked.BestOf != "bo3" || marked.PlayDraw != "play" ||
		!reflect.DeepEqual(marked.Tags, []string{"flood", "misplay"}) {
		t.Fatalf("marked match = %#v", marked)
	}
	if plain.Saved || plain.PlayDraw != "" || plain.Tags == nil || len(plain.Tags) != 0 {
		t.Fatalf("plain match = %#v", plain)
	}
}
