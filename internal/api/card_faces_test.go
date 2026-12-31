package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

// writeArenaCardFacesDB writes the columns of Arena's card database that link
// faces, one row per {GrpId, LinkedFaceType, LinkedFaceGrpIds}.
func writeArenaCardFacesDB(t *testing.T, path string, rows [][3]any) {
	t.Helper()
	raw, err := sql.Open("sqlite", path)
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	if _, err := raw.Exec(`CREATE TABLE Cards (GrpId INTEGER PRIMARY KEY, LinkedFaceType INTEGER, LinkedFaceGrpIds TEXT)`); err != nil {
		t.Fatal(err)
	}
	for _, row := range rows {
		if _, err := raw.Exec(`INSERT INTO Cards VALUES (?, ?, ?)`, row[0], row[1], row[2]); err != nil {
			t.Fatal(err)
		}
	}
}

func TestReadArenaCardFacesMapsOnlyAlternateFaces(t *testing.T) {
	path := filepath.Join(t.TempDir(), "cards.mtga")
	writeArenaCardFacesDB(t, path, [][3]any{
		{100, 0, ""},                     // ordinary card
		{201, 2, "202"}, {202, 1, "201"}, // transforming card and its back
		{301, 8, "302"}, {302, 7, "301"}, // adventure card and its adventure
		{401, 18, "402"}, {402, 17, "401"}, // omen card and its omen
		{501, 16, "502,503"}, {502, 15, "501"}, // room and its halves
		{503, 15, "501"},                 //
		{601, 4, "603"}, {602, 4, "603"}, // meld parts
		{603, 3, "601,602"},                // melded card: two cards, not one
		{701, 19, "702"}, {702, 20, "701"}, // prepared card and its copied spell
		{801, 7, "802,803"}, {804, 7, "not-a-id"}, // links this code can't read
	})
	got, err := readArenaCardFaces(context.Background(), path)
	if err != nil {
		t.Fatalf("readArenaCardFaces: %v", err)
	}
	want := db.CardFaces{202: 201, 302: 301, 402: 401, 502: 501, 503: 501}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("faces = %v, want %v", got, want)
	}
}

func TestArenaCardFacesFollowsArenaUpdates(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	first, second := filepath.Join(dir, "first.mtga"), filepath.Join(dir, "second.mtga")
	writeArenaCardFacesDB(t, first, [][3]any{{302, 7, "301"}})
	writeArenaCardFacesDB(t, second, [][3]any{{302, 7, "301"}, {402, 17, "401"}})

	var faces arenaCardFaces
	t.Setenv(mtgaRawCardDBEnvVar, first)
	// A caller that has already gone away must not leave the mapping empty.
	gone, cancel := context.WithCancel(ctx)
	cancel()
	if got := faces.load(gone); len(got) != 1 {
		t.Fatalf("first load = %v, want one face", got)
	}

	t.Setenv(mtgaRawCardDBEnvVar, second)
	if got := faces.load(ctx); len(got) != 1 {
		t.Fatalf("load within the recheck interval = %v, want the cached mapping", got)
	}
	faces.checkedAt = time.Now().Add(-2 * cardFacesRecheckInterval)
	if got := faces.load(ctx); len(got) != 2 {
		t.Fatalf("load after an Arena update = %v, want both faces", got)
	}
}

func TestLiveEndpointCountsFacesAsOneCard(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	rawPath := filepath.Join(dir, "cards.mtga")
	writeArenaCardFacesDB(t, rawPath, [][3]any{{301, 8, "302"}, {302, 7, "301"}})
	t.Setenv(mtgaRawCardDBEnvVar, rawPath)

	database, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	store := db.NewStore(database)
	if err := store.UpsertCardNames(ctx, map[int64]string{101: "Alpha", 301: "Adventurer", 302: "Adventure"}); err != nil {
		t.Fatalf("upsert card names: %v", err)
	}
	const arenaID = "live-faces"
	observedAt := time.Now().UTC().Format(time.RFC3339Nano)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	if _, err := store.UpsertMatchStart(ctx, tx, arenaID, "Ladder", 1, observedAt); err != nil {
		t.Fatalf("upsert match: %v", err)
	}
	if err := store.ReplaceMatchGameDeckSnapshot(ctx, tx, arenaID, 1, observedAt, "gre_submit_deck",
		[]int64{101, 301, 301}, nil); err != nil {
		t.Fatalf("replace submitted deck snapshot: %v", err)
	}
	self, opponent := int64(1), int64(2)
	if _, err := store.ReplaceMatchReplayFrame(ctx, tx, arenaID, 1, 10, 0, 3, "full", "play", "main1",
		"", "", observedAt, "test", nil, nil, nil, []model.MatchReplayFrameObjectRow{
			{InstanceID: 1, CardID: 302, OwnerSeatID: &self, ZoneType: "stack"},
			{InstanceID: 2, CardID: 302, OwnerSeatID: &opponent, ZoneType: "graveyard"},
			{InstanceID: 3, CardID: 301, OwnerSeatID: &opponent, ZoneType: "graveyard"},
		}); err != nil {
		t.Fatalf("replace replay frame: %v", err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatalf("commit: %v", err)
	}

	rec := httptest.NewRecorder()
	NewServer(store, "", nil).Handler().ServeHTTP(rec, localRequest(http.MethodGet, "/api/live", nil))
	var response struct {
		Live *model.LiveMatch `json:"live"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&response); err != nil || response.Live == nil {
		t.Fatalf("live response = %+v, %v", response.Live, err)
	}
	if response.Live.LibraryCount == nil || *response.Live.LibraryCount != 2 {
		t.Fatalf("library count = %v, want 2 with one card on the stack", response.Live.LibraryCount)
	}
	want := []model.OpponentObservedCardRow{{CardID: 301, Quantity: 2, CardName: "Adventurer"}}
	if !reflect.DeepEqual(response.Live.OpponentObservedCards, want) {
		t.Fatalf("opponent cards = %+v, want %+v", response.Live.OpponentObservedCards, want)
	}
}
