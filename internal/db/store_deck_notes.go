package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/solean/ponder/internal/model"
)

const (
	// MaxDeckNoteTitleLength caps a note's title, in characters.
	MaxDeckNoteTitleLength = 80
	// MaxDeckNoteContentLength caps a note's body, in characters.
	MaxDeckNoteContentLength = 100_000
	// MaxDeckNotes caps how many notes one deck can carry.
	MaxDeckNotes = 50
)

// Deck note kinds, in the order notes are listed.
const (
	DeckNoteKindPrimer    = "primer"
	DeckNoteKindSideboard = "sideboard"
	DeckNoteKindGeneral   = "general"
)

var deckNoteDefaultTitles = map[string]string{
	DeckNoteKindPrimer:    "Primer",
	DeckNoteKindSideboard: "Sideboard guide",
	DeckNoteKindGeneral:   "Notes",
}

// ErrTooManyDeckNotes means the deck already has MaxDeckNotes notes.
var ErrTooManyDeckNotes = fmt.Errorf("a deck can have at most %d notes", MaxDeckNotes)

// DeckNoteInput is what the user writes into a note.
type DeckNoteInput struct {
	Kind    string
	Title   string
	Content string
}

// NormalizeDeckNoteInput checks a note's kind, trims and single-spaces its
// title (an empty title takes the kind's default) and checks its length
// limits. Content is kept as written apart from trailing whitespace.
func NormalizeDeckNoteInput(in DeckNoteInput) (DeckNoteInput, error) {
	kind := strings.ToLower(strings.TrimSpace(in.Kind))
	defaultTitle, ok := deckNoteDefaultTitles[kind]
	if !ok {
		return DeckNoteInput{}, fmt.Errorf("invalid kind %q (use primer, sideboard, or general)", in.Kind)
	}
	title := strings.Join(strings.Fields(in.Title), " ")
	if title == "" {
		title = defaultTitle
	}
	if utf8.RuneCountInString(title) > MaxDeckNoteTitleLength {
		return DeckNoteInput{}, fmt.Errorf("title is longer than %d characters", MaxDeckNoteTitleLength)
	}
	content := strings.TrimRight(in.Content, " \t\r\n")
	if utf8.RuneCountInString(content) > MaxDeckNoteContentLength {
		return DeckNoteInput{}, fmt.Errorf("note is longer than %d characters", MaxDeckNoteContentLength)
	}
	return DeckNoteInput{Kind: kind, Title: title, Content: content}, nil
}

const deckNoteColumns = `id, deck_id, kind, title, content, deck_version, created_at, updated_at`

// latestDeckVersionSQL is the deck's newest version number, 0 without one.
const latestDeckVersionSQL = `COALESCE((SELECT MAX(version_number) FROM deck_versions WHERE deck_id = ?), 0)`

func scanDeckNote(row interface{ Scan(...any) error }) (model.DeckNote, error) {
	var note model.DeckNote
	err := row.Scan(&note.ID, &note.DeckID, &note.Kind, &note.Title, &note.Content,
		&note.DeckVersion, &note.CreatedAt, &note.UpdatedAt)
	return note, err
}

func (s *Store) deckExists(ctx context.Context, q queryRower, deckID int64) (bool, error) {
	var exists bool
	if err := q.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM decks WHERE id = ? AND `+accountScope(ctx, "persona_id")+`)
	`, deckID).Scan(&exists); err != nil {
		return false, fmt.Errorf("check deck: %w", err)
	}
	return exists, nil
}

// ListDeckNotes returns a deck's notes: primers, then sideboard guides, then
// general notes, oldest first within a kind. It returns sql.ErrNoRows when
// the deck does not exist.
func (s *Store) ListDeckNotes(ctx context.Context, deckID int64) ([]model.DeckNote, error) {
	exists, err := s.deckExists(ctx, s.db, deckID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, sql.ErrNoRows
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT `+deckNoteColumns+` FROM deck_notes
		WHERE deck_id = ?
		ORDER BY CASE kind WHEN 'primer' THEN 0 WHEN 'sideboard' THEN 1 ELSE 2 END, created_at, id
	`, deckID)
	if err != nil {
		return nil, fmt.Errorf("list deck notes: %w", err)
	}
	defer rows.Close()

	out := []model.DeckNote{}
	for rows.Next() {
		note, err := scanDeckNote(rows)
		if err != nil {
			return nil, fmt.Errorf("scan deck note: %w", err)
		}
		out = append(out, note)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate deck notes: %w", err)
	}
	return out, nil
}

