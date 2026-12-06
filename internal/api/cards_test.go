package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func seedCardEndpointDecks(t *testing.T, store *db.Store) {
	t.Helper()
	ctx := context.Background()
	if err := store.UpsertCardNames(ctx, map[int64]string{
		100: "Llanowar Elves",
		101: "Llanowar Elves",
		200: "Forest",
	}); err != nil {
		t.Fatal(err)
	}
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := store.UpsertDeck(ctx, tx, "elves", "Ladder", "Elves", "Standard", "test", "2026-11-01T00:00:00Z", []db.DeckCard{
		{Section: "main", CardID: 100, Quantity: 4},
		{Section: "main", CardID: 200, Quantity: 20},
		{Section: "main", CardID: 777, Quantity: 2},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := store.UpsertDeck(ctx, tx, "draft", "PremierDraft_FDN_20261101", "Draft Deck", "Draft", "test", "2026-11-02T00:00:00Z", []db.DeckCard{
		{Section: "main", CardID: 101, Quantity: 1},
	}); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func getCardJSON(t *testing.T, server *Server, path string, out any) int {
	t.Helper()
	rec := httptest.NewRecorder()
	server.Handler().ServeHTTP(rec, localRequest(http.MethodGet, path, nil))
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), out); err != nil {
			t.Fatalf("decode %s: %v", path, err)
		}
	}
	return rec.Code
}

func TestCardIndexEndpointResolvesUnnamedDeckCards(t *testing.T) {
	server, store, requests := newCardNameTestServer(t, func() (int, string) {
		return http.StatusOK, `{"data":[{"arena_id":777,"name":"Late Arrival"}],"has_more":false}`
	})
	seedCardEndpointDecks(t, store)

	var entries []model.CardIndexEntry
	if code := getCardJSON(t, server, "/api/cards", &entries); code != http.StatusOK {
		t.Fatalf("status = %d", code)
	}
	names := map[string]model.CardIndexEntry{}
	for _, entry := range entries {
		names[entry.CardName] = entry
	}
	if _, ok := names["Late Arrival"]; !ok || *requests == 0 {
		t.Fatalf("entries = %+v, want card 777 named through Scryfall", entries)
	}
	if elves := names["Llanowar Elves"]; elves.ConstructedDecks != 1 || elves.DraftDecks != 1 || len(elves.CardIDs) != 2 {
		t.Fatalf("elves = %+v, want both printings across 1 constructed and 1 draft deck", elves)
	}
}

func TestCardDetailEndpointIncludesEveryPrinting(t *testing.T) {
	server, store, _ := newCardNameTestServer(t, func() (int, string) {
		return http.StatusNotFound, `{"object":"error","code":"not_found"}`
	})
	seedCardEndpointDecks(t, store)

	var detail model.CardDetail
	if code := getCardJSON(t, server, "/api/cards/101", &detail); code != http.StatusOK {
		t.Fatalf("status = %d", code)
	}
	if detail.CardID != 101 || detail.CardName != "Llanowar Elves" || len(detail.CardIDs) != 2 || detail.CardIDs[0] != 101 {
		t.Fatalf("detail = %+v, want the requested printing first, then its reprint", detail)
	}
	if len(detail.DeckCardIDs) != 2 || detail.DeckCardIDs[0] != 100 || detail.DeckCardIDs[1] != 101 {
		t.Fatalf("deck card ids = %v, want both printings the decks ran", detail.DeckCardIDs)
	}
	if len(detail.Decks) != 2 {
		t.Fatalf("decks = %+v, want both decks", detail.Decks)
	}
	for _, deck := range detail.Decks {
		if deck.Colors == nil {
			t.Fatalf("deck %d colors = nil, want a JSON array", deck.DeckID)
		}
	}

	for path, want := range map[string]int{
		"/api/cards/abc":   http.StatusBadRequest,
		"/api/cards/0":     http.StatusBadRequest,
		"/api/cards/1/x":   http.StatusNotFound,
		"/api/cards/":      http.StatusNotFound,
		"/api/cards/extra": http.StatusBadRequest,
	} {
		var ignored any
		if code := getCardJSON(t, server, path, &ignored); code != want {
			t.Errorf("GET %s = %d, want %d", path, code, want)
		}
	}
}
