package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

func TestSeventeenLandsFormat(t *testing.T) {
	cases := []struct {
		event     string
		expansion string
		eventType string
	}{
		{"PremierDraft_FRA_20260929", "FRA", "PremierDraft"},
		{"QuickDraft_HOB_20260820", "HOB", "QuickDraft"},
		{"TradDraft_FRA_20260929", "FRA", "TradDraft"},
		{"FIN_Quick_Draft", "FIN", "QuickDraft"},
		{"PickTwoDraft_FRA_20261001", "FRA", "PickTwoDraft"},
		{"CubeDraft_Power", "Cube - Powered", "PremierDraft"},
		{"CubeDraft_Powered_20261215", "Cube - Powered", "PremierDraft"},
		{"CubeDraft_PowerTraditional_20261215", "Cube - Powered", "TradDraft"},
		{"CubeDraft_PoweredTraditional", "Cube - Powered", "TradDraft"},
		// Formats without comparable draft ratings must not borrow another format's.
		{"BotDraft_FRA_20260929", "", ""},
		{"PremierSealed_FRA_20260929", "", ""},
		{"CubeDraft_20260929", "", ""},
		{"CubeDraft_Arena_20261215", "", ""},
		{"CubeDraft_Powered_PickTwo_20261215", "", ""},
		{"CubeDraft_Power_Qualifier", "", ""},
		{"Ladder", "", ""},
	}
	for _, tc := range cases {
		expansion, eventType, ok := seventeenLandsFormat(tc.event)
		if ok != (tc.eventType != "") || expansion != tc.expansion || eventType != tc.eventType {
			t.Errorf("%s: got (%q, %q, %v), want (%q, %q)", tc.event, expansion, eventType, ok, tc.expansion, tc.eventType)
		}
	}
}

func TestCubePrintingAliases(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.mtga")
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	if err := raw.Ping(); err != nil {
		t.Fatal(err)
	}
	t.Setenv(mtgaRawCardDBEnvVar, path)
	cards := []model.CardStat{{ArenaID: 95112}, {ArenaID: 11}, {ArenaID: 12}}
	if got := cubePrintingAliases(t.Context(), cards); len(got) != 0 {
		t.Fatalf("missing catalog tables returned %v", got)
	}
	_, err = raw.Exec(`
		CREATE TABLE Cards (GrpId INTEGER PRIMARY KEY, TitleId INTEGER, IsToken INTEGER DEFAULT 0,
			IsRebalanced INTEGER, LinkedFaceType INTEGER, AbilityIds TEXT, HiddenAbilityIds TEXT DEFAULT '',
			OldSchoolManaText TEXT DEFAULT '', Colors TEXT DEFAULT '', Types TEXT DEFAULT '',
			Subtypes TEXT DEFAULT '', Supertypes TEXT DEFAULT '', Power TEXT DEFAULT '', Toughness TEXT DEFAULT '');
		INSERT INTO Cards (GrpId,TitleId,IsRebalanced,LinkedFaceType,AbilityIds) VALUES
			(95112,32535,0,0,'blast'), (38203,32535,0,0,'blast'),
			(1,32535,1,0,'blast'), (2,32535,0,0,'different'), (3,32535,0,1,'blast'),
			(11,42,0,0,'same'), (12,42,0,0,'same'), (13,42,0,0,'same');`)
	if err != nil {
		t.Fatal(err)
	}
	if got := cubePrintingAliases(t.Context(), cards); !reflect.DeepEqual(got, map[int64]int64{38203: 95112}) {
		t.Fatalf("unexpected aliases: %v", got)
	}
}

