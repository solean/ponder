package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func TestProjectLiveDeckSubtractsKnownCards(t *testing.T) {
	t.Parallel()

	cards := []model.DeckCardRow{
		{Section: "main", CardID: 101, Quantity: 2, CardName: "Alpha"},
		{Section: "main", CardID: 102, Quantity: 3, CardName: "Beta"},
		{Section: "sideboard", CardID: 103, Quantity: 1, CardName: "Sideboard"},
	}
	deck, total, library := projectLiveDeck(cards, map[int64]int64{101: 1, 102: 4}, true)
	if total != 5 || library == nil || *library != 1 {
		t.Fatalf("projected totals = %d, %v; want 5, 1", total, library)
	}
	if len(deck) != 3 || deck[0].Remaining == nil || *deck[0].Remaining != 1 ||
		deck[1].Remaining == nil || *deck[1].Remaining != 0 {
		t.Fatalf("projected deck = %#v, want remaining counts 1 and 0", deck)
	}
	if deck[2].Section != "sideboard" || deck[2].Remaining != nil {
		t.Fatalf("sideboard = %#v, want sideboard section without a remaining count", deck[2])
	}
}

func TestProjectLiveDeckCountsFaceDownCards(t *testing.T) {
	t.Parallel()

	cards := []model.DeckCardRow{
		{Section: "main", CardID: 101, Quantity: 2, CardName: "Alpha"},
		{Section: "main", CardID: 102, Quantity: 3, CardName: "Beta"},
	}
	deck, total, library := projectLiveDeck(cards, map[int64]int64{101: 1, model.FaceDownCardID: 2}, true)
	if total != 5 || library == nil || *library != 2 {
		t.Fatalf("projected totals = %d, %v; want 5, 2", total, library)
	}
	if *deck[0].Remaining != 1 || *deck[1].Remaining != 3 {
		t.Fatalf("remaining = %d, %d; want 1, 3, as nobody knows which cards are face down",
			*deck[0].Remaining, *deck[1].Remaining)
	}

	if _, _, library = projectLiveDeck(cards, map[int64]int64{model.FaceDownCardID: 9}, true); *library != 0 {
		t.Fatalf("library = %d, want it never below 0", *library)
	}
}

func TestProjectLiveDeckKeepsSideboardSeparateFromLibrary(t *testing.T) {
	t.Parallel()
	cards := []model.DeckCardRow{
		{Section: "main", CardID: 101, Quantity: 4, CardName: "Alpha"},
		{Section: "sideboard", CardID: 101, Quantity: 2, CardName: "Alpha"},
		{Section: "other", CardID: 102, Quantity: 1},
		{Section: "sideboard", CardID: 103, Quantity: 0},
	}
	for _, stateAvailable := range []bool{false, true} {
		deck, total, library := projectLiveDeck(cards, map[int64]int64{101: 1}, stateAvailable)
		if len(deck) != 2 || total != 4 || deck[1].Remaining != nil {
			t.Fatalf("state available %v: deck = %#v, total = %d", stateAvailable, deck, total)
		}
		if stateAvailable {
			if library == nil || *library != 3 || deck[0].Remaining == nil || *deck[0].Remaining != 3 {
				t.Fatalf("library = %v, main card = %#v; want 3 remaining", library, deck[0])
			}
		} else if library != nil || deck[0].Remaining != nil {
			t.Fatalf("unknown state should omit remaining counts: library = %v, deck = %#v", library, deck)
		}
	}
	deck, total, library := projectLiveDeck(cards[1:2], nil, true)
	if len(deck) != 1 || total != 0 || library != nil {
		t.Fatalf("sideboard-only deck = %#v, total = %d, library = %v", deck, total, library)
	}
}

