package db

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/solean/ponder/internal/model"
)

func (s *Store) EnsureDraftSession(ctx context.Context, tx *sql.Tx, eventName string, draftID *string, isBot bool, ts string) (int64, error) {
	isBotInt := 0
	if isBot {
		isBotInt = 1
	}
	ts = normalizeTS(ts)

	var sessionID int64
	if draftID != nil && *draftID != "" {
		err := tx.QueryRowContext(ctx, `SELECT id FROM draft_sessions WHERE draft_id = ? AND is_bot_draft = ?`, *draftID, isBotInt).Scan(&sessionID)
		if err == nil {
			_, _ = tx.ExecContext(ctx, `
				UPDATE draft_sessions
				SET event_name = COALESCE(?, event_name), started_at = COALESCE(started_at, ?), updated_at = ?
				WHERE id = ?
			`, nullIfEmpty(eventName), nullIfEmpty(ts), nowUTC(), sessionID)
			if err := s.ensureDraftSessionEventRun(ctx, tx, sessionID); err != nil {
				return 0, err
			}
			return sessionID, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, fmt.Errorf("select draft session by draft_id: %w", err)
		}
	}

	if draftID == nil || *draftID == "" {
		// For bot drafts (or unknown IDs), reuse active session for same event if incomplete.
		err := tx.QueryRowContext(ctx, `
			SELECT id
			FROM draft_sessions
			WHERE event_name = ? AND is_bot_draft = ? AND completed_at IS NULL
			ORDER BY id DESC
			LIMIT 1
		`, eventName, isBotInt).Scan(&sessionID)
		if err == nil {
			_, _ = tx.ExecContext(ctx, `
				UPDATE draft_sessions
				SET started_at = COALESCE(started_at, ?), updated_at = ?
				WHERE id = ?
			`, nullIfEmpty(ts), nowUTC(), sessionID)
			if err := s.ensureDraftSessionEventRun(ctx, tx, sessionID); err != nil {
				return 0, err
			}
			return sessionID, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return 0, fmt.Errorf("select active draft session: %w", err)
		}
	}

	_, err := tx.ExecContext(ctx, `
		INSERT INTO draft_sessions (event_name, draft_id, is_bot_draft, started_at, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
	`, nullIfEmpty(eventName), nullDraftID(draftID), isBotInt, nullIfEmpty(ts), nowUTC(), nowUTC())
	if err != nil {
		return 0, fmt.Errorf("insert draft_session: %w", err)
	}

	if err := tx.QueryRowContext(ctx, `SELECT last_insert_rowid()`).Scan(&sessionID); err != nil {
		return 0, fmt.Errorf("last_insert_rowid draft_session: %w", err)
	}

	if err := s.ensureDraftSessionEventRun(ctx, tx, sessionID); err != nil {
		return 0, err
	}
	return sessionID, nil
}

