package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"

	"github.com/solean/ponder/internal/db"
)

type deckNotePayload struct {
	Kind    *string `json:"kind"`
	Title   *string `json:"title"`
	Content *string `json:"content"`
}

// handleDeckNotes serves /api/decks/{id}/notes and the routes below it:
//
//	GET  /notes                list the deck's notes
//	POST /notes                create a note: {"kind", "title", "content"}
//	POST /notes/{noteId}        replace a note: {"kind", "title", "content"}
//	POST /notes/{noteId}/delete delete a note
//
// Writes use POST because the API allows no other write method.
func (s *Server) handleDeckNotes(w http.ResponseWriter, r *http.Request, deckID int64, rest []string) {
	if len(rest) == 0 {
		switch r.Method {
		case http.MethodGet:
			s.handleDeckNotesList(w, r, deckID)
		case http.MethodPost:
			s.handleDeckNoteCreate(w, r, deckID)
		default:
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		}
		return
	}
	if len(rest) > 2 || (len(rest) == 2 && rest[1] != "delete") {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	noteID, err := strconv.ParseInt(rest[0], 10, 64)
	if err != nil || noteID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid note id")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	if len(rest) == 2 {
		s.handleDeckNoteDelete(w, r, deckID, noteID)
		return
	}
	s.handleDeckNoteUpdate(w, r, deckID, noteID)
}

func (s *Server) handleDeckNotesList(w http.ResponseWriter, r *http.Request, deckID int64) {
	notes, err := s.store.ListDeckNotes(r.Context(), deckID)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "deck not found")
		return
	}
	if err != nil {
		writeInternalError(w, "load the deck's notes", err)
		return
	}
	writeJSON(w, http.StatusOK, notes)
}

// decodeDeckNoteInput reads and normalises a note body. It writes the error
// response and returns false when the body is unusable.
func decodeDeckNoteInput(w http.ResponseWriter, r *http.Request) (db.DeckNoteInput, bool) {
	var payload deckNotePayload
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return db.DeckNoteInput{}, false
	}
	if payload.Kind == nil {
		writeError(w, http.StatusBadRequest, `missing "kind"`)
		return db.DeckNoteInput{}, false
	}
	in := db.DeckNoteInput{Kind: *payload.Kind}
	if payload.Title != nil {
		in.Title = *payload.Title
	}
	if payload.Content != nil {
		in.Content = *payload.Content
	}
	normalized, err := db.NormalizeDeckNoteInput(in)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return db.DeckNoteInput{}, false
	}
	return normalized, true
}

func (s *Server) handleDeckNoteCreate(w http.ResponseWriter, r *http.Request, deckID int64) {
	in, ok := decodeDeckNoteInput(w, r)
	if !ok {
		return
	}
	note, err := s.store.CreateDeckNote(r.Context(), deckID, in)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "deck not found")
		return
	}
	if errors.Is(err, db.ErrTooManyDeckNotes) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	if err != nil {
		writeInternalError(w, "create the note", err)
		return
	}
	writeJSON(w, http.StatusCreated, note)
}

func (s *Server) handleDeckNoteUpdate(w http.ResponseWriter, r *http.Request, deckID, noteID int64) {
	in, ok := decodeDeckNoteInput(w, r)
	if !ok {
		return
	}
	note, err := s.store.UpdateDeckNote(r.Context(), deckID, noteID, in)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	if err != nil {
		writeInternalError(w, "save the note", err)
		return
	}
	writeJSON(w, http.StatusOK, note)
}

func (s *Server) handleDeckNoteDelete(w http.ResponseWriter, r *http.Request, deckID, noteID int64) {
	err := s.store.DeleteDeckNote(r.Context(), deckID, noteID)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	if err != nil {
		writeInternalError(w, "delete the note", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}
