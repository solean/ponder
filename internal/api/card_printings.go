package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/solean/ponder/internal/model"
	"github.com/solean/ponder/internal/version"
)

const (
	scryfallArenaCardURL = "https://api.scryfall.com/cards/arena"
	// Scryfall updates prices once a day.
	cardPrintingsTTL = 12 * time.Hour
	// After a failed lookup, Scryfall is not asked about the card again for a
	// while; a cached copy is served meanwhile if there is one.
	cardPrintingsRetryAfter = 2 * time.Minute
	// Pages hold 175 printings and each costs a rate-limited request, so a
	// basic land's thousand-odd printings stop at the newest few hundred.
	cardPrintingsMaxPages = 3
)

var errCardNotOnScryfall = errors.New("card not found on Scryfall")

type cardPrintingsEntry struct {
	printings *model.CardPrintings
	fetchedAt time.Time
	retryAt   time.Time
}

type scryfallPrinting struct {
	ID              string             `json:"id"`
	Name            string             `json:"name"`
	Set             string             `json:"set"`
	SetName         string             `json:"set_name"`
	CollectorNumber string             `json:"collector_number"`
	ReleasedAt      string             `json:"released_at"`
	Rarity          string             `json:"rarity"`
	Lang            string             `json:"lang"`
	Games           []string           `json:"games"`
	Finishes        []string           `json:"finishes"`
	Promo           bool               `json:"promo"`
	FullArt         bool               `json:"full_art"`
	BorderColor     string             `json:"border_color"`
	FrameEffects    []string           `json:"frame_effects"`
	ArenaID         int64              `json:"arena_id"`
	ScryfallURI     string             `json:"scryfall_uri"`
	PrintsSearchURI string             `json:"prints_search_uri"`
	ImageURIs       *scryfallImageURIs `json:"image_uris"`
	CardFaces       []struct {
		ImageURIs *scryfallImageURIs `json:"image_uris"`
	} `json:"card_faces"`
	Prices struct {
		USD       *string `json:"usd"`
		USDFoil   *string `json:"usd_foil"`
		USDEtched *string `json:"usd_etched"`
		EUR       *string `json:"eur"`
		EURFoil   *string `json:"eur_foil"`
		Tix       *string `json:"tix"`
	} `json:"prices"`
	PurchaseURIs struct {
		TCGPlayer string `json:"tcgplayer"`
	} `json:"purchase_uris"`
}

func (p scryfallPrinting) toModel() model.CardPrinting {
	text := func(value *string) string {
		if value == nil {
			return ""
		}
		return strings.TrimSpace(*value)
	}
	image := ""
	if p.ImageURIs != nil {
		image = p.ImageURIs.Normal
	} else if len(p.CardFaces) > 0 && p.CardFaces[0].ImageURIs != nil {
		// Double-faced cards keep their images on each face.
		image = p.CardFaces[0].ImageURIs.Normal
	}
	nonNil := func(values []string) []string {
		if values == nil {
			return []string{}
		}
		return values
	}
	return model.CardPrinting{
		ScryfallID:      p.ID,
		Name:            p.Name,
		SetCode:         p.Set,
		SetName:         p.SetName,
		CollectorNumber: p.CollectorNumber,
		ReleasedAt:      p.ReleasedAt,
		Rarity:          p.Rarity,
		Lang:            p.Lang,
		Games:           nonNil(p.Games),
		Finishes:        nonNil(p.Finishes),
		Promo:           p.Promo,
		FullArt:         p.FullArt,
		BorderColor:     p.BorderColor,
		FrameEffects:    nonNil(p.FrameEffects),
		ArenaID:         p.ArenaID,
		ImageURL:        image,
		ScryfallURL:     p.ScryfallURI,
		PurchaseURL:     p.PurchaseURIs.TCGPlayer,
		Prices: model.CardPrices{
			USD:       text(p.Prices.USD),
			USDFoil:   text(p.Prices.USDFoil),
			USDEtched: text(p.Prices.USDEtched),
			EUR:       text(p.Prices.EUR),
			EURFoil:   text(p.Prices.EURFoil),
			Tix:       text(p.Prices.Tix),
		},
	}
}

// handleCardPrintings lists every printing of a card with Scryfall's prices.
func (s *Server) handleCardPrintings(w http.ResponseWriter, r *http.Request, cardID int64) {
	out, err := s.resolveCardPrintings(r.Context(), cardID)
	switch {
	case errors.Is(err, errCardNotOnScryfall):
		writeError(w, http.StatusNotFound, "Scryfall has no printings of this card")
	case err != nil:
		writeBadGateway(w, "Couldn’t reach Scryfall for printings and prices", err)
	default:
		writeJSON(w, http.StatusOK, out)
	}
}

