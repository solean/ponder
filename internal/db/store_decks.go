package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/solean/ponder/internal/model"
)

type DeckCard struct {
	Section  string
	CardID   int64
	Quantity int64
}

func isDraftDeck(format, eventName string) bool {
	if strings.EqualFold(strings.TrimSpace(format), "draft") {
		return true
	}

	e := strings.ToLower(strings.TrimSpace(eventName))
	if e == "" {
		return false
	}

	return strings.Contains(e, "draft")
}

func normalizeDeckScope(scope string) string {
	switch strings.ToLower(strings.TrimSpace(scope)) {
	case "", "constructed":
		return "constructed"
	case "draft":
		return "draft"
	case "all":
		return "all"
	default:
		return "constructed"
	}
}

func deckInScope(scope, format, eventName string) bool {
	scope = normalizeDeckScope(scope)
	isDraft := isDraftDeck(format, eventName)
	switch scope {
	case "draft":
		return isDraft
	case "all":
		return true
	default:
		return !isDraft
	}
}

func (s *Store) UpsertDeck(ctx context.Context, tx *sql.Tx, arenaDeckID, eventName, name, format, source, lastUpdated string, cards []DeckCard) (int64, error) {
	now := nowUTC()
	lastUpdated = normalizeTS(lastUpdated)

	_, err := tx.ExecContext(ctx, `
		INSERT INTO decks (
			arena_deck_id, event_name, name, format, source, last_updated, created_at, updated_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(arena_deck_id) DO UPDATE SET
			event_name = COALESCE(excluded.event_name, decks.event_name),
			name = COALESCE(excluded.name, decks.name),
			format = COALESCE(excluded.format, decks.format),
			source = COALESCE(excluded.source, decks.source),
			last_updated = COALESCE(excluded.last_updated, decks.last_updated),
			updated_at = excluded.updated_at
	`, arenaDeckID, nullIfEmpty(eventName), nullIfEmpty(name), nullIfEmpty(format), nullIfEmpty(source), nullIfEmpty(lastUpdated), now, now)
	if err != nil {
		return 0, fmt.Errorf("upsert deck: %w", err)
	}

	var deckID int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM decks WHERE arena_deck_id = ?`, arenaDeckID).Scan(&deckID)
	if err != nil {
		return 0, fmt.Errorf("fetch deck id: %w", err)
	}

	versionID, err := upsertDeckVersion(ctx, tx, deckID, source, lastUpdated, cards)
	if err != nil {
		return 0, err
	}
	if versionID > 0 {
		// A room-state link can arrive before Arena sends the full deck list.
		// Fill only missing version references; existing historical links remain
		// immutable when the deck is edited later.
		if _, err := tx.ExecContext(ctx, `
			UPDATE match_decks
			SET deck_version_id = ?
			WHERE deck_id = ? AND deck_version_id IS NULL
		`, versionID, deckID); err != nil {
			return 0, fmt.Errorf("fill missing match deck version: %w", err)
		}
	}

	if _, err := tx.ExecContext(ctx, `DELETE FROM deck_cards WHERE deck_id = ?`, deckID); err != nil {
		return 0, fmt.Errorf("clear deck_cards: %w", err)
	}

	for _, c := range cards {
		if c.Quantity <= 0 {
			continue
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO deck_cards (deck_id, section, card_id, quantity)
			VALUES (?, ?, ?, ?)
		`, deckID, c.Section, c.CardID, c.Quantity)
		if err != nil {
			return 0, fmt.Errorf("insert deck_card: %w", err)
		}
	}

	return deckID, nil
}

// linkReasonRank orders match-deck link sources by confidence: exact deck IDs
// reported by Arena beat room-state event-name guesses, which beat pre-match
// guesses and everything else.
func linkReasonRank(reason string) int {
	switch strings.ToLower(strings.TrimSpace(reason)) {
	case "event_deck":
		return 3
	case "room_state":
		return 2
	default:
		return 1
	}
}

