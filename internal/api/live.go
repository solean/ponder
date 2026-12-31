package api

import (
	"database/sql"
	"errors"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/solean/ponder/internal/model"
)

// projectLiveDeck adds remaining-library counts to a decklist and totals them.
// Face-down cards outside the library lower only the total, because nothing
// says which card they are. The per-card counts can then add up to more.
func projectLiveDeck(
	cards []model.DeckCardRow,
	knownOutsideLibrary map[int64]int64,
	stateAvailable bool,
) ([]model.LiveDeckCardRow, int64, *int64) {
	deck := make([]model.LiveDeckCardRow, 0, len(cards))
	var deckTotal, libraryCount int64
	for _, card := range cards {
		if (card.Section != "main" && card.Section != "sideboard") || card.Quantity <= 0 {
			continue
		}
		row := model.LiveDeckCardRow{
			Section:  card.Section,
			CardID:   card.CardID,
			Quantity: card.Quantity,
			CardName: card.CardName,
		}
		if card.Section == "main" {
			deckTotal += card.Quantity
			if stateAvailable {
				remaining := max(int64(0), card.Quantity-knownOutsideLibrary[card.CardID])
				row.Remaining = &remaining
				libraryCount += remaining
			}
		}
		deck = append(deck, row)
	}
	sort.SliceStable(deck, func(i, j int) bool {
		left := strings.ToLower(strings.TrimSpace(deck[i].CardName))
		right := strings.ToLower(strings.TrimSpace(deck[j].CardName))
		if left != right {
			return left < right
		}
		return deck[i].CardID < deck[j].CardID
	})
	if !stateAvailable || deckTotal == 0 {
		return deck, deckTotal, nil
	}
	libraryCount = max(int64(0), libraryCount-knownOutsideLibrary[model.FaceDownCardID])
	return deck, deckTotal, &libraryCount
}

type liveResponse struct {
	Live            *model.LiveMatch `json:"live"`
	HistoryRevision uint64           `json:"historyRevision,omitempty"`
}

// handleLive returns the match currently in progress with the current
// submitted deck, per-card remaining-library counts, and opponent public
// reveals. Responds {"live": null} when nothing is being played.
func (s *Server) handleLive(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/live" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	var out liveResponse
	if s.appState != nil && r.URL.Query().Get("view") == "titlebar" {
		out.HistoryRevision = s.appState.LiveHistoryRevision()
	}
	ctx := r.Context()
	id, ok, err := s.store.GetLiveMatchID(ctx)
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}
	if !ok {
		writeJSON(w, http.StatusOK, out)
		return
	}

	match, opponentCards, err := s.store.GetMatchOverview(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		writeJSON(w, http.StatusOK, out)
		return
	}
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}

	s.enrichOpponentObservedCardNames(ctx, opponentCards)
	matchRows := []model.MatchRow{match}
	s.enrichMatchDeckColors(ctx, matchRows)

	if opponentCards == nil {
		opponentCards = []model.OpponentObservedCardRow{}
	}

	game, arenaTurn, err := s.store.GetLiveProgress(ctx, id)
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}
	gameForState := game
	if gameForState <= 0 {
		gameForState = 1
	}

	deckCards, submitted, err := s.store.ListMatchGameDeckCards(ctx, id, gameForState)
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}
	deckSource := "submitted"
	if !submitted {
		deckSource = "unavailable"
		if match.DeckID != nil && *match.DeckID > 0 {
			deckCards, err = s.store.ListDeckCards(ctx, *match.DeckID)
			if err != nil {
				writeInternalError(w, "load the live match", err)
				return
			}
			deckSource = "linked"
		}
	}
	if deckCards == nil {
		deckCards = []model.DeckCardRow{}
	}
	s.enrichDeckCardNames(ctx, deckCards)

	knownOutsideLibrary, stateAvailable, err := s.store.GetLiveKnownSelfCardCounts(ctx, id, gameForState)
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}
	deck, deckTotal, libraryCount := projectLiveDeck(deckCards, knownOutsideLibrary, stateAvailable)

	objects, pool, manaAvailable, poolKnown, err := s.store.GetLiveManaState(ctx, id, gameForState)
	if err != nil {
		writeInternalError(w, "load the live match", err)
		return
	}
	var mana *model.LiveMana
	if manaAvailable {
		mana = projectLiveMana(objects, pool, poolKnown, liveManaAbilities(ctx, objects))
	}

	out.Live = &model.LiveMatch{
		Mana:                  mana,
		Match:                 matchRows[0],
		OpponentObservedCards: opponentCards,
		Deck:                  deck,
		DeckTotal:             deckTotal,
		LibraryCount:          libraryCount,
		DeckSource:            deckSource,
		GameNumber:            game,
		TurnNumber:            model.ArenaTurnToFullTurn(arenaTurn),
	}
	writeJSON(w, http.StatusOK, out)
}

// handleLiveDraft returns the pack Arena is showing in a draft in progress.
// Responds {"draft": null} when no draft is being played.
func (s *Server) handleLiveDraft(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	ctx := r.Context()
	draft, err := s.store.GetLiveDraft(ctx, time.Now())
	if err != nil {
		writeInternalError(w, "load the live draft", err)
		return
	}
	if draft == nil {
		writeJSON(w, http.StatusOK, map[string]any{"draft": nil})
		return
	}

	cardIDs := make([]int64, 0, len(draft.Pack))
	for _, card := range draft.Pack {
		cardIDs = append(cardIDs, card.CardID)
	}
	names := s.resolveCardNames(ctx, cardIDs)
	for i := range draft.Pack {
		draft.Pack[i].CardName = names[draft.Pack[i].CardID]
	}
	draft.DisplayPack = draftDisplayPack(ctx, draft.Pack)
	draft.DeckView = string(s.liveArenaDeckView())
	writeJSON(w, http.StatusOK, map[string]any{"draft": draft})
}