func (s *Store) ensureDraftSessionEventRun(ctx context.Context, tx *sql.Tx, sessionID int64) error {
	var eventName, startedAt string
	if err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(event_name, ''), COALESCE(started_at, '')
		FROM draft_sessions
		WHERE id = ?
	`, sessionID).Scan(&eventName, &startedAt); err != nil {
		return fmt.Errorf("read draft session event run fields: %w", err)
	}
	_, attached, err := s.attachDraftSessionToEventRun(ctx, tx, sessionID, eventName, startedAt)
	if err != nil {
		return err
	}
	if attached {
		return s.repairUnlinkedEconomyTransactionsTx(ctx, tx)
	}
	return nil
}

func nullDraftID(v *string) any {
	if v == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*v)
	if trimmed == "" {
		return nil
	}
	return trimmed
}

func (s *Store) InsertDraftPick(ctx context.Context, tx *sql.Tx, sessionID int64, packNo, pickNo int64, pickedIDs []int64, packIDs []int64, ts string) error {
	pickedJSON := []byte("[]")
	if len(pickedIDs) > 0 {
		pickedJSON, _ = json.Marshal(pickedIDs)
	}
	packJSON := []byte("[]")
	if len(packIDs) > 0 {
		packJSON, _ = json.Marshal(packIDs)
	}

	_, err := tx.ExecContext(ctx, `
		INSERT INTO draft_picks (
			draft_session_id, pack_number, pick_number, picked_card_ids, pack_card_ids, pick_ts, created_at
		) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(draft_session_id, pack_number, pick_number) DO UPDATE SET
			picked_card_ids = CASE
				WHEN COALESCE(excluded.picked_card_ids, '') NOT IN ('', '[]', 'null') THEN excluded.picked_card_ids
				ELSE draft_picks.picked_card_ids
			END,
			pack_card_ids = CASE
				WHEN COALESCE(excluded.pack_card_ids, '') NOT IN ('', '[]') THEN excluded.pack_card_ids
				ELSE draft_picks.pack_card_ids
			END,
			pick_ts = COALESCE(excluded.pick_ts, draft_picks.pick_ts)
	`, sessionID, packNo, pickNo, string(pickedJSON), string(packJSON), nullIfEmpty(normalizeTS(ts)), nowUTC())
	if err != nil {
		return fmt.Errorf("insert draft_pick: %w", err)
	}

	_, _ = tx.ExecContext(ctx, `UPDATE draft_sessions SET updated_at = ? WHERE id = ?`, nowUTC(), sessionID)
	return nil
}

func (s *Store) CompleteDraftSession(ctx context.Context, tx *sql.Tx, eventName string, draftID *string, isBot bool, ts string) error {
	isBotInt := 0
	if isBot {
		isBotInt = 1
	}
	ts = normalizeTS(ts)

	if draftID != nil && strings.TrimSpace(*draftID) != "" {
		_, err := tx.ExecContext(ctx, `
			UPDATE draft_sessions
			SET completed_at = COALESCE(completed_at, ?), updated_at = ?
			WHERE draft_id = ? AND is_bot_draft = ?
		`, nullIfEmpty(ts), nowUTC(), strings.TrimSpace(*draftID), isBotInt)
		if err != nil {
			return fmt.Errorf("complete draft session by draft_id: %w", err)
		}
		return nil
	}

	if eventName != "" {
		var sessionID int64
		err := tx.QueryRowContext(ctx, `
			UPDATE draft_sessions
			SET event_name = COALESCE(?, event_name), completed_at = COALESCE(completed_at, ?), updated_at = ?
			WHERE id = (
				SELECT id FROM draft_sessions
				WHERE is_bot_draft = ?
				  AND completed_at IS NULL
				  AND (
					event_name = ?
					OR COALESCE(event_name, '') = ''
				  )
				ORDER BY CASE
					WHEN event_name = ? THEN 0
					WHEN COALESCE(event_name, '') = '' THEN 1
					ELSE 2
				END,
				COALESCE(started_at, updated_at, created_at) DESC,
				id DESC
				LIMIT 1
			)
			RETURNING id
		`, nullIfEmpty(eventName), nullIfEmpty(ts), nowUTC(), isBotInt, eventName, eventName).Scan(&sessionID)
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("complete draft session by event_name: %w", err)
		}
		// Completion may be the first event that names a human draft session.
		return s.ensureDraftSessionEventRun(ctx, tx, sessionID)
	}

	return nil
}

func (s *Store) RepairDraftDataFromRawEvents(ctx context.Context) error {
	now := nowUTC()

	// Picks first: the session pass reads their timestamps.
	_, err := s.db.ExecContext(ctx, `
		WITH valid_events AS MATERIALIZED (
			SELECT * FROM events_raw WHERE json_valid(payload_json)
		)
		UPDATE draft_picks
		SET
			pick_ts = COALESCE(
				NULLIF(draft_picks.pick_ts, ''),
				(
					SELECT COALESCE(NULLIF(json_extract(er.payload_json, '$.EventTime'), ''), er.created_at)
					FROM valid_events er
					JOIN draft_sessions ds ON ds.draft_id = json_extract(er.payload_json, '$.DraftId')
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'LogBusinessEvents'
					  AND json_extract(er.payload_json, '$.EventType') = 24
					  AND ds.id = draft_picks.draft_session_id
					  AND CAST(json_extract(er.payload_json, '$.PackNumber') AS INTEGER) = draft_picks.pack_number
					  AND CAST(json_extract(er.payload_json, '$.PickNumber') AS INTEGER) = draft_picks.pick_number
					ORDER BY er.id DESC
					LIMIT 1
				),
				(
					SELECT er.created_at
					FROM valid_events er
					JOIN draft_sessions ds ON ds.draft_id = json_extract(er.payload_json, '$.DraftId')
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'EventPlayerDraftMakePick'
					  AND ds.id = draft_picks.draft_session_id
					  AND CAST(json_extract(er.payload_json, '$.Pack') AS INTEGER) = draft_picks.pack_number
					  AND CAST(json_extract(er.payload_json, '$.Pick') AS INTEGER) = draft_picks.pick_number
					ORDER BY er.id DESC
					LIMIT 1
				)
			),
			pack_card_ids = CASE
				WHEN COALESCE(draft_picks.pack_card_ids, '') IN ('', '[]') THEN COALESCE(
					(
						SELECT json_extract(er.payload_json, '$.CardsInPack')
						FROM valid_events er
						JOIN draft_sessions ds ON ds.draft_id = json_extract(er.payload_json, '$.DraftId')
						WHERE er.kind = 'outgoing'
						  AND er.method_name = 'LogBusinessEvents'
						  AND json_extract(er.payload_json, '$.EventType') = 24
						  AND ds.id = draft_picks.draft_session_id
						  AND CAST(json_extract(er.payload_json, '$.PackNumber') AS INTEGER) = draft_picks.pack_number
						  AND CAST(json_extract(er.payload_json, '$.PickNumber') AS INTEGER) = draft_picks.pick_number
						ORDER BY er.id DESC
						LIMIT 1
					),
					draft_picks.pack_card_ids
				)
				ELSE draft_picks.pack_card_ids
			END
		WHERE (
			COALESCE(draft_picks.pick_ts, '') = ''
			OR COALESCE(draft_picks.pack_card_ids, '') IN ('', '[]')
		)
		  AND EXISTS (
			SELECT 1
			FROM valid_events er
			JOIN draft_sessions ds ON ds.draft_id = json_extract(er.payload_json, '$.DraftId')
			WHERE er.kind = 'outgoing'
			  AND (
				(
					er.method_name = 'LogBusinessEvents'
					AND json_extract(er.payload_json, '$.EventType') = 24
					AND ds.id = draft_picks.draft_session_id
					AND CAST(json_extract(er.payload_json, '$.PackNumber') AS INTEGER) = draft_picks.pack_number
					AND CAST(json_extract(er.payload_json, '$.PickNumber') AS INTEGER) = draft_picks.pick_number
				)
				OR (
					er.method_name = 'EventPlayerDraftMakePick'
					AND ds.id = draft_picks.draft_session_id
					AND CAST(json_extract(er.payload_json, '$.Pack') AS INTEGER) = draft_picks.pack_number
					AND CAST(json_extract(er.payload_json, '$.Pick') AS INTEGER) = draft_picks.pick_number
				)
			  )
		  )
	`)
	if err != nil {
		return fmt.Errorf("repair draft picks from raw events: %w", err)
	}

	_, err = s.db.ExecContext(ctx, `
		WITH valid_events AS MATERIALIZED (
			SELECT * FROM events_raw WHERE json_valid(payload_json)
		),
		pick_events AS MATERIALIZED (
			SELECT id, json_extract(payload_json, '$.DraftId') AS draft_id
			FROM valid_events
			WHERE kind = 'outgoing'
			  AND (
				method_name = 'EventPlayerDraftMakePick'
				OR (method_name = 'LogBusinessEvents' AND json_extract(payload_json, '$.EventType') = 24)
			  )
		),
		last_picks AS MATERIALIZED (
			SELECT draft_id, MAX(id) AS last_id FROM pick_events GROUP BY draft_id
		)
		UPDATE draft_sessions
		SET
			event_name = COALESCE(
				NULLIF(draft_sessions.event_name, ''),
				(
					SELECT COALESCE(
						NULLIF(json_extract(er.payload_json, '$.EventId'), ''),
						NULLIF(json_extract(er.payload_json, '$.EventName'), '')
					)
					FROM valid_events er
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'LogBusinessEvents'
					  AND json_extract(er.payload_json, '$.EventType') = 24
					  AND json_extract(er.payload_json, '$.DraftId') = draft_sessions.draft_id
					ORDER BY COALESCE(NULLIF(json_extract(er.payload_json, '$.EventTime'), ''), er.created_at) DESC, er.id DESC
					LIMIT 1
				),
				(
					SELECT NULLIF(json_extract(er.payload_json, '$.EventName'), '')
					FROM valid_events er
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'DraftCompleteDraft'
					  AND json_extract(er.payload_json, '$.IsBotDraft') = draft_sessions.is_bot_draft
					  AND er.created_at >= draft_sessions.updated_at
					ORDER BY er.created_at ASC, er.id ASC
					LIMIT 1
				),
				(
					SELECT NULLIF(json_extract(er.payload_json, '$.EventName'), '')
					FROM valid_events er
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'EventSetDeckV2'
					  AND LOWER(COALESCE(json_extract(er.payload_json, '$.EventName'), '')) LIKE '%draft%'
					  AND er.created_at >= draft_sessions.updated_at
					ORDER BY er.created_at ASC, er.id ASC
					LIMIT 1
				)
			),
			started_at = COALESCE(
				NULLIF(draft_sessions.started_at, ''),
				(
					SELECT MIN(COALESCE(NULLIF(json_extract(er.payload_json, '$.EventTime'), ''), er.created_at))
					FROM valid_events er
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'LogBusinessEvents'
					  AND json_extract(er.payload_json, '$.EventType') = 24
					  AND json_extract(er.payload_json, '$.DraftId') = draft_sessions.draft_id
				),
				(
					SELECT MIN(er.created_at)
					FROM valid_events er
					WHERE er.kind = 'outgoing'
					  AND er.method_name = 'EventPlayerDraftMakePick'
					  AND json_extract(er.payload_json, '$.DraftId') = draft_sessions.draft_id
				)
			),
			-- This pass runs after every ingest batch, mid-draft included, so
			-- a draft only counts as finished once a DraftCompleteDraft follows
			-- its last pick with no other draft's picks in between.
			completed_at = COALESCE(
				NULLIF(draft_sessions.completed_at, ''),
				(
					SELECT COALESCE(
						(
							SELECT MAX(dp.pick_ts)
							FROM draft_picks dp
							WHERE dp.draft_session_id = draft_sessions.id
							  AND COALESCE(dp.pick_ts, '') <> ''
						),
						cd.created_at
					)
					FROM last_picks lp
					JOIN valid_events cd ON cd.id > lp.last_id
					WHERE lp.draft_id = draft_sessions.draft_id
					  AND cd.kind = 'outgoing'
					  AND cd.method_name = 'DraftCompleteDraft'
					  AND json_extract(cd.payload_json, '$.IsBotDraft') = draft_sessions.is_bot_draft
					  AND NOT EXISTS (
						SELECT 1 FROM pick_events pe
						WHERE pe.id > lp.last_id AND pe.id < cd.id
					  )
					ORDER BY cd.id ASC
					LIMIT 1
				)
			),
			updated_at = ?
		WHERE draft_sessions.draft_id IS NOT NULL
		  AND (
			COALESCE(draft_sessions.event_name, '') = ''
			OR COALESCE(draft_sessions.started_at, '') = ''
			OR COALESCE(draft_sessions.completed_at, '') = ''
		  )
		  AND EXISTS (
			SELECT 1
			FROM valid_events er
			WHERE er.kind = 'outgoing'
			  AND (
				(
					er.method_name = 'LogBusinessEvents'
					AND json_extract(er.payload_json, '$.EventType') = 24
					AND json_extract(er.payload_json, '$.DraftId') = draft_sessions.draft_id
				)
				OR (
					er.method_name = 'EventPlayerDraftMakePick'
					AND json_extract(er.payload_json, '$.DraftId') = draft_sessions.draft_id
				)
				OR (
					er.method_name = 'DraftCompleteDraft'
					AND json_extract(er.payload_json, '$.IsBotDraft') = draft_sessions.is_bot_draft
					AND er.created_at >= draft_sessions.updated_at
				)
			  )
		  )
	`, now)
	if err != nil {
		return fmt.Errorf("repair draft sessions from raw events: %w", err)
	}

	return nil
}

// ListDraftSessions reads current draft rows; RepairDraftDataFromRawEvents
// runs after ingest and during startup maintenance, not on this read path.
func (s *Store) ListDraftSessions(ctx context.Context) ([]model.DraftSessionRow, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT
			ds.id,
			COALESCE(ds.event_name, ''),
			ds.draft_id,
			ds.is_bot_draft,
			COALESCE(ds.started_at, ''),
			COALESCE(ds.completed_at, ''),
			er.id,
			ec.wins,
			ec.losses,
			d.id,
			SUM(CASE
				WHEN dp.id IS NOT NULL AND COALESCE(dp.picked_card_ids, '') NOT IN ('', '[]', 'null') THEN 1
				ELSE 0
			END) AS picks
		FROM draft_sessions ds
		LEFT JOIN draft_picks dp ON dp.draft_session_id = ds.id
		LEFT JOIN event_runs er ON er.draft_session_id = ds.id AND `+accountScope(ctx, "er.persona_id")+`
		LEFT JOIN event_courses ec ON ec.course_id = er.pay_source_id AND `+accountScope(ctx, "ec.persona_id")+`
		LEFT JOIN decks d ON d.arena_deck_id = ec.deck_id AND COALESCE(ec.deck_id, '') <> '' AND `+accountScope(ctx, "d.persona_id")+`
		WHERE `+accountScope(ctx, "ds.persona_id")+`
		GROUP BY ds.id, ds.event_name, ds.draft_id, ds.is_bot_draft, ds.started_at, ds.completed_at, er.id
		ORDER BY CASE WHEN COALESCE(ds.started_at, '') = '' THEN 1 ELSE 0 END, ds.started_at DESC, ds.id DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("list draft sessions: %w", err)
	}
	defer rows.Close()

	var out []model.DraftSessionRow
	for rows.Next() {
		var row model.DraftSessionRow
		var isBotInt int64
		var eventRunID sql.NullInt64
		var courseWins, courseLosses, courseDeckID sql.NullInt64
		if err := rows.Scan(
			&row.ID, &row.EventName, &row.DraftID, &isBotInt, &row.StartedAt, &row.CompletedAt,
			&eventRunID, &courseWins, &courseLosses, &courseDeckID, &row.Picks,
		); err != nil {
			return nil, fmt.Errorf("scan draft session row: %w", err)
		}
		row.IsBotDraft = isBotInt == 1
		row.EventRunID = nullInt64Ptr(eventRunID)
		row.Wins = nullInt64Ptr(courseWins)
		row.Losses = nullInt64Ptr(courseLosses)
		row.DeckID = nullInt64Ptr(courseDeckID)
		out = append(out, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate draft sessions: %w", err)
	}

	if err := s.enrichDraftSessionsWithDeckResults(ctx, out); err != nil {
		return nil, err
	}
	if err := s.enrichDraftSessionsWithEconomy(ctx, out); err != nil {
		return nil, err
	}

	return out, nil
}

type draftDeckCandidate struct {
	DeckID        int64
	DeckTS        time.Time
	FirstPlayedAt time.Time
	LastPlayedAt  time.Time
	Wins          int64
	Losses        int64
}

// enrichDraftSessionsWithDeckResults links sessions the Arena course record
// didn't cover to their deck, and backfills results for sessions that have no
// course record at all.
func (s *Store) enrichDraftSessionsWithDeckResults(ctx context.Context, sessions []model.DraftSessionRow) error {
	claimed := make(map[int64]bool)
	for _, session := range sessions {
		if session.DeckID != nil {
			claimed[*session.DeckID] = true
		}
	}
	candidatesByEvent := make(map[string][]draftDeckCandidate)
	hasCourseRecord := make([]bool, len(sessions))
	for idx := range sessions {
		session := &sessions[idx]
		hasCourseRecord[idx] = session.Wins != nil && session.Losses != nil
		if session.DeckID != nil && hasCourseRecord[idx] {
			continue
		}
		candidates, cached := candidatesByEvent[session.EventName]
		if !cached {
			var err error
			candidates, err = s.listDraftDeckCandidates(ctx, session.EventName)
			if err != nil {
				return err
			}
			candidatesByEvent[session.EventName] = candidates
		}
		if session.Wins == nil || session.Losses == nil {
			if candidate, ok := chooseDraftDeckCandidate(candidates, session.StartedAt, session.CompletedAt); ok {
				session.Wins = nullableInt64Ptr(candidate.Wins)
				session.Losses = nullableInt64Ptr(candidate.Losses)
			}
		}
		if session.DeckID == nil {
			if candidate, ok := draftSessionDeckInWindow(sessions, idx, candidates, claimed); ok {
				claimed[candidate.DeckID] = true
				session.DeckID = nullableInt64Ptr(candidate.DeckID)
			}
		}
	}

	// Compare pools last, once every deck with better evidence is claimed.
	for idx := range sessions {
		session := &sessions[idx]
		if session.DeckID != nil {
			continue
		}
		candidate, ok, err := s.draftSessionDeckByPool(ctx, session.ID, unclaimedDraftDecks(candidatesByEvent[session.EventName], claimed))
		if err != nil {
			return err
		}
		if !ok {
			continue
		}
		claimed[candidate.DeckID] = true
		session.DeckID = nullableInt64Ptr(candidate.DeckID)
		if !hasCourseRecord[idx] {
			session.Wins = nullableInt64Ptr(candidate.Wins)
			session.Losses = nullableInt64Ptr(candidate.Losses)
		}
	}
	return nil
}

func unclaimedDraftDecks(candidates []draftDeckCandidate, claimed map[int64]bool) []draftDeckCandidate {
	var open []draftDeckCandidate
	for _, candidate := range candidates {
		if !claimed[candidate.DeckID] {
			open = append(open, candidate)
		}
	}
	return open
}

const (
	// minPoolMatchCards is how many picked cards must be recorded before they
	// identify a deck. A few early picks could fit another draft of the set.
	minPoolMatchCards = 20
	// minPoolMatchPercent is how much of the pool the deck must hold. Arena
	// lists the whole pool in a draft deck, unplayed cards in the sideboard.
	minPoolMatchPercent = 90
)

// draftSessionDeckByPool finds the one deck holding the cards picked in a
// draft, for sessions whose dates can't place them. It returns nothing when
// two decks fit equally well.
func (s *Store) draftSessionDeckByPool(ctx context.Context, sessionID int64, open []draftDeckCandidate) (draftDeckCandidate, bool, error) {
	if len(open) == 0 {
		return draftDeckCandidate{}, false, nil
	}
	pool, err := s.cardCounts(ctx, `
		SELECT CAST(card.value AS INTEGER), COUNT(*)
		FROM draft_picks dp, json_each(dp.picked_card_ids) card
		WHERE dp.draft_session_id = ? AND json_valid(dp.picked_card_ids)
		GROUP BY 1
	`, sessionID)
	if err != nil {
		return draftDeckCandidate{}, false, fmt.Errorf("count draft pool: %w", err)
	}
	var poolSize int64
	for _, copies := range pool {
		poolSize += copies
	}
	if poolSize < minPoolMatchCards {
		return draftDeckCandidate{}, false, nil
	}

	var best draftDeckCandidate
	var bestOverlap int64
	tied := false
	for _, candidate := range open {
		deck, err := s.cardCounts(ctx, `
			SELECT card_id, SUM(quantity) FROM deck_cards WHERE deck_id = ? GROUP BY card_id
		`, candidate.DeckID)
		if err != nil {
			return draftDeckCandidate{}, false, fmt.Errorf("count draft deck cards: %w", err)
		}
		var overlap int64
		for cardID, copies := range pool {
			overlap += min(copies, deck[cardID])
		}
		switch {
		case overlap > bestOverlap:
			best, bestOverlap, tied = candidate, overlap, false
		case overlap == bestOverlap:
			tied = true
		}
	}
	if tied || bestOverlap*100 < poolSize*minPoolMatchPercent {
		return draftDeckCandidate{}, false, nil
	}
	return best, true, nil
}

// cardCounts runs a query that returns card IDs and copies for one row's cards.
func (s *Store) cardCounts(ctx context.Context, query string, id int64) (map[int64]int64, error) {
	rows, err := s.db.QueryContext(ctx, query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := make(map[int64]int64)
	for rows.Next() {
		var cardID, copies int64
		if err := rows.Scan(&cardID, &copies); err != nil {
			return nil, err
		}
		counts[cardID] = copies
	}
	return counts, rows.Err()
}

// draftSessionDeckInWindow finds the deck built for sessions[idx]: the first
// unclaimed deck of the event built after the draft finished and before the
// next draft of the same event began. A re-entry whose deck was never built
// gets nothing rather than borrowing a neighbor's.
func draftSessionDeckInWindow(
	sessions []model.DraftSessionRow,
	idx int,
	candidates []draftDeckCandidate,
	claimed map[int64]bool,
) (draftDeckCandidate, bool) {
	session := sessions[idx]
	open := unclaimedDraftDecks(candidates, claimed)

	var siblings int
	for _, other := range sessions {
		if other.EventName == session.EventName {
			siblings++
		}
	}

	anchor, ok := parseStoredTime(session.CompletedAt)
	if !ok {
		anchor, ok = parseStoredTime(session.StartedAt)
	}
	if !ok {
		// Undated sessions only link when nothing else could claim the deck.
		if siblings == 1 && len(open) == 1 {
			return open[0], true
		}
		return draftDeckCandidate{}, false
	}

	var windowEnd time.Time
	for otherIdx, other := range sessions {
		if otherIdx == idx || other.EventName != session.EventName {
			continue
		}
		started, ok := parseStoredTime(other.StartedAt)
		if !ok || !started.After(anchor) {
			continue
		}
		if windowEnd.IsZero() || started.Before(windowEnd) {
			windowEnd = started
		}
	}
	inWindow := func(ts time.Time) bool {
		return !ts.IsZero() && !ts.Before(anchor) && (windowEnd.IsZero() || ts.Before(windowEnd))
	}

	best := -1
	var bestTS time.Time
	for candidateIdx, candidate := range open {
		// Deck saves can land after the first match, so either timestamp counts.
		for _, ts := range []time.Time{candidate.DeckTS, candidate.FirstPlayedAt} {
			if inWindow(ts) && (best == -1 || ts.Before(bestTS)) {
				best = candidateIdx
				bestTS = ts
			}
		}
	}
	if best == -1 {
		return draftDeckCandidate{}, false
	}
	return open[best], true
}

func (s *Store) enrichDraftSessionsWithEconomy(ctx context.Context, sessions []model.DraftSessionRow) error {
	runs, err := s.ListEventRunEconomies(ctx)
	if err != nil {
		return err
	}
	byID := make(map[int64]model.EventRunEconomy, len(runs))
	for _, run := range runs {
		byID[run.ID] = run
	}
	for index := range sessions {
		if sessions[index].EventRunID == nil {
			continue
		}
		run, ok := byID[*sessions[index].EventRunID]
		if !ok {
			continue
		}
		sessions[index].Economy = &run
	}
	return nil
}

func chooseDraftDeckCandidate(candidates []draftDeckCandidate, startedAt, completedAt string) (draftDeckCandidate, bool) {
	if len(candidates) == 0 {
		return draftDeckCandidate{}, false
	}
	if len(candidates) == 1 {
		return candidates[0], true
	}

	anchor, ok := parseStoredTime(completedAt)
	if !ok {
		anchor, ok = parseStoredTime(startedAt)
	}
	if !ok {
		return draftDeckCandidate{}, false
	}

	bestIdx := -1
	bestPriority := 99
	var bestDiff time.Duration
	for idx, candidate := range candidates {
		reference := candidate.DeckTS
		if reference.IsZero() && !candidate.FirstPlayedAt.IsZero() {
			reference = candidate.FirstPlayedAt
		}
		if reference.IsZero() {
			continue
		}

		priority := 2
		if !candidate.DeckTS.IsZero() && !candidate.DeckTS.Before(anchor) {
			priority = 0
		} else if !candidate.FirstPlayedAt.IsZero() && !candidate.FirstPlayedAt.Before(anchor) {
			priority = 1
		}

		diff := reference.Sub(anchor)
		if diff < 0 {
			diff = -diff
		}

		if bestIdx == -1 || priority < bestPriority || (priority == bestPriority && diff < bestDiff) {
			bestIdx = idx
			bestPriority = priority
			bestDiff = diff
		}
	}

	if bestIdx == -1 {
		return draftDeckCandidate{}, false
	}

	return candidates[bestIdx], true
}

func (s *Store) resolveDraftSessionDeckCandidate(
	ctx context.Context,
	eventName, startedAt, completedAt string,
) (draftDeckCandidate, bool, error) {
	candidates, err := s.listDraftDeckCandidates(ctx, eventName)
	if err != nil {
		return draftDeckCandidate{}, false, err
	}
	candidate, ok := chooseDraftDeckCandidate(candidates, startedAt, completedAt)
	return candidate, ok, nil
}

// listDraftDeckCandidates reads every draft deck submitted for an event with
// its match span and record.
func (s *Store) listDraftDeckCandidates(ctx context.Context, eventName string) ([]draftDeckCandidate, error) {
	eventName = strings.TrimSpace(eventName)
	if eventName == "" {
		return nil, nil
	}

	rows, err := s.db.QueryContext(ctx, `
		SELECT
			d.id,
			COALESCE(d.last_updated, d.created_at, ''),
			COALESCE(MIN(COALESCE(m.started_at, m.ended_at)), ''),
			COALESCE(MAX(COALESCE(m.ended_at, m.started_at)), ''),
			COALESCE(SUM(CASE WHEN m.result = 'win' THEN 1 ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN m.result = 'loss' THEN 1 ELSE 0 END), 0)
		FROM decks d
		LEFT JOIN match_decks md ON md.deck_id = d.id
		LEFT JOIN matches m ON m.id = md.match_id AND `+accountScope(ctx, "m.persona_id")+`
		WHERE d.event_name = ?
		  AND (
			LOWER(COALESCE(d.format, '')) = 'draft'
			OR LOWER(COALESCE(d.event_name, '')) LIKE '%draft%'
		  )
		  AND `+accountScope(ctx, "d.persona_id")+`
		GROUP BY d.id, d.last_updated, d.created_at
	`, eventName)
	if err != nil {
		return nil, fmt.Errorf("resolve draft session deck results: %w", err)
	}
	defer rows.Close()

	var candidates []draftDeckCandidate
	for rows.Next() {
		var deckTSRaw, firstPlayedRaw, lastPlayedRaw string
		var candidate draftDeckCandidate
		if err := rows.Scan(&candidate.DeckID, &deckTSRaw, &firstPlayedRaw, &lastPlayedRaw, &candidate.Wins, &candidate.Losses); err != nil {
			return nil, fmt.Errorf("scan draft deck candidate: %w", err)
		}
		if parsed, ok := parseStoredTime(deckTSRaw); ok {
			candidate.DeckTS = parsed
		}
		if parsed, ok := parseStoredTime(firstPlayedRaw); ok {
			candidate.FirstPlayedAt = parsed
		}
		if parsed, ok := parseStoredTime(lastPlayedRaw); ok {
			candidate.LastPlayedAt = parsed
		}
		candidates = append(candidates, candidate)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate draft deck candidates: %w", err)
	}

	return candidates, nil
}

func (s *Store) ListDraftPicks(ctx context.Context, draftSessionID int64) ([]model.DraftPickRow, error) {
	if err := s.checkAccountScope(ctx, "draft_sessions", draftSessionID); err != nil {
		return nil, err
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, pack_number, pick_number, picked_card_ids, COALESCE(pack_card_ids, '[]'), COALESCE(pick_ts, '')
		FROM draft_picks
		WHERE draft_session_id = ?
		  AND COALESCE(picked_card_ids, '') NOT IN ('', '[]', 'null')
		ORDER BY pack_number, pick_number
	`, draftSessionID)
	if err != nil {
		return nil, fmt.Errorf("list draft picks: %w", err)
	}
	defer rows.Close()

	var out []model.DraftPickRow
	for rows.Next() {
		var r model.DraftPickRow
		if err := rows.Scan(&r.ID, &r.PackNumber, &r.PickNumber, &r.PickedCardIDs, &r.PackCardIDs, &r.PickTs); err != nil {
			return nil, fmt.Errorf("scan draft pick row: %w", err)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate draft picks: %w", err)
	}

	return out, nil
}