// matchDeckLinkGate reports whether a new link with the given reason may be
// written, and whether existing links are present (and must be cleared first).
func (s *Store) matchDeckLinkGate(ctx context.Context, tx *sql.Tx, matchID int64, reason string) (allowed, hasLinks bool, err error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT snapshot_reason
		FROM match_decks
		WHERE match_id = ?
		ORDER BY id ASC
	`, matchID)
	if err != nil {
		return false, false, fmt.Errorf("list existing match decks: %w", err)
	}
	defer rows.Close()

	hasSameReason := false
	maxRank := 0
	for rows.Next() {
		hasLinks = true
		var existingReason string
		if err := rows.Scan(&existingReason); err != nil {
			return false, hasLinks, fmt.Errorf("scan existing match deck reason: %w", err)
		}
		if strings.EqualFold(strings.TrimSpace(existingReason), strings.TrimSpace(reason)) {
			hasSameReason = true
		}
		if r := linkReasonRank(existingReason); r > maxRank {
			maxRank = r
		}
	}
	if err := rows.Err(); err != nil {
		return false, hasLinks, fmt.Errorf("iterate existing match decks: %w", err)
	}

	// Keep the first link from a given source stable across reparses.
	if hasSameReason {
		return false, hasLinks, nil
	}
	// A lower-confidence source never overrides a higher-confidence link.
	if hasLinks && linkReasonRank(reason) <= maxRank {
		return false, hasLinks, nil
	}
	return true, hasLinks, nil
}

func (s *Store) writeMatchDeckLink(ctx context.Context, tx *sql.Tx, matchID, deckID int64, reason string, clearExisting bool) error {
	if clearExisting {
		if _, err := tx.ExecContext(ctx, `DELETE FROM match_decks WHERE match_id = ?`, matchID); err != nil {
			return fmt.Errorf("clear prior match_decks: %w", err)
		}
	}
	var matchStartedAt string
	_ = tx.QueryRowContext(ctx, `SELECT COALESCE(started_at, '') FROM matches WHERE id = ?`, matchID).Scan(&matchStartedAt)
	versionID, err := currentDeckVersionID(ctx, tx, deckID, matchStartedAt)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO match_decks (match_id, deck_id, deck_version_id, snapshot_reason, created_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT(match_id, deck_id) DO NOTHING
	`, matchID, deckID, versionID, reason, nowUTC())
	if err != nil {
		return fmt.Errorf("link match_deck: %w", err)
	}
	return nil
}