func TestCardStatsCachesAndFallsBack(t *testing.T) {
	ctx := context.Background()
	database, err := db.Open(filepath.Join(t.TempDir(), "card-stats.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	store := db.NewStore(database)
	server := NewServer(store, "", nil)
	// Cleanups run last-in first-out: let background snapshot writes finish
	// before the database closes and its temp dir is removed.
	t.Cleanup(server.cardStatsWrites.Wait)

	requests := 0
	upstreamStatus := http.StatusOK
	var requestedURL string
	server.httpClient = &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		requestedURL = req.URL.String()
		body := `{"copyright":"x","data":[
			{"mtga_id":101,"seen_count":10,"avg_seen":3.5,"pick_count":4,"avg_pick":2.25,"game_count":300,"win_rate":0.55,"ever_drawn_game_count":100,"ever_drawn_win_rate":0.60,"drawn_improvement_win_rate":0.04},
			{"mtga_id":102,"seen_count":10,"avg_seen":null,"pick_count":1,"avg_pick":null,"game_count":5,"win_rate":null,"ever_drawn_game_count":300,"ever_drawn_win_rate":0.50,"drawn_improvement_win_rate":null},
			{"mtga_id":103,"seen_count":0,"avg_seen":null,"pick_count":0,"avg_pick":null,"game_count":0,"win_rate":null,"ever_drawn_game_count":0,"ever_drawn_win_rate":null,"drawn_improvement_win_rate":null}
		]}`
		if upstreamStatus != http.StatusOK {
			body = "unavailable"
		}
		return &http.Response{StatusCode: upstreamStatus, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header), Request: req}, nil
	})}
	handler := server.Handler()

	get := func(event string) (int, model.CardStatsResponse) {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(http.MethodGet, "/api/card-stats?event="+event, nil))
		var body model.CardStatsResponse
		if rec.Code == http.StatusOK {
			if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
				t.Fatalf("decode: %v: %s", err, rec.Body.String())
			}
		}
		return rec.Code, body
	}

	code, body := get("PremierDraft_FRA_20260929")
	if code != http.StatusOK || body.Status != model.CardStatsStatusOK || body.Stale {
		t.Fatalf("first load: %d %+v", code, body)
	}
	if !strings.Contains(requestedURL, "expansion=FRA") || !strings.Contains(requestedURL, "event_type=PremierDraft") {
		t.Fatalf("requested %s", requestedURL)
	}
	fraCards := body.Cards
	if len(fraCards) != 3 || fraCards[0].ArenaID != 101 || fraCards[0].ATA == nil || *fraCards[0].ATA != 2.25 {
		t.Fatalf("cards: %+v", fraCards)
	}
	// Withheld small-sample rates stay null rather than becoming 0%.
	if fraCards[1].ATA != nil || fraCards[1].GPWinRate != nil {
		t.Fatalf("null rates not preserved: %+v", fraCards[1])
	}
	// (0.60*100 + 0.50*300) / 400; the unrated card is excluded.
	if body.MeanGIHWinRate == nil || *body.MeanGIHWinRate < 0.5249 || *body.MeanGIHWinRate > 0.5251 {
		t.Fatalf("mean GIH WR: %v", body.MeanGIHWinRate)
	}

	if _, _ = get("PremierDraft_FRA_20260929"); requests != 1 {
		t.Fatalf("fresh snapshot refetched: %d requests", requests)
	}
	if code, body = get("BotDraft_FRA_20260929"); code != http.StatusOK || body.Status != model.CardStatsStatusUnsupported || requests != 1 {
		t.Fatalf("unsupported: %d %+v after %d requests", code, body, requests)
	}

	// An expired snapshot from an earlier run is refreshed; if 17Lands fails,
	// the old copy is served as stale and 17Lands is not retried immediately.
	upstreamStatus = http.StatusServiceUnavailable
	expired := time.Now().Add(-cardStatsTTL - time.Minute)
	if err := store.UpsertCardStatSnapshot(ctx, "FRA", "TradDraft", "", fraCards, expired); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		code, body = get("TradDraft_FRA_20260929")
		if code != http.StatusOK || !body.Stale || len(body.Cards) != 3 || requests != 2 {
			t.Fatalf("stale fallback: %d %+v after %d requests", code, body, requests)
		}
	}

	// Nothing cached and 17Lands down: an error, not an empty "ok".
	if code, _ = get("QuickDraft_HOB_20260820"); code != http.StatusBadGateway || requests != 3 {
		t.Fatalf("uncached failure: %d after %d requests", code, requests)
	}
}

