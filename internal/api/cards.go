package api

import (
	"log"
	"net/http"
	"strconv"
	"strings"

	"github.com/solean/ponder/internal/model"
)

// handleCardIndex lists every card name in the player's decks, for the
// command palette's card search. Names missing from the local catalog are
// resolved first, so a card is findable even before its deck is opened.
func (s *Server) handleCardIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/cards" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	unnamed, err := s.store.ListUnnamedDeckCardIDs(r.Context())
	if err != nil {
		log.Printf("unnamed deck card lookup failed: %v", err)
	} else if len(unnamed) > 0 {
		// Resolving caches the names, and remembers misses so they aren't
		// asked about on every request.
		s.resolveCardNames(r.Context(), unnamed)
	}

	entries, err := s.store.ListDeckCardIndex(r.Context())
	if err != nil {
		writeInternalError(w, "load cards", err)
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

// handleCardDetail lists every deck that has run a card. Printings that share
// the card's name count as the same card. /api/cards/:id/printings lists the
// card's printings and prices instead.
func (s *Server) handleCardDetail(w http.ResponseWriter, r *http.Request) {
	const prefix = "/api/cards/"
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, prefix), "/"), "/")
	if parts[0] == "" || len(parts) > 2 || (len(parts) == 2 && parts[1] != "printings") {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	cardID, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || cardID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid card id")
		return
	}
	if len(parts) == 2 {
		s.handleCardPrintings(w, r, cardID)
		return
	}

	out := model.CardDetail{CardID: cardID, CardIDs: []int64{cardID}}
	if name := strings.TrimSpace(s.resolveCardNames(r.Context(), []int64{cardID})[cardID]); name != "" {
		out.CardName = name
		printings, err := s.store.CardIDsByName(r.Context(), name)
		if err != nil {
			writeInternalError(w, "load this card", err)
			return
		}
		out.CardIDs = uniqueCardIDs(append([]int64{cardID}, printings...))
	}

	out.Decks, err = s.store.ListCardDeckUsage(r.Context(), out.CardIDs)
	if err != nil {
		writeInternalError(w, "load this card", err)
		return
	}
	out.DeckCardIDs, err = s.store.ListDeckCardIDsAmong(r.Context(), out.CardIDs)
	if err != nil {
		writeInternalError(w, "load this card", err)
		return
	}
	s.enrichCardDeckColors(r, out.Decks)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) enrichCardDeckColors(r *http.Request, decks []model.CardDeckUsage) {
	if len(decks) == 0 {
		return
	}
	summaries := make([]model.DeckSummaryRow, len(decks))
	for i := range decks {
		summaries[i].DeckID = decks[i].DeckID
	}
	s.enrichDeckSummaryColors(r.Context(), summaries)
	for i := range decks {
		decks[i].ColorsKnown = summaries[i].ColorsKnown
		if summaries[i].Colors != nil {
			decks[i].Colors = summaries[i].Colors
		}
	}
}
