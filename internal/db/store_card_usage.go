package db

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/solean/ponder/internal/model"
)

// deckCardUsageCTE lists each (deck, card, section) the player has ever run
// on ctx's account: every saved version plus the current list, which can
// briefly be ahead of the newest version.
func deckCardUsageCTE(ctx context.Context) string {
	return `
	WITH usage AS (
		SELECT dv.deck_id AS deck_id, dvc.card_id AS card_id, dvc.section AS section
		FROM deck_version_cards dvc
		JOIN deck_versions dv ON dv.id = dvc.deck_version_id
		WHERE dvc.quantity > 0
		  AND ` + accountScopeVia(ctx, "dv.deck_id", "decks") + `
		UNION
		SELECT deck_id, card_id, section
		FROM deck_cards
		WHERE quantity > 0
		  AND ` + accountScopeVia(ctx, "deck_id", "decks") + `
	)
`
}

func inClause(ids []int64) (string, []any) {
	placeholders := make([]string, len(ids))
	args := make([]any, len(ids))
	for i, id := range ids {
		placeholders[i] = "?"
		args[i] = id
	}
	return strings.Join(placeholders, ","), args
}

// ListUnnamedDeckCardIDs returns card IDs that appear in any deck version or
// current list but have no cached name, so callers can resolve them before
// searching by name.
func (s *Store) ListUnnamedDeckCardIDs(ctx context.Context) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, deckCardUsageCTE(ctx)+`
		SELECT DISTINCT u.card_id
		FROM usage u
		LEFT JOIN card_catalog c ON c.arena_id = u.card_id
		WHERE c.arena_id IS NULL AND u.card_id > 0
		ORDER BY u.card_id
	`)
	if err != nil {
		return nil, fmt.Errorf("list unnamed deck cards: %w", err)
	}
	defer rows.Close()

	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan unnamed deck card: %w", err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate unnamed deck cards: %w", err)
	}
	return out, nil
}

// ListDeckCardIndex returns every named card in the player's decks, one entry
// per card name, sorted by name. Cards without a cached name are left out.
func (s *Store) ListDeckCardIndex(ctx context.Context) ([]model.CardIndexEntry, error) {
	rows, err := s.db.QueryContext(ctx, deckCardUsageCTE(ctx)+`
		SELECT
			c.name,
			u.card_id,
			u.deck_id,
			COALESCE(d.format, ''),
			COALESCE(d.event_name, ''),
			MAX(CASE WHEN u.section = 'main' THEN 1 ELSE 0 END)
		FROM usage u
		JOIN card_catalog c ON c.arena_id = u.card_id
		JOIN decks d ON d.id = u.deck_id
		WHERE TRIM(c.name) <> ''
		GROUP BY c.name, u.card_id, u.deck_id
	`)
	if err != nil {
		return nil, fmt.Errorf("list deck card index: %w", err)
	}
	defer rows.Close()

	type nameUsage struct {
		deckInMain  map[int64]bool
		deckIsDraft map[int64]bool
		decksByCard map[int64]int64
	}
	byName := make(map[string]*nameUsage)
	for rows.Next() {
		var name string
		var cardID, deckID int64
		var format, eventName string
		var inMain bool
		if err := rows.Scan(&name, &cardID, &deckID, &format, &eventName, &inMain); err != nil {
			return nil, fmt.Errorf("scan deck card index row: %w", err)
		}
		usage := byName[name]
		if usage == nil {
			usage = &nameUsage{
				deckInMain:  make(map[int64]bool),
				deckIsDraft: make(map[int64]bool),
				decksByCard: make(map[int64]int64),
			}
			byName[name] = usage
		}
		usage.deckInMain[deckID] = usage.deckInMain[deckID] || inMain
		usage.deckIsDraft[deckID] = isDraftDeck(format, eventName)
		usage.decksByCard[cardID]++
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate deck card index: %w", err)
	}

	out := make([]model.CardIndexEntry, 0, len(byName))
	for name, usage := range byName {
		entry := model.CardIndexEntry{CardName: name, CardIDs: make([]int64, 0, len(usage.decksByCard))}
		for cardID := range usage.decksByCard {
			entry.CardIDs = append(entry.CardIDs, cardID)
		}
		// Most-used printing first, so it names the card page.
		sort.Slice(entry.CardIDs, func(i, j int) bool {
			a, b := entry.CardIDs[i], entry.CardIDs[j]
			if usage.decksByCard[a] != usage.decksByCard[b] {
				return usage.decksByCard[a] > usage.decksByCard[b]
			}
			return a < b
		})
		entry.CardID = entry.CardIDs[0]
		for deckID, inMain := range usage.deckInMain {
			switch {
			case !inMain:
				entry.SideboardDecks++
			case usage.deckIsDraft[deckID]:
				entry.DraftDecks++
			default:
				entry.ConstructedDecks++
			}
		}
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CardName != out[j].CardName {
			return out[i].CardName < out[j].CardName
		}
		return out[i].CardID < out[j].CardID
	})
	return out, nil
}