// LinkMatchToDeckByArenaDeckID links a match to the exact deck Arena reported
// as selected for the event. It returns false when the match or deck is not
// known yet, so callers can fall back to the event-name heuristic.
func (s *Store) LinkMatchToDeckByArenaDeckID(ctx context.Context, tx *sql.Tx, arenaMatchID, arenaDeckID, reason string) (bool, error) {
	arenaDeckID = strings.TrimSpace(arenaDeckID)
	if arenaDeckID == "" {
		return false, nil
	}

	var matchID int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM matches WHERE arena_match_id = ?`, arenaMatchID).Scan(&matchID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("get match id: %w", err)
	}

	var deckID int64
	if err := tx.QueryRowContext(ctx, `SELECT id FROM decks WHERE arena_deck_id = ?`, arenaDeckID).Scan(&deckID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		return false, fmt.Errorf("find deck by arena id: %w", err)
	}

	allowed, hasLinks, err := s.matchDeckLinkGate(ctx, tx, matchID, reason)
	if err != nil {
		return false, err
	}
	if !allowed {
		// The match already carries a link of equal or higher confidence;
		// the deck is known, so no fallback is needed either way.
		return true, nil
	}

	if err := s.writeMatchDeckLink(ctx, tx, matchID, deckID, reason, hasLinks); err != nil {
		return false, err
	}
	return true, nil
}

func (s *Store) LinkMatchToLatestDeckByEvent(ctx context.Context, tx *sql.Tx, arenaMatchID, eventName, reason string) error {
	if eventName == "" {
		return nil
	}
	alias, err := s.resolveEventNameAlias(ctx, tx, eventName)
	if err != nil {
		return err
	}
	if alias != "" {
		eventName = alias
	}

	var (
		matchID   int64
		startedAt sql.NullString
	)
	if err := tx.QueryRowContext(ctx, `SELECT id, started_at FROM matches WHERE arena_match_id = ?`, arenaMatchID).Scan(&matchID, &startedAt); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil
		}
		return fmt.Errorf("get match id: %w", err)
	}

	allowed, hasLinks, err := s.matchDeckLinkGate(ctx, tx, matchID, reason)
	if err != nil {
		return err
	}
	if !allowed {
		return nil
	}

	var deckID int64
	observedAtExpression := "updated_at"
	if isDraftDeck("", eventName) {
		// Draft deck IDs are unique to a run. Arena's LastUpdated timestamp
		// identifies the run even when a missed log is imported after the match;
		// updated_at only records when Ponder happened to ingest that log.
		observedAtExpression = "COALESCE(NULLIF(last_updated, ''), updated_at)"
	}
	queryArgs := []any{eventName}
	query := fmt.Sprintf(`
		SELECT id
		FROM decks
		WHERE event_name = ?
		ORDER BY %s DESC, id DESC
		LIMIT 1
	`, observedAtExpression)
	if startedAt.Valid && strings.TrimSpace(startedAt.String) != "" {
		normalizedStartedAt := normalizeTS(startedAt.String)
		query = fmt.Sprintf(`
			SELECT id
			FROM decks
			WHERE event_name = ?
			ORDER BY
				CASE
					WHEN julianday(%[1]s) <= julianday(?) THEN 0
					ELSE 1
				END,
				CASE
					WHEN julianday(%[1]s) <= julianday(?) THEN julianday(%[1]s)
					ELSE NULL
				END DESC,
				julianday(%[1]s) DESC,
				id DESC
			LIMIT 1
		`, observedAtExpression)
		queryArgs = append(queryArgs, normalizedStartedAt, normalizedStartedAt)
	}

	err = tx.QueryRowContext(ctx, query, queryArgs...).Scan(&deckID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("find deck for match: %w", err)
	}

	return s.writeMatchDeckLink(ctx, tx, matchID, deckID, reason, hasLinks)
}

func (s *Store) ListDecks(ctx context.Context) ([]model.DeckSummaryRow, error) {
	return s.ListDecksByScope(ctx, "constructed")
}

func (s *Store) ListDecksByScope(ctx context.Context, scope string) ([]model.DeckSummaryRow, error) {
	scope = normalizeDeckScope(scope)

	rows, err := s.db.QueryContext(ctx, `
		SELECT
			d.id,
			COALESCE(d.name, d.arena_deck_id) AS deck_name,
			COALESCE(d.format, ''),
			COALESCE(d.event_name, ''),
			COUNT(m.id) AS matches,
			SUM(CASE WHEN m.result = 'win' THEN 1 ELSE 0 END) AS wins,
			SUM(CASE WHEN m.result = 'loss' THEN 1 ELSE 0 END) AS losses,
			COALESCE(MIN(COALESCE(m.started_at, m.ended_at)), '') AS first_played_at,
			COALESCE(MAX(COALESCE(m.started_at, m.ended_at)), '') AS last_played_at,
			COALESCE(d.last_updated, d.created_at, '') AS last_updated_at
		FROM decks d
		LEFT JOIN match_decks md ON md.deck_id = d.id
		LEFT JOIN matches m ON m.id = md.match_id AND `+accountScope(ctx, "m.persona_id")+`
		WHERE `+accountScope(ctx, "d.persona_id")+`
		GROUP BY d.id, d.name, d.arena_deck_id, d.format, d.event_name, d.last_updated, d.created_at
		ORDER BY matches DESC, deck_name ASC
	`)
	if err != nil {
		return nil, fmt.Errorf("list decks: %w", err)
	}
	defer rows.Close()

	var out []model.DeckSummaryRow
	for rows.Next() {
		var r model.DeckSummaryRow
		if err := rows.Scan(
			&r.DeckID,
			&r.DeckName,
			&r.Format,
			&r.EventName,
			&r.Matches,
			&r.Wins,
			&r.Losses,
			&r.FirstPlayedAt,
			&r.LastPlayedAt,
			&r.LastUpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("scan deck summary: %w", err)
		}
		if !deckInScope(scope, r.Format, r.EventName) {
			continue
		}
		if decided := r.Wins + r.Losses; decided > 0 {
			r.WinRate = float64(r.Wins) / float64(decided)
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate decks: %w", err)
	}
	rows.Close()

	resultsByDeck, err := s.listDeckMatchResults(ctx)
	if err != nil {
		return nil, err
	}
	versionsByDeck, err := s.listLatestDeckVersions(ctx)
	if err != nil {
		return nil, err
	}
	for i := range out {
		out[i].Results = resultsByDeck[out[i].DeckID]
		if out[i].Results == nil {
			out[i].Results = []model.DeckMatchResult{}
		}
		if v, ok := versionsByDeck[out[i].DeckID]; ok {
			out[i].VersionCount = v.count
			out[i].LatestVersion = &v.latest
		}
	}
	return out, nil
}

type deckVersionSummary struct {
	count  int64
	latest model.DeckVersionBrief
}

// listLatestDeckVersions returns each deck's version count and its latest
// version, ordered the same way currentDeckVersionID picks one.
func (s *Store) listLatestDeckVersions(ctx context.Context) (map[int64]deckVersionSummary, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT deck_id, version_count, id, version_number, effective
		FROM (
			SELECT
				deck_id,
				COUNT(*) OVER (PARTITION BY deck_id) AS version_count,
				id,
				version_number,
				COALESCE(effective_at, created_at) AS effective,
				ROW_NUMBER() OVER (
					PARTITION BY deck_id
					ORDER BY COALESCE(effective_at, created_at) DESC, version_number DESC
				) AS rn
			FROM deck_versions
		)
		WHERE rn = 1
	`)
	if err != nil {
		return nil, fmt.Errorf("list latest deck versions: %w", err)
	}
	defer rows.Close()

	out := make(map[int64]deckVersionSummary)
	for rows.Next() {
		var deckID int64
		var v deckVersionSummary
		if err := rows.Scan(&deckID, &v.count, &v.latest.ID, &v.latest.VersionNumber, &v.latest.EffectiveAt); err != nil {
			return nil, fmt.Errorf("scan latest deck version: %w", err)
		}
		out[deckID] = v
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate latest deck versions: %w", err)
	}
	return out, nil
}