// CreateDeckNote adds a note to a deck. The input must already be normalised
// (see NormalizeDeckNoteInput). It returns sql.ErrNoRows when the deck does
// not exist and ErrTooManyDeckNotes when the deck is full.
func (s *Store) CreateDeckNote(ctx context.Context, deckID int64, in DeckNoteInput) (*model.DeckNote, error) {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin create deck note: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	exists, err := s.deckExists(ctx, tx, deckID)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, sql.ErrNoRows
	}
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM deck_notes WHERE deck_id = ?`, deckID).Scan(&count); err != nil {
		return nil, fmt.Errorf("count deck notes: %w", err)
	}
	if count >= MaxDeckNotes {
		return nil, ErrTooManyDeckNotes
	}

	now := nowUTC()
	note, err := scanDeckNote(tx.QueryRowContext(ctx, `
		INSERT INTO deck_notes (deck_id, kind, title, content, deck_version, created_at, updated_at)
		VALUES (?, ?, ?, ?, `+latestDeckVersionSQL+`, ?, ?)
		RETURNING `+deckNoteColumns,
		deckID, in.Kind, in.Title, in.Content, deckID, now, now))
	if err != nil {
		return nil, fmt.Errorf("create deck note: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit deck note: %w", err)
	}
	return &note, nil
}

// UpdateDeckNote replaces a note's kind, title and content. The input must
// already be normalised. Saving a note unchanged keeps its updated_at and deck
// version, so reopening and closing a note does not mark it current. It
// returns sql.ErrNoRows when the deck has no such note.
func (s *Store) UpdateDeckNote(ctx context.Context, deckID, noteID int64, in DeckNoteInput) (*model.DeckNote, error) {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	note, err := scanDeckNote(s.db.QueryRowContext(ctx, `
		UPDATE deck_notes SET
			deck_version = CASE WHEN kind = ? AND title = ? AND content = ? THEN deck_version ELSE `+latestDeckVersionSQL+` END,
			updated_at = CASE WHEN kind = ? AND title = ? AND content = ? THEN updated_at ELSE ? END,
			kind = ?,
			title = ?,
			content = ?
		WHERE id = ? AND deck_id = ? AND `+accountScopeVia(ctx, "deck_id", "decks")+`
		RETURNING `+deckNoteColumns,
		in.Kind, in.Title, in.Content, deckID,
		in.Kind, in.Title, in.Content, nowUTC(),
		in.Kind, in.Title, in.Content,
		noteID, deckID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, sql.ErrNoRows
	}
	if err != nil {
		return nil, fmt.Errorf("update deck note: %w", err)
	}
	return &note, nil
}

// DeleteDeckNote removes a note. It returns sql.ErrNoRows when the deck has
// no such note.
func (s *Store) DeleteDeckNote(ctx context.Context, deckID, noteID int64) error {
	release, err := s.AcquireWriter(ctx)
	if err != nil {
		return err
	}
	defer release()

	result, err := s.db.ExecContext(ctx, `
		DELETE FROM deck_notes WHERE id = ? AND deck_id = ? AND `+accountScopeVia(ctx, "deck_id", "decks")+`
	`, noteID, deckID)
	if err != nil {
		return fmt.Errorf("delete deck note: %w", err)
	}
	if affected, err := result.RowsAffected(); err == nil && affected == 0 {
		return sql.ErrNoRows
	}
	return nil
}
