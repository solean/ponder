package api

import (
	"context"
	"database/sql"
	"fmt"
	"strings"
	"time"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

const rawCardLookupBatchMax = 900
const deckColorSplashThreshold = int64(2)

// cardColorFailureRetryInterval is how long colors stay unknown after Scryfall
// couldn't be reached, rather than making every page wait to find out again.
const cardColorFailureRetryInterval = 5 * time.Minute

var deckColorOrder = []string{"W", "U", "B", "R", "G"}

var mtgaRawColorMap = map[string]string{
	"1": "W",
	"2": "U",
	"3": "B",
	"4": "R",
	"5": "G",
}

func (s *Server) enrichMatchDeckColors(ctx context.Context, matches []model.MatchRow) {
	if len(matches) == 0 {
		return
	}

	matchIDs := make([]int64, 0, len(matches))
	for i := range matches {
		if matches[i].ID > 0 {
			matchIDs = append(matchIDs, matches[i].ID)
		}
		matches[i].DeckColors = nil
		matches[i].DeckColorsKnown = false
		matches[i].OpponentDeckColors = nil
		matches[i].OpponentDeckColorsKnown = false
	}

	deckCardQuantitiesByMatch, err := s.store.ListMatchDeckCardQuantities(ctx, matchIDs)
	if err != nil {
		logRequestError("match deck color lookup failed: %v", err)
		deckCardQuantitiesByMatch = map[int64]map[int64]int64{}
	}

	opponentCardQuantitiesByMatch, err := s.store.ListMatchOpponentCardQuantities(ctx, matchIDs)
	if err != nil {
		logRequestError("opponent deck color lookup failed: %v", err)
		opponentCardQuantitiesByMatch = map[int64]map[int64]int64{}
	}

	allCardIDs := make([]int64, 0)
	for _, cardQuantities := range deckCardQuantitiesByMatch {
		for cardID := range cardQuantities {
			allCardIDs = append(allCardIDs, cardID)
		}
	}
	for _, cardQuantities := range opponentCardQuantitiesByMatch {
		for cardID := range cardQuantities {
			allCardIDs = append(allCardIDs, cardID)
		}
	}

	colorIdentityByCardID := s.resolveCardColorIdentities(ctx, allCardIDs)
	for i := range matches {
		matches[i].DeckColors, matches[i].DeckColorsKnown = matchColorsForCardQuantities(deckCardQuantitiesByMatch[matches[i].ID], colorIdentityByCardID)
		matches[i].OpponentDeckColors, matches[i].OpponentDeckColorsKnown = matchColorsForCardQuantities(opponentCardQuantitiesByMatch[matches[i].ID], colorIdentityByCardID)
	}
}

func (s *Server) enrichDeckSummaryColors(ctx context.Context, decks []model.DeckSummaryRow) {
	if len(decks) == 0 {
		return
	}

	deckIDs := make([]int64, 0, len(decks))
	for i := range decks {
		deckIDs = append(deckIDs, decks[i].DeckID)
		decks[i].Colors = nil
		decks[i].ColorsKnown = false
	}

	quantitiesByDeck, err := s.store.ListDeckMainCardQuantities(ctx, deckIDs)
	if err != nil {
		logRequestError("deck list color lookup failed: %v", err)
		return
	}

	allCardIDs := make([]int64, 0)
	for _, cardQuantities := range quantitiesByDeck {
		for cardID := range cardQuantities {
			allCardIDs = append(allCardIDs, cardID)
		}
	}

	colorIdentityByCardID := s.resolveCardColorIdentities(ctx, allCardIDs)
	for i := range decks {
		decks[i].Colors, decks[i].ColorsKnown = matchColorsForCardQuantities(quantitiesByDeck[decks[i].DeckID], colorIdentityByCardID)
	}
}

func matchColorsForCardQuantities(cardQuantities map[int64]int64, colorIdentityByCardID map[int64][]string) ([]string, bool) {
	if len(cardQuantities) == 0 {
		return nil, false
	}

	colorsSeen := make(map[string]struct{}, len(deckColorOrder))
	colorTotals := make(map[string]int64, len(deckColorOrder))
	resolvedAny := false
	for cardID, quantity := range cardQuantities {
		if quantity <= 0 {
			continue
		}
		colorIdentity, ok := colorIdentityByCardID[cardID]
		if !ok {
			continue
		}
		resolvedAny = true
		for _, color := range colorIdentity {
			colorsSeen[color] = struct{}{}
			colorTotals[color] += quantity
		}
	}

	if !resolvedAny {
		return nil, false
	}

	out := make([]string, 0, len(colorsSeen))
	for _, color := range deckColorOrder {
		if colorTotals[color] > deckColorSplashThreshold {
			out = append(out, color)
		}
	}

	if len(out) == 0 && len(colorsSeen) > 0 {
		for _, color := range deckColorOrder {
			if _, ok := colorsSeen[color]; ok {
				out = append(out, color)
			}
		}
	}

	return out, true
}

func (s *Server) resolveCardColorIdentities(ctx context.Context, cardIDs []int64) map[int64][]string {
	cardIDs = uniqueCardIDs(cardIDs)
	if len(cardIDs) == 0 {
		return map[int64][]string{}
	}

	resolved := make(map[int64][]string, len(cardIDs))

	localColors, err := s.fetchCardColorIdentitiesFromMTGARaw(ctx, cardIDs)
	if err != nil {
		logRequestError("local MTGA card color lookup failed: %v", err)
	}
	for cardID, colors := range localColors {
		resolved[cardID] = colors
	}

	unresolved := unresolvedCardIDs(cardIDs, resolved)
	if len(unresolved) > 0 {
		// Previews synced before color identity was stored can't answer.
		for cardID, preview := range s.storedCardPreviews(ctx, unresolved) {
			if preview.ColorIdentity != nil {
				resolved[cardID] = parseCachedColorIdentity(*preview.ColorIdentity)
			}
		}
		unresolved = unresolvedCardIDs(unresolved, resolved)
	}

	for cardID, colors := range s.fetchUnstoredCardColors(ctx, unresolved) {
		resolved[cardID] = colors
	}

	return resolved
}

func (s *Server) fetchCardColorIdentitiesFromMTGARaw(ctx context.Context, cardIDs []int64) (map[int64][]string, error) {
	out := make(map[int64][]string, len(cardIDs))
	cardIDs = uniqueCardIDs(cardIDs)
	if len(cardIDs) == 0 {
		return out, nil
	}

	rawDBPath := discoverMTGARawCardDBPath()
	if strings.TrimSpace(rawDBPath) == "" {
		return out, nil
	}

	rawDB, err := sql.Open("sqlite", rawDBPath)
	if err != nil {
		return nil, fmt.Errorf("open MTGA raw card db %q: %w", rawDBPath, err)
	}
	defer rawDB.Close()
	rawDB.SetMaxOpenConns(1)
	rawDB.SetMaxIdleConns(1)

	if err := rawDB.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("ping MTGA raw card db %q: %w", rawDBPath, err)
	}

	for start := 0; start < len(cardIDs); start += rawCardLookupBatchMax {
		end := min(start+rawCardLookupBatchMax, len(cardIDs))
		batch := cardIDs[start:end]

		placeholders := make([]string, 0, len(batch))
		args := make([]any, 0, len(batch))
		for _, cardID := range batch {
			placeholders = append(placeholders, "?")
			args = append(args, cardID)
		}

		query := fmt.Sprintf(`
			SELECT GrpId, COALESCE(ColorIdentity, '')
			FROM Cards
			WHERE GrpId IN (%s)
		`, strings.Join(placeholders, ","))

		rows, err := rawDB.QueryContext(ctx, query, args...)
		if err != nil {
			return nil, fmt.Errorf("query MTGA raw card colors: %w", err)
		}

		for rows.Next() {
			var cardID int64
			var rawColorIdentity string
			if err := rows.Scan(&cardID, &rawColorIdentity); err != nil {
				rows.Close()
				return nil, fmt.Errorf("scan MTGA raw card color row: %w", err)
			}
			out[cardID] = parseMTGARawColorIdentity(rawColorIdentity)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return nil, fmt.Errorf("iterate MTGA raw card color rows: %w", err)
		}
		rows.Close()
	}

	return out, nil
}