// resolveCardPrintings serves a cached copy while it is fresh, then asks
// Scryfall again. A failed refresh falls back to the cached copy.
func (s *Server) resolveCardPrintings(ctx context.Context, cardID int64) (*model.CardPrintings, error) {
	now := time.Now()
	s.cardPrintingsMu.Lock()
	entry := s.cardPrintings[cardID]
	s.cardPrintingsMu.Unlock()
	if entry != nil && entry.printings != nil && now.Sub(entry.fetchedAt) < cardPrintingsTTL {
		return entry.printings, nil
	}
	if entry != nil && now.Before(entry.retryAt) {
		if entry.printings != nil {
			return entry.printings, nil
		}
		return nil, fmt.Errorf("%w until %s", errScryfallCooldown, entry.retryAt.Format(time.RFC3339))
	}

	name := strings.TrimSpace(s.resolveCardNames(ctx, []int64{cardID})[cardID])
	printings, err := s.fetchCardPrintings(ctx, cardID, name)

	s.cardPrintingsMu.Lock()
	defer s.cardPrintingsMu.Unlock()
	if s.cardPrintings == nil {
		s.cardPrintings = make(map[int64]*cardPrintingsEntry)
	}
	if err != nil {
		// A dropped request says nothing about Scryfall, so it must not delay
		// the next one.
		if errors.Is(err, errCardNotOnScryfall) || ctx.Err() != nil {
			return nil, err
		}
		next := &cardPrintingsEntry{retryAt: now.Add(cardPrintingsRetryAfter)}
		if entry != nil {
			next.printings, next.fetchedAt = entry.printings, entry.fetchedAt
		}
		s.cardPrintings[cardID] = next
		if next.printings != nil {
			return next.printings, nil
		}
		return nil, err
	}
	s.cardPrintings[cardID] = &cardPrintingsEntry{printings: printings, fetchedAt: now}
	return printings, nil
}

// fetchCardPrintings finds the card by Arena ID and follows its prints
// search, which covers every printing of the same Oracle card. A card
// Scryfall doesn't know by Arena ID falls back to an exact-name search.
func (s *Server) fetchCardPrintings(ctx context.Context, cardID int64, name string) (*model.CardPrintings, error) {
	searchURL := ""
	card, err := s.fetchScryfallArenaCard(ctx, cardID)
	if err != nil {
		return nil, err
	}
	if card != nil {
		searchURL = card.PrintsSearchURI
		if name == "" {
			name = card.Name
		}
	}
	if searchURL == "" {
		if name == "" {
			return nil, errCardNotOnScryfall
		}
		query := url.Values{
			"q":      {fmt.Sprintf("!%q", name)},
			"unique": {"prints"},
			"order":  {"released"},
			"dir":    {"desc"},
		}
		searchURL = scryfallSearchURL + "?" + query.Encode()
	}

	out := &model.CardPrintings{CardName: name, Printings: []model.CardPrinting{}, FetchedAt: time.Now().UTC().Format(time.RFC3339)}
	next := searchURL
	for page := 0; next != ""; page++ {
		if page == cardPrintingsMaxPages {
			out.Truncated = true
			break
		}
		var decoded struct {
			Data       []scryfallPrinting `json:"data"`
			TotalCards int                `json:"total_cards"`
			HasMore    bool               `json:"has_more"`
			NextPage   string             `json:"next_page"`
		}
		found, err := s.getScryfallJSON(ctx, next, &decoded)
		if err != nil {
			return nil, fmt.Errorf("scryfall printings search: %w", err)
		}
		if !found {
			break
		}
		if page == 0 {
			out.TotalPrintings = decoded.TotalCards
		}
		for _, printing := range decoded.Data {
			out.Printings = append(out.Printings, printing.toModel())
		}
		next = ""
		if decoded.HasMore {
			next = decoded.NextPage
		}
	}
	if len(out.Printings) == 0 {
		return nil, errCardNotOnScryfall
	}
	if out.TotalPrintings < len(out.Printings) {
		out.TotalPrintings = len(out.Printings)
	}
	return out, nil
}

// fetchScryfallArenaCard returns nil, nil when Scryfall has no card with
// this Arena ID.
func (s *Server) fetchScryfallArenaCard(ctx context.Context, cardID int64) (*scryfallPrinting, error) {
	if cardID <= 0 {
		return nil, nil
	}
	var card scryfallPrinting
	found, err := s.getScryfallJSON(ctx, fmt.Sprintf("%s/%d", scryfallArenaCardURL, cardID), &card)
	if err != nil {
		return nil, fmt.Errorf("scryfall arena card lookup: %w", err)
	}
	if !found {
		return nil, nil
	}
	return &card, nil
}

// getScryfallJSON decodes a Scryfall response into out, reporting a 404 as
// not found rather than an error.
func (s *Server) getScryfallJSON(ctx context.Context, requestURL string, out any) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, requestURL, nil)
	if err != nil {
		return false, fmt.Errorf("build scryfall request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", version.UserAgent("local tracker"))

	res, err := s.doScryfallRequest(req)
	if err != nil {
		return false, err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return false, nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 1024))
		return false, fmt.Errorf("scryfall status %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}
	if err := json.NewDecoder(res.Body).Decode(out); err != nil {
		return false, fmt.Errorf("decode scryfall response: %w", err)
	}
	return true, nil
}