func TestLiveEndpointProjectsTurnButStoreRetainsArenaTurn(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}

	store := db.NewStore(database)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := store.UpsertMatchStart(ctx, tx, "live-turn-projection", "Ladder", 1,
		time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("upsert match: %v", err)
	}
	if err := store.UpsertMatchCardPlay(ctx, tx, "live-turn-projection", 1, 101, 5001, 1, 4,
		"main1", "battlefield", time.Now().UTC().Format(time.RFC3339Nano), "test"); err != nil {
		t.Fatalf("upsert card play: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	rows, err := store.ListMatches(ctx, 1, "", "")
	if err != nil || len(rows) != 1 {
		t.Fatalf("list matches = %#v, %v", rows, err)
	}
	_, rawTurn, err := store.GetLiveProgress(ctx, rows[0].ID)
	if err != nil {
		t.Fatalf("get raw live progress: %v", err)
	}
	if rawTurn != 4 {
		t.Fatalf("stored live turn = %d, want raw Arena turn 4", rawTurn)
	}

	req := localRequest(http.MethodGet, "/api/live", nil)
	rec := httptest.NewRecorder()
	NewServer(store, "", nil).Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, http.StatusOK, rec.Body.String())
	}

	var response struct {
		Live *model.LiveMatch `json:"live"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Live == nil {
		t.Fatal("live response is nil")
	}
	if response.Live.Mana != nil {
		t.Fatal("mana should be unavailable before a frame")
	}
	if response.Live.TurnNumber != 2 {
		t.Fatalf("displayed live turn = %d, want full turn 2", response.Live.TurnNumber)
	}
}

// The title bar reads /api/live, so an abandoned match must drop out of it when
// the overlay window and menu bar let go of it, and return if play resumes.
func TestLiveEndpointFollowsMatchActivity(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	store := db.NewStore(database)
	handler := NewServer(store, "", nil).Handler()
	timestamp := func(ago time.Duration) string {
		return time.Now().Add(-ago).UTC().Format(time.RFC3339Nano)
	}
	const arenaID = "live-activity"
	addFrame := func(stateID int64, ago time.Duration) {
		t.Helper()
		tx, err := store.BeginTx(ctx)
		if err != nil {
			t.Fatalf("begin tx: %v", err)
		}
		if _, err := store.UpsertMatchStart(ctx, tx, arenaID, "Ladder", 1, timestamp(time.Hour)); err != nil {
			t.Fatalf("upsert match: %v", err)
		}
		if _, err := store.ReplaceMatchReplayFrame(ctx, tx, arenaID, 1, stateID, stateID-1, 3, "diff", "play",
			"main1", "", "", timestamp(ago), "test", nil, nil, nil, nil); err != nil {
			t.Fatalf("replace replay frame: %v", err)
		}
		if err := tx.Commit(); err != nil {
			t.Fatalf("commit: %v", err)
		}
	}
	requireLive := func(when string, want bool) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(http.MethodGet, "/api/live", nil))
		var response struct {
			Live *model.LiveMatch `json:"live"`
		}
		if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		if rec.Code != http.StatusOK || (response.Live != nil) != want {
			t.Fatalf("%s: status %d, live = %+v; want live %v", when, rec.Code, response.Live, want)
		}
	}

	addFrame(1, 30*time.Minute)
	requireLive("idle past the window", false)
	addFrame(2, 0)
	requireLive("resumed", true)
}

func TestLiveEndpointUsesSubmittedDeckAndLatestKnownZones(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}

	store := db.NewStore(database)
	if err := store.UpsertCardNames(ctx, map[int64]string{
		101: "Alpha",
		102: "Beta",
		103: "Sideboard Card",
		999: "Old Linked Card",
	}); err != nil {
		t.Fatalf("upsert card names: %v", err)
	}

	observedAt := time.Now().UTC().Format(time.RFC3339Nano)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := store.UpsertDeck(ctx, tx, "linked-deck", "Ladder", "Old deck", "standard", "test", observedAt,
		[]db.DeckCard{{Section: "main", CardID: 999, Quantity: 4}}); err != nil {
		t.Fatalf("upsert linked deck: %v", err)
	}
	if _, err := store.UpsertMatchStart(ctx, tx, "live-submitted-deck", "Ladder", 1, observedAt); err != nil {
		t.Fatalf("upsert match: %v", err)
	}
	if linked, err := store.LinkMatchToDeckByArenaDeckID(
		ctx, tx, "live-submitted-deck", "linked-deck", "event_deck",
	); err != nil || !linked {
		t.Fatalf("link match deck = %v, %v", linked, err)
	}
	if err := store.ReplaceMatchGameDeckSnapshot(
		ctx,
		tx,
		"live-submitted-deck",
		2,
		observedAt,
		"gre_submit_deck",
		[]int64{101, 101, 102, 102, 102},
		[]int64{103, 103},
	); err != nil {
		t.Fatalf("replace submitted deck snapshot: %v", err)
	}

	selfSeat, opponentSeat := int64(1), int64(2)
	objects := []model.MatchReplayFrameObjectRow{
		{InstanceID: 1, CardID: 101, OwnerSeatID: &selfSeat, ZoneType: "hand"},
		{InstanceID: 2, CardID: 102, OwnerSeatID: &selfSeat, ZoneType: "battlefield"},
		{InstanceID: 3, CardID: 102, OwnerSeatID: &selfSeat, ControllerSeatID: &opponentSeat, ZoneType: "battlefield"},
		{InstanceID: 4, CardID: 101, OwnerSeatID: &opponentSeat, ZoneType: "battlefield"},
		{InstanceID: 5, CardID: 101, OwnerSeatID: &selfSeat, ZoneType: "battlefield", IsToken: true},
	}
	if _, err := store.ReplaceMatchReplayFrame(
		ctx,
		tx,
		"live-submitted-deck",
		2,
		10,
		0,
		5,
		"full",
		"play",
		"main1",
		"",
		"",
		observedAt,
		"test",
		nil,
		nil,
		nil,
		objects,
	); err != nil {
		t.Fatalf("replace replay frame: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	req := localRequest(http.MethodGet, "/api/live", nil)
	rec := httptest.NewRecorder()
	NewServer(store, "", nil).Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, http.StatusOK, rec.Body.String())
	}

	var response struct {
		Live *model.LiveMatch `json:"live"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if response.Live == nil {
		t.Fatal("live response is nil")
	}
	if response.Live.Mana == nil || response.Live.Mana.LandsKnown || response.Live.Mana.PoolKnown || response.Live.Mana.Unresolved != 2 {
		t.Fatalf("expected incomplete mana state from controlled permanents: %+v", response.Live.Mana)
	}
	if response.Live.DeckSource != "submitted" || response.Live.GameNumber != 2 {
		t.Fatalf("live deck source/game = %q/%d, want submitted/2", response.Live.DeckSource, response.Live.GameNumber)
	}
	if response.Live.DeckTotal != 5 || response.Live.LibraryCount == nil || *response.Live.LibraryCount != 2 {
		t.Fatalf("live totals = %d, %v; want 5, 2", response.Live.DeckTotal, response.Live.LibraryCount)
	}
	if len(response.Live.Deck) != 3 {
		t.Fatalf("live deck = %#v, want two submitted mainboard cards and one sideboard card", response.Live.Deck)
	}
	remaining := make(map[int64]int64, len(response.Live.Deck))
	for _, card := range response.Live.Deck {
		if card.Section == "sideboard" {
			if card.CardID != 103 || card.Quantity != 2 || card.CardName != "Sideboard Card" || card.Remaining != nil {
				t.Fatalf("sideboard card = %#v, want two named copies without a remaining count", card)
			}
			continue
		}
		if card.Remaining == nil {
			t.Fatalf("remaining count missing for card %#v", card)
		}
		remaining[card.CardID] = *card.Remaining
	}
	if remaining[101] != 1 || remaining[102] != 1 {
		t.Fatalf("remaining counts = %#v, want 101:1 and 102:1", remaining)
	}
	if _, found := remaining[999]; found {
		t.Fatal("linked-deck card leaked into submitted game deck")
	}
}

