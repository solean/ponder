package db

import (
	"context"
	"fmt"

	"github.com/solean/ponder/internal/model"
)

// attachOpeningLibraries sets the library left after each game's kept hand. The
// deck is the one Arena reported for that game. Without a report, game 1 uses
// the match's deck version; later games may have been sideboarded, so they stay
// unknown.
func (s *Store) attachOpeningLibraries(
	ctx context.Context,
	matchID int64,
	snapshots map[int64]*matchGameDeckSnapshot,
	games []model.GameRow,
) error {
	decks := make(map[int64]map[int64]matchGameDeckCard, len(games))
	cardIDs := make([]int64, 0)
	for _, game := range games {
		if keptOpeningHand(game.OpeningHands) == nil {
			continue
		}
		var deck map[int64]matchGameDeckCard
		if snapshot := snapshots[game.GameNumber]; snapshot != nil {
			deck = snapshot.Main
		} else if game.GameNumber == 1 {
			var err error
			if deck, err = s.matchDeckVersionMain(ctx, matchID); err != nil {
				return err
			}
		}
		if len(deck) == 0 {
			continue
		}
		decks[game.GameNumber] = deck
		for cardID := range deck {
			cardIDs = append(cardIDs, cardID)
		}
		for _, hand := range game.OpeningHands {
			for _, card := range hand.Cards {
				cardIDs = append(cardIDs, card.CardID)
			}
		}
	}
	if len(decks) == 0 {
		return nil
	}

	landByCard, err := s.loadLandKnowledge(ctx, cardIDs)
	if err != nil {
		return err
	}
	for index := range games {
		if deck, ok := decks[games[index].GameNumber]; ok {
			games[index].OpeningLibrary = openingLibrary(deck, *keptOpeningHand(games[index].OpeningHands), landByCard)
		}
	}
	return nil
}

func keptOpeningHand(hands []model.OpeningHandRow) *model.OpeningHandRow {
	for index := range hands {
		if hands[index].Decision == "keep" {
			return &hands[index]
		}
	}
	return nil
}

// openingLibrary removes every card offered in the kept hand from the deck. It
// returns nil when a card's type is unknown or the hand and deck don't add up,
// because a partial count would skew the land rate.
func openingLibrary(
	deck map[int64]matchGameDeckCard,
	hand model.OpeningHandRow,
	landByCard map[int64]bool,
) *model.GameOpeningLibrary {
	isLand := func(cardID int64, name string) (land, known bool) {
		if land, known = landByCard[cardID]; known {
			return land, true
		}
		return true, isBasicLandName(name)
	}

	var library model.GameOpeningLibrary
	for cardID, card := range deck {
		land, known := isLand(cardID, card.CardName)
		if !known {
			return nil
		}
		library.Cards += card.Quantity
		if land {
			library.Lands += card.Quantity
		}
	}
	var offered int64
	for _, card := range hand.Cards {
		land, known := isLand(card.CardID, card.CardName)
		if !known {
			return nil
		}
		offered += card.Quantity
		if land {
			library.Lands -= card.Quantity
		}
	}
	library.Cards -= offered
	if offered == 0 || offered != hand.OfferedHandSize ||
		library.Cards <= 0 || library.Lands < 0 || library.Lands > library.Cards {
		return nil
	}
	return &library
}

// matchDeckVersionMain returns the main deck of the version the match used.
func (s *Store) matchDeckVersionMain(ctx context.Context, matchID int64) (map[int64]matchGameDeckCard, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT c.card_id, c.quantity, COALESCE(cc.name, '')
		FROM deck_version_cards c
		LEFT JOIN card_catalog cc ON cc.arena_id = c.card_id
		WHERE c.section = ? AND c.quantity > 0 AND c.deck_version_id = (
			SELECT deck_version_id
			FROM match_decks
			WHERE match_id = ?
			ORDER BY id ASC
			LIMIT 1
		)
	`, gameDeckSectionMain, matchID)
	if err != nil {
		return nil, fmt.Errorf("list match deck version cards: %w", err)
	}
	defer rows.Close()

	main := make(map[int64]matchGameDeckCard)
	for rows.Next() {
		var cardID int64
		var card matchGameDeckCard
		if err := rows.Scan(&cardID, &card.Quantity, &card.CardName); err != nil {
			return nil, fmt.Errorf("scan match deck version card: %w", err)
		}
		main[cardID] = card
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate match deck version cards: %w", err)
	}
	return main, nil
}

// ListMatchDeckCardIDs returns the distinct main deck cards of a match across
// its games, so callers can resolve their type lines. Cards that were never
// drawn have no other reason to be looked up.
func (s *Store) ListMatchDeckCardIDs(ctx context.Context, matchID int64) ([]int64, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT dvc.card_id
		FROM match_decks md
		JOIN deck_version_cards dvc ON dvc.deck_version_id = md.deck_version_id
		WHERE md.match_id = ? AND dvc.section = ?
		UNION
		SELECT sc.card_id
		FROM match_game_deck_snapshots ds
		JOIN match_game_deck_snapshot_cards sc ON sc.snapshot_id = ds.id
		WHERE ds.match_id = ? AND sc.section = ?
	`, matchID, gameDeckSectionMain, matchID, gameDeckSectionMain)
	if err != nil {
		return nil, fmt.Errorf("list match deck cards: %w", err)
	}
	defer rows.Close()

	cardIDs := make([]int64, 0)
	for rows.Next() {
		var cardID int64
		if err := rows.Scan(&cardID); err != nil {
			return nil, fmt.Errorf("scan match deck card: %w", err)
		}
		cardIDs = append(cardIDs, cardID)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate match deck cards: %w", err)
	}
	return cardIDs, nil
}
