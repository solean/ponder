package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func seedDeckNotesStore(t *testing.T) (*db.Store, int64) {
	t.Helper()
	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	store := db.NewStore(database)
	deckID := upsertNotesTestDeck(t, store, 4)
	return store, deckID
}

func upsertNotesTestDeck(t *testing.T, store *db.Store, quantity int64) int64 {
	t.Helper()
	ctx := context.Background()
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	deckID, err := store.UpsertDeck(ctx, tx, "notes-deck", "Ladder", "Notes Deck", "Standard", "test",
		"2026-12-01T00:00:00Z", []db.DeckCard{{Section: "main", CardID: 100, Quantity: quantity}})
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	return deckID
}

func TestDeckNotesEndpoints(t *testing.T) {
	t.Parallel()

	store, deckID := seedDeckNotesStore(t)
	handler := NewServer(store, "", nil).Handler()
	base := fmt.Sprintf("/api/decks/%d/notes", deckID)

	do := func(method, path, body string) *httptest.ResponseRecorder {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(method, path, strings.NewReader(body)))
		return rec
	}
	decodeNote := func(rec *httptest.ResponseRecorder) model.DeckNote {
		t.Helper()
		var note model.DeckNote
		if err := json.Unmarshal(rec.Body.Bytes(), &note); err != nil {
			t.Fatalf("decode note: %v (%s)", err, rec.Body.String())
		}
		return note
	}
	list := func() []model.DeckNote {
		t.Helper()
		rec := do(http.MethodGet, base, "")
		if rec.Code != http.StatusOK {
			t.Fatalf("list: status=%d body=%s", rec.Code, rec.Body.String())
		}
		var notes []model.DeckNote
		if err := json.Unmarshal(rec.Body.Bytes(), &notes); err != nil {
			t.Fatal(err)
		}
		return notes
	}

	if notes := list(); len(notes) != 0 {
		t.Fatalf("fresh deck has notes: %+v", notes)
	}

	general := do(http.MethodPost, base, `{"kind":"general","title":"  Ideas  ","content":"Try more removal\n\n"}`)
	if general.Code != http.StatusCreated {
		t.Fatalf("create general: status=%d body=%s", general.Code, general.Body.String())
	}
	generalNote := decodeNote(general)
	if generalNote.Title != "Ideas" || generalNote.Content != "Try more removal" || generalNote.DeckVersion != 1 {
		t.Fatalf("created note = %+v", generalNote)
	}

	primer := do(http.MethodPost, base, `{"kind":"primer","content":"## Game plan"}`)
	if primer.Code != http.StatusCreated {
		t.Fatalf("create primer: status=%d body=%s", primer.Code, primer.Body.String())
	}
	primerNote := decodeNote(primer)
	if primerNote.Title != "Primer" {
		t.Fatalf("blank title = %q, want the kind's default", primerNote.Title)
	}

	// Primers list before general notes, whatever order they were made in.
	if notes := list(); len(notes) != 2 || notes[0].ID != primerNote.ID || notes[1].ID != generalNote.ID {
		t.Fatalf("list order = %+v", notes)
	}

	// The deck changes: an unchanged save keeps the old version stamp, an edit takes the new one.
	upsertNotesTestDeck(t, store, 3)
	notePath := fmt.Sprintf("%s/%d", base, generalNote.ID)
	same := do(http.MethodPost, notePath, `{"kind":"general","title":"Ideas","content":"Try more removal"}`)
	if same.Code != http.StatusOK {
		t.Fatalf("unchanged save: status=%d body=%s", same.Code, same.Body.String())
	}
	if got := decodeNote(same); got.DeckVersion != 1 || got.UpdatedAt != generalNote.UpdatedAt {
		t.Fatalf("unchanged save moved the note forward: %+v", got)
	}
	edited := do(http.MethodPost, notePath, `{"kind":"sideboard","title":"Vs aggro","content":"+2 Card"}`)
	if edited.Code != http.StatusOK {
		t.Fatalf("edit: status=%d body=%s", edited.Code, edited.Body.String())
	}
	if got := decodeNote(edited); got.DeckVersion != 2 || got.Kind != "sideboard" || got.Title != "Vs aggro" {
		t.Fatalf("edited note = %+v", got)
	}

	for _, tc := range []struct {
		name, method, path, body string
		want                     int
	}{
		{"bad kind", http.MethodPost, base, `{"kind":"matchup"}`, http.StatusBadRequest},
		{"missing kind", http.MethodPost, base, `{"title":"x"}`, http.StatusBadRequest},
		{"long title", http.MethodPost, base, `{"kind":"general","title":"` + strings.Repeat("x", 81) + `"}`, http.StatusBadRequest},
		{"unknown deck", http.MethodPost, "/api/decks/9999/notes", `{"kind":"general"}`, http.StatusNotFound},
		{"unknown deck list", http.MethodGet, "/api/decks/9999/notes", "", http.StatusNotFound},
		{"note of another deck", http.MethodPost, fmt.Sprintf("/api/decks/9999/notes/%d", generalNote.ID), `{"kind":"general"}`, http.StatusNotFound},
		{"bad note id", http.MethodPost, base + "/abc", `{"kind":"general"}`, http.StatusBadRequest},
		{"unknown sub-route", http.MethodPost, notePath + "/archive", "", http.StatusNotFound},
		{"get one note", http.MethodGet, notePath, "", http.StatusMethodNotAllowed},
	} {
		if rec := do(tc.method, tc.path, tc.body); rec.Code != tc.want {
			t.Errorf("%s: status=%d want %d body=%s", tc.name, rec.Code, tc.want, rec.Body.String())
		}
	}

	if rec := do(http.MethodPost, notePath+"/delete", ""); rec.Code != http.StatusOK {
		t.Fatalf("delete: status=%d body=%s", rec.Code, rec.Body.String())
	}
	if rec := do(http.MethodPost, notePath+"/delete", ""); rec.Code != http.StatusNotFound {
		t.Fatalf("second delete: status=%d, want 404", rec.Code)
	}
	if notes := list(); len(notes) != 1 || notes[0].ID != primerNote.ID {
		t.Fatalf("after delete = %+v", notes)
	}
}