// The overlay polls /api/live every couple of seconds, so it must not load the
// per-game data only the match detail page shows. Dropping the tables behind
// that data makes any such load fail, and the exact body pins what the overlay
// receives.
func TestLiveEndpointResponseWithoutMatchDetailTables(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	store := db.NewStore(database)
	if err := store.UpsertCardNames(ctx, map[int64]string{
		101: "Alpha", 102: "Beta", 103: "Sideboard Card", 201: "Enemy One", 202: "Enemy Two",
	}); err != nil {
		t.Fatalf("upsert card names: %v", err)
	}

	const arenaID = "live-overview"
	observedAt := time.Now().UTC().Format(time.RFC3339Nano)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := store.UpsertMatchStart(ctx, tx, arenaID, "Ladder", 1, observedAt); err != nil {
		t.Fatalf("upsert match: %v", err)
	}
	if err := store.ReplaceMatchGameDeckSnapshot(ctx, tx, arenaID, 1, observedAt, "gre_submit_deck",
		[]int64{101, 101, 102}, []int64{103}); err != nil {
		t.Fatalf("replace submitted deck snapshot: %v", err)
	}
	if err := store.UpsertMatchCardPlay(ctx, tx, arenaID, 1, 101, 1, 1, 3,
		"main1", "battlefield", observedAt, "test"); err != nil {
		t.Fatalf("upsert card play: %v", err)
	}
	selfSeat, opponentSeat := int64(1), int64(2)
	if _, err := store.ReplaceMatchReplayFrame(ctx, tx, arenaID, 1, 10, 0, 3, "full", "play", "main1",
		"", "", observedAt, "test", nil, nil, nil, []model.MatchReplayFrameObjectRow{
			{InstanceID: 1, CardID: 101, OwnerSeatID: &selfSeat, ZoneType: "graveyard"},
			{InstanceID: 2, CardID: 201, OwnerSeatID: &opponentSeat, ZoneType: "graveyard"},
			{InstanceID: 3, CardID: 201, OwnerSeatID: &opponentSeat, ZoneType: "graveyard"},
			{InstanceID: 4, CardID: 202, OwnerSeatID: &opponentSeat, ZoneType: "exile"},
		}); err != nil {
		t.Fatalf("replace replay frame: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}
	if _, err := database.ExecContext(ctx, `
		DROP TABLE match_analytics_coverage;
		DROP TABLE game_opening_hand_cards;
		DROP TABLE game_opening_hands;
	`); err != nil {
		t.Fatalf("drop match detail tables: %v", err)
	}

	rec := httptest.NewRecorder()
	NewServer(store, "", nil).Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/live", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d; body: %s", rec.Code, http.StatusOK, rec.Body.String())
	}
	want := strings.ReplaceAll(`{"live":{
		"mana":{"landsKnown":true,"lands":0,"available":0,"byColor":{},"floating":0,"poolKnown":false,"unresolved":0},
		"match":{"id":1,"arenaMatchId":"live-overview","eventName":"Ladder","format":"","bestOf":"bo1","playDraw":"play",
			"opponent":"","startedAt":"OBSERVED_AT","endedAt":"","result":"unknown","winReason":"","turnCount":2,
			"secondsCount":null,"deckId":null,"deckName":null,"deckColors":null,"deckColorsKnown":false,
			"opponentDeckColors":null,"opponentDeckColorsKnown":false,"saved":false,"tags":[]},
		"opponentObservedCards":[
			{"cardId":201,"quantity":2,"cardName":"Enemy One"},
			{"cardId":202,"quantity":1,"cardName":"Enemy Two"}],
		"deck":[
			{"section":"main","cardId":101,"quantity":2,"remaining":1,"cardName":"Alpha"},
			{"section":"main","cardId":102,"quantity":1,"remaining":1,"cardName":"Beta"},
			{"section":"sideboard","cardId":103,"quantity":1,"cardName":"Sideboard Card"}],
		"deckTotal":3,"libraryCount":2,"deckSource":"submitted","gameNumber":1,"turnNumber":2}}`, "OBSERVED_AT", observedAt)
	var got, wanted any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if err := json.Unmarshal([]byte(want), &wanted); err != nil {
		t.Fatalf("decode wanted response: %v", err)
	}
	if !reflect.DeepEqual(got, wanted) {
		t.Fatalf("live response = %s\nwant %s", rec.Body.String(), want)
	}
}

