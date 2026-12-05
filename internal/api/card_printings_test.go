package api

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/model"
)

// stubScryfall answers each request with the body for its path, or 404.
func stubScryfall(server *Server, bodies map[string]string) *[]string {
	var seen []string
	server.httpClient = &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		key := req.URL.Path
		if req.URL.RawQuery != "" {
			key += "?" + req.URL.RawQuery
		}
		seen = append(seen, key)
		body, ok := bodies[req.URL.Path]
		status := http.StatusOK
		if !ok {
			status, body = http.StatusNotFound, `{"object":"error","code":"not_found"}`
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: req}, nil
	})}
	return &seen
}

func TestCardPrintingsFollowsPrintsSearchAcrossPages(t *testing.T) {
	server, store, _ := newCardNameTestServer(t, func() (int, string) { return http.StatusNotFound, "" })
	if err := store.UpsertCardNames(context.Background(), map[int64]string{100: "Delver of Secrets"}); err != nil {
		t.Fatal(err)
	}
	seen := stubScryfall(server, map[string]string{
		"/cards/arena/100": `{"name":"Delver of Secrets // Insectile Aberration","prints_search_uri":"https://api.scryfall.com/prints/page1"}`,
		"/prints/page1": `{"total_cards":2,"has_more":true,"next_page":"https://api.scryfall.com/prints/page2","data":[
			{"id":"a","name":"Delver of Secrets // Insectile Aberration","set":"inr","set_name":"Innistrad Remastered","collector_number":"57","released_at":"2025-01-24","rarity":"common","games":["paper","arena"],"finishes":["nonfoil","foil"],"arena_id":100,
			 "card_faces":[{"image_uris":{"normal":"https://img/front.jpg"}},{"image_uris":{"normal":"https://img/back.jpg"}}],
			 "prices":{"usd":"0.25","usd_foil":"1.10","eur":null,"tix":"0.02"}}]}`,
		"/prints/page2": `{"total_cards":2,"has_more":false,"data":[
			{"id":"b","name":"Delver of Secrets // Insectile Aberration","set":"isd","set_name":"Innistrad","collector_number":"51","released_at":"2011-09-30","rarity":"common","games":["paper"],"finishes":["nonfoil"],
			 "image_uris":{"normal":"https://img/isd.jpg"},"prices":{"usd":"0.50"}}]}`,
	})

	var out model.CardPrintings
	if code := getCardJSON(t, server, "/api/cards/100/printings", &out); code != http.StatusOK {
		t.Fatalf("status = %d", code)
	}
	if out.CardName != "Delver of Secrets" || out.TotalPrintings != 2 || out.Truncated || len(out.Printings) != 2 {
		t.Fatalf("printings = %+v", out)
	}
	first := out.Printings[0]
	if first.ImageURL != "https://img/front.jpg" || first.ArenaID != 100 || first.Prices.USD != "0.25" || first.Prices.USDFoil != "1.10" || first.Prices.EUR != "" {
		t.Fatalf("first printing = %+v, want the front face image and Scryfall's prices", first)
	}
	if out.Printings[1].SetName != "Innistrad" || out.Printings[1].FrameEffects == nil {
		t.Fatalf("second printing = %+v", out.Printings[1])
	}

	// A second request within the cache window doesn't ask Scryfall again.
	requests := len(*seen)
	if code := getCardJSON(t, server, "/api/cards/100/printings", &out); code != http.StatusOK || len(*seen) != requests {
		t.Fatalf("cached request: status %d, Scryfall requests %d → %d", code, requests, len(*seen))
	}
}

func TestCardPrintingsFallsBackToExactNameSearch(t *testing.T) {
	server, store, _ := newCardNameTestServer(t, func() (int, string) { return http.StatusNotFound, "" })
	if err := store.UpsertCardNames(context.Background(), map[int64]string{200: "Llanowar Elves"}); err != nil {
		t.Fatal(err)
	}
	seen := stubScryfall(server, map[string]string{
		"/cards/search": `{"total_cards":1,"has_more":false,"data":[{"id":"c","name":"Llanowar Elves","set":"fdn","set_name":"Foundations","prices":{}}]}`,
	})

	var out model.CardPrintings
	if code := getCardJSON(t, server, "/api/cards/200/printings", &out); code != http.StatusOK {
		t.Fatalf("status = %d", code)
	}
	if len(out.Printings) != 1 || out.Printings[0].SetCode != "fdn" {
		t.Fatalf("printings = %+v", out)
	}
	last := (*seen)[len(*seen)-1]
	if !strings.Contains(last, "unique=prints") || !strings.Contains(last, "q=%21%22Llanowar+Elves%22") {
		t.Fatalf("search request = %q, want an exact-name prints search", last)
	}
}

func TestCardPrintingsUnknownCardIsNotFound(t *testing.T) {
	server, _, _ := newCardNameTestServer(t, func() (int, string) { return http.StatusNotFound, "" })
	stubScryfall(server, map[string]string{})

	var ignored any
	if code := getCardJSON(t, server, "/api/cards/300/printings", &ignored); code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404 for a card Scryfall doesn't know", code)
	}
	if code := getCardJSON(t, server, "/api/cards/300/other", &ignored); code != http.StatusNotFound {
		t.Fatalf("unknown subpath status = %d, want 404", code)
	}
}

func TestCardPrintingsServesCachedCopyWhenScryfallFails(t *testing.T) {
	server, _, _ := newCardNameTestServer(t, func() (int, string) { return http.StatusNotFound, "" })
	cached := &model.CardPrintings{CardName: "Opt", Printings: []model.CardPrinting{{SetCode: "xln"}}}
	server.cardPrintings = map[int64]*cardPrintingsEntry{400: {printings: cached}} // stale: zero fetchedAt
	server.httpClient = &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusInternalServerError, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("down")), Request: req}, nil
	})}

	var out model.CardPrintings
	if code := getCardJSON(t, server, "/api/cards/400/printings", &out); code != http.StatusOK || out.CardName != "Opt" {
		t.Fatalf("status %d, printings %+v; want the stale cached copy", code, out)
	}

	server.cardPrintings = nil
	var ignored any
	if code := getCardJSON(t, server, "/api/cards/401/printings", &ignored); code != http.StatusBadGateway {
		t.Fatalf("status = %d, want 502 with nothing cached", code)
	}
}