// listDeckMatchResults returns every deck-linked match, newest first per deck.
func (s *Store) listDeckMatchResults(ctx context.Context) (map[int64][]model.DeckMatchResult, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT
			md.deck_id,
			COALESCE(m.event_name, ''),
			COALESCE(m.started_at, m.ended_at, '') AS played_at,
			COALESCE(m.result, ''),
			COALESCE(md.deck_version_id, 0),
			COALESCE(g.game_wins, 0),
			COALESCE(g.game_losses, 0),
			COALESCE(g.play_wins, 0),
			COALESCE(g.play_losses, 0),
			COALESCE(g.draw_wins, 0),
			COALESCE(g.draw_losses, 0)
		FROM match_decks md
		JOIN matches m ON m.id = md.match_id
		LEFT JOIN (
			SELECT
				match_id,
				SUM(result = 'win') AS game_wins,
				SUM(result = 'loss') AS game_losses,
				SUM(result = 'win' AND play_draw = 'play') AS play_wins,
				SUM(result = 'loss' AND play_draw = 'play') AS play_losses,
				SUM(result = 'win' AND play_draw = 'draw') AS draw_wins,
				SUM(result = 'loss' AND play_draw = 'draw') AS draw_losses
			FROM games
			GROUP BY match_id
		) g ON g.match_id = m.id
		WHERE `+accountScope(ctx, "m.persona_id")+`
		ORDER BY md.deck_id, played_at DESC, m.id DESC
	`)
	if err != nil {
		return nil, fmt.Errorf("list deck match results: %w", err)
	}
	defer rows.Close()

	out := make(map[int64][]model.DeckMatchResult)
	for rows.Next() {
		var deckID int64
		var r model.DeckMatchResult
		if err := rows.Scan(
			&deckID, &r.EventName, &r.PlayedAt, &r.Result, &r.DeckVersionID,
			&r.GameWins, &r.GameLosses, &r.PlayWins, &r.PlayLosses, &r.DrawWins, &r.DrawLosses,
		); err != nil {
			return nil, fmt.Errorf("scan deck match result: %w", err)
		}
		out[deckID] = append(out[deckID], r)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate deck match results: %w", err)
	}
	return out, nil
}

// ListDeckMainCardQuantities returns each deck's current mainboard as
// card ID → quantity.
func (s *Store) ListDeckMainCardQuantities(ctx context.Context, deckIDs []int64) (map[int64]map[int64]int64, error) {
	out := make(map[int64]map[int64]int64)
	for _, batch := range int64Batches(deckIDs, sqliteInClauseBatchSize) {
		placeholders := make([]string, 0, len(batch))
		args := make([]any, 0, len(batch))
		for _, deckID := range batch {
			placeholders = append(placeholders, "?")
			args = append(args, deckID)
		}

		rows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
			SELECT deck_id, card_id, SUM(quantity)
			FROM deck_cards
			WHERE section = 'main' AND deck_id IN (%s)
			GROUP BY deck_id, card_id
		`, strings.Join(placeholders, ",")), args...)
		if err != nil {
			return nil, fmt.Errorf("list deck main card quantities: %w", err)
		}
		for rows.Next() {
			var deckID, cardID, quantity int64
			if err := rows.Scan(&deckID, &cardID, &quantity); err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan deck main card quantity: %w", err)
			}
			if out[deckID] == nil {
				out[deckID] = make(map[int64]int64)
			}
			out[deckID][cardID] = quantity
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("iterate deck main card quantities: %w", err)
		}
		rows.Close()
	}
	return out, nil
}