func TestLiveDraftEndpointNamesTheShownPack(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	store := db.NewStore(database)
	server := NewServer(store, "", nil).Handler()

	get := func() *model.LiveDraft {
		t.Helper()
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, localRequest(http.MethodGet, "/api/live/draft", nil))
		if rec.Code != http.StatusOK {
			t.Fatalf("status = %d; body: %s", rec.Code, rec.Body.String())
		}
		var response struct {
			Draft *model.LiveDraft `json:"draft"`
		}
		if err := json.NewDecoder(rec.Body).Decode(&response); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		return response.Draft
	}

	if draft := get(); draft != nil {
		t.Fatalf("draft before any picks = %+v, want nil", draft)
	}

	if err := store.UpsertCardNames(ctx, map[int64]string{101: "Alpha", 102: "Beta"}); err != nil {
		t.Fatalf("upsert card names: %v", err)
	}
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	sessionID, err := store.EnsureDraftSession(ctx, tx, "QuickDraft_TST_20260901", nil, true, "")
	if err != nil {
		t.Fatalf("ensure draft session: %v", err)
	}
	if err := store.InsertDraftPick(ctx, tx, sessionID, 0, 2, nil, []int64{101, 102}, ""); err != nil {
		t.Fatalf("insert draft pick: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	draft := get()
	if draft == nil || draft.EventName != "QuickDraft_TST_20260901" || draft.PackNumber != 1 || draft.PickNumber != 3 {
		t.Fatalf("draft = %+v", draft)
	}
	if len(draft.Pack) != 2 || draft.Pack[0].CardName != "Alpha" || draft.Pack[1].CardName != "Beta" {
		t.Fatalf("pack = %+v, want named cards", draft.Pack)
	}
}