func TestCardStatsFollowsSettings(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	dbPath := filepath.Join(dir, "card-stats.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := db.Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	store := db.NewStore(database)
	service, err := appstate.NewService(appstate.Options{Store: store, DBPath: dbPath, SupportDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	server := NewServer(store, "", service)
	t.Cleanup(server.cardStatsWrites.Wait)

	var requested []string
	server.httpClient = &http.Client{Transport: roundTripperFunc(func(req *http.Request) (*http.Response, error) {
		requested = append(requested, req.URL.RawQuery)
		body := `{"data":[{"mtga_id":101,"ever_drawn_game_count":100,"ever_drawn_win_rate":0.60}]}`
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header), Request: req}, nil
	})}
	handler := server.Handler()

	get := func(event string) model.CardStatsResponse {
		t.Helper()
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, localRequest(http.MethodGet, "/api/card-stats?event="+event, nil))
		var body model.CardStatsResponse
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", event, rec.Code, rec.Body.String())
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
			t.Fatalf("decode: %v: %s", err, rec.Body.String())
		}
		return body
	}

	config := service.Config()
	config.SeventeenLandsUserGroup = "top"
	config.SeventeenLandsFormat = "PremierDraft"
	if _, err := service.UpdateConfig(config); err != nil {
		t.Fatal(err)
	}

	body := get("QuickDraft_FRA_20261001")
	if body.Format != "PremierDraft" || body.UserGroup != "top" || len(body.Cards) != 1 {
		t.Fatalf("configured ratings: %+v", body)
	}
	if len(requested) != 1 || !strings.Contains(requested[0], "event_type=PremierDraft") || !strings.Contains(requested[0], "user_group=top") {
		t.Fatalf("requested %v", requested)
	}
	if !strings.Contains(body.SourceURL, "format=PremierDraft") || !strings.Contains(body.SourceURL, "user_group=top") {
		t.Fatalf("source URL %s", body.SourceURL)
	}
	// The format override never extends ratings to events 17Lands doesn't rate.
	if body := get("PremierSealed_FRA_20260929"); body.Status != model.CardStatsStatusUnsupported || len(requested) != 1 {
		t.Fatalf("sealed with format override: %+v after %v", body, requested)
	}

	// Quick Draft has no player groups on 17Lands; fall back to all players
	// rather than serving a set of zero-game ratings.
	config.SeventeenLandsFormat = ""
	if _, err := service.UpdateConfig(config); err != nil {
		t.Fatal(err)
	}
	body = get("QuickDraft_FRA_20261001")
	if body.Format != "QuickDraft" || body.UserGroup != "" || len(requested) != 2 || strings.Contains(requested[1], "user_group") {
		t.Fatalf("quick draft with top players: %+v after %v", body, requested)
	}

	// Each player group is its own snapshot: switching back to all players
	// fetches once more instead of serving the top-player ratings.
	config.SeventeenLandsUserGroup = ""
	if _, err := service.UpdateConfig(config); err != nil {
		t.Fatal(err)
	}
	body = get("PremierDraft_FRA_20260929")
	if body.Format != "PremierDraft" || body.UserGroup != "" || strings.Contains(body.SourceURL, "user_group") {
		t.Fatalf("default ratings: %+v", body)
	}
	if len(requested) != 3 || strings.Contains(requested[2], "user_group") {
		t.Fatalf("requested %v", requested)
	}

	// Arena's two names for Powered Cube share a snapshot. The API and
	// source link both need the full 17Lands expansion, including spaces.
	requested = nil
	body = get("CubeDraft_Power")
	if body.Status != model.CardStatsStatusOK || len(body.Cards) != 1 || body.Cards[0].ArenaID != 101 ||
		body.SourceURL != "https://www.17lands.com/card_data?expansion=Cube+-+Powered&format=PremierDraft" {
		t.Fatalf("powered cube ratings: %+v", body)
	}
	get("CubeDraft_Powered_20261215")
	if len(requested) != 1 || requested[0] != "event_type=PremierDraft&expansion=Cube+-+Powered&time_period=ALL_TIME" {
		t.Fatalf("powered cube requests: %v", requested)
	}
	if body := get("CubeDraft_PowerTraditional"); body.Format != "TradDraft" || len(requested) != 2 {
		t.Fatalf("traditional cube ratings: %+v after %v", body, requested)
	}
}