// ListDeckCardIDsAmong returns which of cardIDs any deck version or current
// list has run, in ascending order.
func (s *Store) ListDeckCardIDsAmong(ctx context.Context, cardIDs []int64) ([]int64, error) {
	cardIDs = uniquePositiveInt64(cardIDs)
	out := []int64{}
	if len(cardIDs) == 0 {
		return out, nil
	}
	cardIn, cardArgs := inClause(cardIDs)
	err := s.scanRows(ctx, deckCardUsageCTE(ctx)+fmt.Sprintf(`
		SELECT DISTINCT card_id FROM usage WHERE card_id IN (%s) ORDER BY card_id
	`, cardIn), cardArgs, func(scan func(...any) error) error {
		var id int64
		if err := scan(&id); err != nil {
			return err
		}
		out = append(out, id)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("list deck card printings: %w", err)
	}
	return out, nil
}

// CardIDsByName returns every cached printing with exactly this name.
func (s *Store) CardIDsByName(ctx context.Context, name string) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT arena_id FROM card_catalog WHERE name = ? ORDER BY arena_id`, name)
	if err != nil {
		return nil, fmt.Errorf("list card printings: %w", err)
	}
	defer rows.Close()

	var out []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("scan card printing: %w", err)
		}
		out = append(out, id)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate card printings: %w", err)
	}
	return out, nil
}

// ListCardDeckUsage returns every deck whose current list or any saved version
// includes one of cardIDs, newest play first. Colors are left for the caller.
func (s *Store) ListCardDeckUsage(ctx context.Context, cardIDs []int64) ([]model.CardDeckUsage, error) {
	cardIDs = uniquePositiveInt64(cardIDs)
	if len(cardIDs) == 0 {
		return []model.CardDeckUsage{}, nil
	}
	cardIn, cardArgs := inClause(cardIDs)
	byDeck := make(map[int64]*model.CardDeckUsage)
	usageFor := func(deckID int64) *model.CardDeckUsage {
		usage := byDeck[deckID]
		if usage == nil {
			usage = &model.CardDeckUsage{DeckID: deckID}
			byDeck[deckID] = usage
		}
		return usage
	}

	// Saved versions that included the card. Each query is read to the end
	// before the next starts: the store may run on a single connection.
	if err := s.scanRows(ctx, fmt.Sprintf(`
		WITH versions AS (
			SELECT
				deck_version_id,
				SUM(CASE WHEN section = 'main' THEN quantity ELSE 0 END) AS main_quantity
			FROM deck_version_cards
			WHERE card_id IN (%s) AND quantity > 0
			GROUP BY deck_version_id
		)
		SELECT dv.deck_id, COUNT(*), MAX(v.main_quantity)
		FROM versions v
		JOIN deck_versions dv ON dv.id = v.deck_version_id
		WHERE %s
		GROUP BY dv.deck_id
	`, cardIn, accountScopeVia(ctx, "dv.deck_id", "decks")), cardArgs, func(scan func(...any) error) error {
		var deckID, versions, peakMain int64
		if err := scan(&deckID, &versions, &peakMain); err != nil {
			return err
		}
		usage := usageFor(deckID)
		usage.VersionsWithCard = versions
		usage.PeakMainQuantity = peakMain
		return nil
	}); err != nil {
		return nil, fmt.Errorf("list card deck versions: %w", err)
	}

	// The current list.
	if err := s.scanRows(ctx, fmt.Sprintf(`
		SELECT
			deck_id,
			SUM(CASE WHEN section = 'main' THEN quantity ELSE 0 END),
			SUM(CASE WHEN section = 'main' THEN 0 ELSE quantity END)
		FROM deck_cards
		WHERE card_id IN (%s) AND quantity > 0
		  AND %s
		GROUP BY deck_id
	`, cardIn, accountScopeVia(ctx, "deck_id", "decks")), cardArgs, func(scan func(...any) error) error {
		var deckID, main, side int64
		if err := scan(&deckID, &main, &side); err != nil {
			return err
		}
		usage := usageFor(deckID)
		usage.MainQuantity = main
		usage.SideboardQuantity = side
		return nil
	}); err != nil {
		return nil, fmt.Errorf("list card current decks: %w", err)
	}

	// Matches played on a version that included the card.
	if err := s.scanRows(ctx, fmt.Sprintf(`
		SELECT
			md.deck_id,
			COUNT(m.id),
			SUM(CASE WHEN m.result = 'win' THEN 1 ELSE 0 END),
			SUM(CASE WHEN m.result = 'loss' THEN 1 ELSE 0 END),
			COALESCE(MAX(COALESCE(m.started_at, m.ended_at)), '')
		FROM match_decks md
		JOIN matches m ON m.id = md.match_id
		WHERE md.deck_version_id IN (
			SELECT deck_version_id FROM deck_version_cards WHERE card_id IN (%s) AND quantity > 0
		)
		  AND %s
		GROUP BY md.deck_id
	`, cardIn, accountScope(ctx, "m.persona_id")), cardArgs, func(scan func(...any) error) error {
		var deckID int64
		var record model.CardDeckUsage
		if err := scan(&deckID, &record.Matches, &record.Wins, &record.Losses, &record.LastPlayedAt); err != nil {
			return err
		}
		usage := usageFor(deckID)
		usage.Matches, usage.Wins, usage.Losses, usage.LastPlayedAt = record.Matches, record.Wins, record.Losses, record.LastPlayedAt
		return nil
	}); err != nil {
		return nil, fmt.Errorf("list card deck records: %w", err)
	}

	deckIDs := make([]int64, 0, len(byDeck))
	for deckID := range byDeck {
		deckIDs = append(deckIDs, deckID)
	}
	found := make(map[int64]bool, len(deckIDs))
	for _, batch := range int64Batches(deckIDs, sqliteInClauseBatchSize) {
		deckIn, deckArgs := inClause(batch)
		if err := s.scanRows(ctx, fmt.Sprintf(`
			SELECT
				d.id,
				COALESCE(d.name, d.arena_deck_id),
				COALESCE(d.format, ''),
				COALESCE(d.event_name, ''),
				COALESCE(d.last_updated, d.created_at, ''),
				(SELECT COUNT(*) FROM deck_versions dv WHERE dv.deck_id = d.id),
				(SELECT COUNT(*) FROM match_decks md WHERE md.deck_id = d.id)
			FROM decks d
			WHERE d.id IN (%s)
		`, deckIn), deckArgs, func(scan func(...any) error) error {
			var deckID int64
			var info model.CardDeckUsage
			if err := scan(&deckID, &info.DeckName, &info.Format, &info.EventName, &info.LastUpdatedAt, &info.VersionCount, &info.DeckMatches); err != nil {
				return err
			}
			usage := byDeck[deckID]
			usage.DeckName, usage.Format, usage.EventName, usage.LastUpdatedAt = info.DeckName, info.Format, info.EventName, info.LastUpdatedAt
			usage.VersionCount, usage.DeckMatches = info.VersionCount, info.DeckMatches
			found[deckID] = true
			return nil
		}); err != nil {
			return nil, fmt.Errorf("list card decks: %w", err)
		}
	}

	out := make([]model.CardDeckUsage, 0, len(byDeck))
	for deckID, usage := range byDeck {
		if !found[deckID] {
			continue
		}
		usage.InMainboard = usage.MainQuantity > 0 || usage.PeakMainQuantity > 0
		usage.IsDraft = isDraftDeck(usage.Format, usage.EventName)
		usage.Colors = []string{}
		out = append(out, *usage)
	}
	sort.Slice(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if a.LastPlayedAt != b.LastPlayedAt {
			return a.LastPlayedAt > b.LastPlayedAt
		}
		if a.LastUpdatedAt != b.LastUpdatedAt {
			return a.LastUpdatedAt > b.LastUpdatedAt
		}
		return a.DeckID > b.DeckID
	})
	return out, nil
}

// scanRows runs query and calls each for every row, closing the rows before
// it returns.
func (s *Store) scanRows(ctx context.Context, query string, args []any, each func(scan func(...any) error) error) error {
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		if err := each(rows.Scan); err != nil {
			return err
		}
	}
	return rows.Err()
}