func (s *Store) GetDeckDetail(ctx context.Context, deckID int64, matchLimit int64) (model.DeckDetail, error) {
	var out model.DeckDetail
	if matchLimit <= 0 {
		matchLimit = 50
	}

	err := s.db.QueryRowContext(ctx, `
		SELECT id, arena_deck_id, COALESCE(name, ''), COALESCE(format, ''), COALESCE(event_name, '')
		FROM decks
		WHERE id = ? AND `+accountScope(ctx, "persona_id")+`
	`, deckID).Scan(&out.DeckID, &out.ArenaDeckID, &out.Name, &out.Format, &out.EventName)
	if err != nil {
		return out, fmt.Errorf("get deck: %w", err)
	}

	out.Cards, err = s.ListDeckCards(ctx, deckID)
	if err != nil {
		return out, err
	}
	out.Versions, err = s.ListDeckVersions(ctx, deckID)
	if err != nil {
		return out, err
	}

	matchRows, err := s.db.QueryContext(ctx, fmt.Sprintf(`
		SELECT
			m.id,
			m.arena_match_id,
			COALESCE(m.event_name, ''),
			%s,
			%s,
			COALESCE(m.opponent_name, ''),
			COALESCE(m.started_at, ''),
			COALESCE(m.ended_at, ''),
			COALESCE(m.result, 'unknown'),
			COALESCE(m.win_reason, ''),
			%s,
			COALESCE(
				m.seconds_count,
				CASE
					WHEN m.started_at IS NOT NULL AND m.ended_at IS NOT NULL THEN
						CAST(ROUND((julianday(m.ended_at) - julianday(m.started_at)) * 86400.0) AS INTEGER)
					ELSE NULL
				END
			),
			md.deck_version_id,
			dv.version_number,
			%s
		FROM matches m
		JOIN match_decks md ON md.match_id = m.id
		LEFT JOIN deck_versions dv ON dv.id = md.deck_version_id
		WHERE md.deck_id = ? AND `+accountScope(ctx, "m.persona_id")+`
		ORDER BY COALESCE(m.started_at, m.ended_at, m.updated_at) DESC
		LIMIT ?
	`, matchBestOfSQL, matchPlayDrawSQL, matchFullTurnCountSQL, matchSavedSQL), deckID, matchLimit)
	if err != nil {
		return out, fmt.Errorf("get deck matches: %w", err)
	}
	defer matchRows.Close()

	for matchRows.Next() {
		var m model.MatchRow
		if err := matchRows.Scan(
			&m.ID,
			&m.ArenaMatchID,
			&m.EventName,
			&m.BestOf,
			&m.PlayDraw,
			&m.Opponent,
			&m.StartedAt,
			&m.EndedAt,
			&m.Result,
			&m.WinReason,
			&m.TurnCount,
			&m.SecondsCount,
			&m.DeckVersionID,
			&m.DeckVersionNumber,
			&m.Saved,
		); err != nil {
			return out, fmt.Errorf("scan deck match row: %w", err)
		}
		m.Format = out.Format
		out.Matches = append(out.Matches, m)
	}
	if err := matchRows.Err(); err != nil {
		return out, fmt.Errorf("iterate deck matches: %w", err)
	}
	// Close before the next query: the test pool has a single connection.
	_ = matchRows.Close()

	tagsByMatch, err := s.ListAllMatchTags(ctx)
	if err != nil {
		return out, err
	}
	for index := range out.Matches {
		out.Matches[index].Tags = tagsByMatch[out.Matches[index].ID]
		if out.Matches[index].Tags == nil {
			out.Matches[index].Tags = []string{}
		}
	}

	return out, nil
}

