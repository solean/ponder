package db

import (
	"context"
	"testing"

	"github.com/solean/ponder/internal/model"
)

func TestOpeningLibraryRemovesEveryOfferedCard(t *testing.T) {
	t.Parallel()

	const (
		landCard  = int64(901)
		spellCard = int64(902)
		basicCard = int64(903) // type line not cached; known by name
		otherCard = int64(904) // type line not cached
	)
	types := map[int64]bool{landCard: true, spellCard: false}
	deck := map[int64]matchGameDeckCard{
		landCard:  {Quantity: 7},
		basicCard: {Quantity: 10, CardName: "Forest"},
		spellCard: {Quantity: 23},
	}
	// A mulligan to six: seven cards seen, one of them put on the bottom.
	hand := model.OpeningHandRow{Decision: "keep", OfferedHandSize: 7, Cards: []model.OpeningHandCardRow{
		{CardID: landCard, Quantity: 2, Kept: true},
		{CardID: basicCard, Quantity: 1, CardName: "Forest", Kept: true},
		{CardID: spellCard, Quantity: 3, Kept: true},
		{CardID: spellCard, Quantity: 1, Kept: false},
	}}

	got := openingLibrary(deck, hand, types)
	if got == nil || got.Cards != 33 || got.Lands != 14 {
		t.Fatalf("library = %#v, want 14 lands in 33 cards", got)
	}

	short := hand
	short.Cards = hand.Cards[:2]
	if got := openingLibrary(deck, short, types); got != nil {
		t.Fatalf("library with a partly seen hand = %#v, want nil", got)
	}

	deck[otherCard] = matchGameDeckCard{Quantity: 1, CardName: "Mystery"}
	if got := openingLibrary(deck, hand, types); got != nil {
		t.Fatalf("library with an unknown card type = %#v, want nil", got)
	}
}

func TestAttachOpeningLibrariesUsesDeckVersionOnlyForGameOne(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}
	store := NewStore(database)
	for _, statement := range []string{
		`INSERT INTO matches (id, arena_match_id, created_at, updated_at) VALUES (1, 'library-match', '', '')`,
		`INSERT INTO decks (id, arena_deck_id, created_at, updated_at) VALUES (1, 'library-deck', '', '')`,
		`INSERT INTO deck_versions (id, deck_id, version_number, cards_hash, created_at) VALUES (1, 1, 1, 'hash', '')`,
		`INSERT INTO deck_version_cards (deck_version_id, section, card_id, quantity) VALUES
			(1, 'main', 901, 17), (1, 'main', 902, 23), (1, 'sideboard', 901, 5)`,
		`INSERT INTO match_decks (match_id, deck_id, snapshot_reason, created_at, deck_version_id) VALUES (1, 1, 'test', '', 1)`,
		`INSERT INTO card_types (arena_id, type_line, updated_at) VALUES (901, 'Land', ''), (902, 'Instant', '')`,
	} {
		if _, err := database.ExecContext(ctx, statement); err != nil {
			t.Fatalf("seed %q: %v", statement, err)
		}
	}
	// Cards never drawn still need a type line for the library to be counted.
	if ids, err := store.ListMatchDeckCardIDs(ctx, 1); err != nil || len(ids) != 2 {
		t.Fatalf("card ids = %v, %v, want the two main deck cards", ids, err)
	}
	hands := []model.OpeningHandRow{{Decision: "keep", OfferedHandSize: 7, Cards: []model.OpeningHandCardRow{
		{CardID: 901, Quantity: 3, Kept: true}, {CardID: 902, Quantity: 4, Kept: true},
	}}}
	games := []model.GameRow{
		{GameNumber: 1, OpeningHands: hands},
		{GameNumber: 2, OpeningHands: hands},
		{GameNumber: 3, OpeningHands: hands},
	}
	snapshots := map[int64]*matchGameDeckSnapshot{
		3: {GameNumber: 3, Main: map[int64]matchGameDeckCard{901: {Quantity: 18}, 902: {Quantity: 22}}},
	}
	if err := store.attachOpeningLibraries(ctx, 1, snapshots, games); err != nil {
		t.Fatalf("attachOpeningLibraries: %v", err)
	}
	if got := games[0].OpeningLibrary; got == nil || got.Cards != 33 || got.Lands != 14 {
		t.Fatalf("game 1 library = %#v, want 14 lands in 33 cards", got)
	}
	if got := games[1].OpeningLibrary; got != nil {
		t.Fatalf("game 2 library = %#v, want nil without a deck report", got)
	}
	if got := games[2].OpeningLibrary; got == nil || got.Cards != 33 || got.Lands != 15 {
		t.Fatalf("game 3 library = %#v, want 15 lands in 33 cards", got)
	}
}