// fetchUnstoredCardColors asks Scryfall about cards no local source knows. The
// page waits for it, so it stores the cards it finds as previews, remembers the
// ones Scryfall doesn't have, and after a failure stops asking for a while.
func (s *Server) fetchUnstoredCardColors(ctx context.Context, cardIDs []int64) map[int64][]string {
	out := make(map[int64][]string)
	ask := make([]int64, 0, len(cardIDs))
	for _, cardID := range cardIDs {
		if !s.cardPreviewMissedRecently(fmt.Sprintf("id:%d", cardID)) {
			ask = append(ask, cardID)
		}
	}

	for start := 0; start < len(ask) && !s.cardColorsFailedRecently(); start += scryfallSearchBatchMax {
		batch := ask[start:min(start+scryfallSearchBatchMax, len(ask))]
		found, _, err := s.fetchCardPreviewsByArenaID(ctx, batch)
		if err != nil {
			logScryfallError("scryfall card color lookup failed: %v", err)
			// A page that was closed says nothing about Scryfall.
			if ctx.Err() == nil {
				s.recordCardColorFailure()
			}
		}

		previews := make([]db.CardPreview, 0, len(found))
		for _, cardID := range batch {
			preview, ok := found[cardID]
			if ok {
				previews = append(previews, preview)
			}
			if ok && preview.ColorIdentity != nil {
				out[cardID] = parseCachedColorIdentity(*preview.ColorIdentity)
			} else if err == nil {
				s.recordCardPreviewMiss(fmt.Sprintf("id:%d", cardID))
			}
		}
		if len(previews) > 0 {
			if err := s.store.UpsertCardPreviews(ctx, previews); err != nil {
				logRequestError("card color cache upsert failed: %v", err)
			}
		}
		if err != nil {
			break
		}
	}
	return out
}

func (s *Server) cardColorsFailedRecently() bool {
	s.cardPreviewMissMu.Lock()
	defer s.cardPreviewMissMu.Unlock()
	return time.Since(s.cardColorsFailedAt) < cardColorFailureRetryInterval
}

func (s *Server) recordCardColorFailure() {
	s.cardPreviewMissMu.Lock()
	defer s.cardPreviewMissMu.Unlock()
	s.cardColorsFailedAt = time.Now()
}

func parseMTGARawColorIdentity(raw string) []string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return make([]string, 0)
	}

	parts := strings.Split(raw, ",")
	colors := make([]string, 0, len(parts))
	for _, part := range parts {
		color, ok := mtgaRawColorMap[strings.TrimSpace(part)]
		if ok {
			colors = append(colors, color)
		}
	}
	return normalizeDeckColors(colors)
}

func normalizeDeckColors(colors []string) []string {
	if len(colors) == 0 {
		return make([]string, 0)
	}

	seen := make(map[string]struct{}, len(colors))
	for _, color := range colors {
		normalized := strings.ToUpper(strings.TrimSpace(color))
		if normalized == "" {
			continue
		}
		seen[normalized] = struct{}{}
	}

	out := make([]string, 0, len(seen))
	for _, color := range deckColorOrder {
		if _, ok := seen[color]; ok {
			out = append(out, color)
		}
	}
	return out
}