func (s *Store) ListDeckVersions(ctx context.Context, deckID int64) ([]model.DeckVersionRow, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT id, version_number, cards_hash, COALESCE(source, ''), COALESCE(effective_at, '')
		FROM deck_versions
		WHERE deck_id = ? AND `+accountScopeVia(ctx, "deck_id", "decks")+`
		ORDER BY version_number DESC
	`, deckID)
	if err != nil {
		return nil, fmt.Errorf("list deck versions: %w", err)
	}
	defer rows.Close()

	versions := make([]model.DeckVersionRow, 0)
	for rows.Next() {
		var version model.DeckVersionRow
		if err := rows.Scan(&version.ID, &version.VersionNumber, &version.CardsHash,
			&version.Source, &version.EffectiveAt); err != nil {
			return nil, fmt.Errorf("scan deck version: %w", err)
		}
		versions = append(versions, version)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate deck versions: %w", err)
	}

	for index := range versions {
		cardRows, err := s.db.QueryContext(ctx, `
			SELECT c.section, c.card_id, c.quantity, COALESCE(cc.name, '')
			FROM deck_version_cards c
			LEFT JOIN card_catalog cc ON cc.arena_id = c.card_id
			WHERE c.deck_version_id = ?
			ORDER BY c.section, cc.name, c.card_id
		`, versions[index].ID)
		if err != nil {
			return nil, fmt.Errorf("list deck version cards: %w", err)
		}
		for cardRows.Next() {
			var card model.DeckCardRow
			if err := cardRows.Scan(&card.Section, &card.CardID, &card.Quantity, &card.CardName); err != nil {
				cardRows.Close()
				return nil, fmt.Errorf("scan deck version card: %w", err)
			}
			versions[index].Cards = append(versions[index].Cards, card)
		}
		if err := cardRows.Err(); err != nil {
			cardRows.Close()
			return nil, fmt.Errorf("iterate deck version cards: %w", err)
		}
		cardRows.Close()
	}
	return versions, nil
}
