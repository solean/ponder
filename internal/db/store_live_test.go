package db

import (
	"context"
	"database/sql"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/solean/ponder/internal/model"
)

func TestGetLiveMatchID(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatalf("Init: %v", err)
	}

	store := NewStore(database)
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}

	// A completed match should never count as live.
	if _, err := store.UpsertMatchStart(ctx, tx, "match-done", "Traditional_Ladder", 1, utcTimestamp(time.Now().Add(-9*time.Minute))); err != nil {
		t.Fatalf("UpsertMatchStart(match-done): %v", err)
	}
	if _, _, _, err := store.UpdateMatchEnd(ctx, tx, "match-done", 1, 1, 9, 420, "Game", utcTimestamp(time.Now().Add(-2*time.Minute))); err != nil {
		t.Fatalf("UpdateMatchEnd(match-done): %v", err)
	}

	// An in-progress match (no result/ended_at) is the live one.
	liveID, err := store.UpsertMatchStart(ctx, tx, "match-live", "Traditional_Ladder", 1, utcTimestamp(time.Now().Add(-time.Minute)))
	if err != nil {
		t.Fatalf("UpsertMatchStart(match-live): %v", err)
	}

	if err := tx.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}

	gotID, ok, err := store.GetLiveMatchID(ctx)
	if err != nil {
		t.Fatalf("GetLiveMatchID: %v", err)
	}
	if !ok {
		t.Fatalf("GetLiveMatchID: expected a live match, got none")
	}
	if gotID != liveID {
		t.Fatalf("GetLiveMatchID = %d, want %d (match-live)", gotID, liveID)
	}

	// Once the live match completes, there should be no live match.
	tx2, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatalf("BeginTx: %v", err)
	}
	if _, _, _, err := store.UpdateMatchEnd(ctx, tx2, "match-live", 1, 1, 5, 300, "Game", utcTimestamp(time.Now())); err != nil {
		t.Fatalf("UpdateMatchEnd(match-live): %v", err)
	}
	if err := tx2.Commit(); err != nil {
		t.Fatalf("Commit: %v", err)
	}

	if _, ok, err := store.GetLiveMatchID(ctx); err != nil {
		t.Fatalf("GetLiveMatchID (after end): %v", err)
	} else if ok {
		t.Fatalf("GetLiveMatchID: expected no live match after completion")
	}
}

// insertLiveTestMatch adds a match with no result that started startedAgo, has
// one replay frame per entry in framesAgo, and was last touched touchedAgo.
func insertLiveTestMatch(t *testing.T, store *Store, arenaID string, startedAgo, touchedAgo time.Duration, framesAgo ...time.Duration) int64 {
	t.Helper()
	ctx := context.Background()
	now := time.Now()
	tx := mustBeginTx(t, store)
	id, err := store.UpsertMatchStart(ctx, tx, arenaID, "Traditional_Ladder", 1, utcTimestamp(now.Add(-startedAgo)))
	if err != nil {
		t.Fatalf("UpsertMatchStart(%s): %v", arenaID, err)
	}
	for i, ago := range framesAgo {
		insertLiveTestFrame(t, store, tx, arenaID, int64(i+1), now.Add(-ago))
	}
	if _, err := tx.ExecContext(ctx, `UPDATE matches SET updated_at = ? WHERE id = ?`, utcTimestamp(now.Add(-touchedAgo)), id); err != nil {
		t.Fatalf("set updated_at(%s): %v", arenaID, err)
	}
	mustCommit(t, tx)
	return id
}

func insertLiveTestFrame(t *testing.T, store *Store, tx *sql.Tx, arenaID string, stateID int64, at time.Time) {
	t.Helper()
	if _, err := store.ReplaceMatchReplayFrame(
		context.Background(), tx, arenaID, 1, stateID, stateID-1, 3,
		"GameStateType_Diff", "GameStage_Start", "Phase_Main1", "", "",
		utcTimestamp(at), "gre_full", nil, nil, nil, nil,
	); err != nil {
		t.Fatalf("ReplaceMatchReplayFrame(%s): %v", arenaID, err)
	}
}

func requireLiveMatch(t *testing.T, store *Store, want int64) {
	t.Helper()
	id, ok, err := store.GetLiveMatchID(context.Background())
	if err != nil {
		t.Fatalf("GetLiveMatchID: %v", err)
	}
	if ok != (want != 0) || id != want {
		t.Fatalf("GetLiveMatchID = %d, %v, want %d (0 means none)", id, ok, want)
	}
}

func TestGetLiveMatchIDFollowsActivity(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name                   string
		startedAgo, touchedAgo time.Duration
		framesAgo              []time.Duration
		live                   bool
	}{
		// Mulligans and sideboard submissions precede the first game state, so
		// the start time is the activity until a frame arrives.
		{name: "just started, no frame yet", startedAgo: 30 * time.Second, live: true},
		{name: "never got a frame", startedAgo: 11 * time.Minute},
		{name: "long but active", startedAgo: 7 * time.Hour, touchedAgo: 7 * time.Hour, framesAgo: []time.Duration{6 * time.Hour, time.Minute}, live: true},
		{name: "quiet for less than the window", startedAgo: 30 * time.Minute, framesAgo: []time.Duration{9 * time.Minute}, live: true},
		// The row was touched just now, yet nothing has happened in the game.
		{name: "quiet for longer than the window", startedAgo: 30 * time.Minute, framesAgo: []time.Duration{29 * time.Minute, 11 * time.Minute}},
		{name: "abandoned days ago", startedAgo: 48 * time.Hour, touchedAgo: 48 * time.Hour, framesAgo: []time.Duration{47 * time.Hour}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			store := newReplayArchiveTestStore(t)
			id := insertLiveTestMatch(t, store, "match", tt.startedAgo, tt.touchedAgo, tt.framesAgo...)
			if !tt.live {
				id = 0
			}
			requireLiveMatch(t, store, id)
		})
	}
}

func TestGetLiveMatchIDResumesAfterPause(t *testing.T) {
	t.Parallel()

	store := newReplayArchiveTestStore(t)
	id := insertLiveTestMatch(t, store, "match", 40*time.Minute, 0, 30*time.Minute)
	requireLiveMatch(t, store, 0)

	// Arena reconnected into the game, or the player simply resumed playing.
	tx := mustBeginTx(t, store)
	insertLiveTestFrame(t, store, tx, "match", 2, time.Now())
	mustCommit(t, tx)
	requireLiveMatch(t, store, id)
}

// Maintenance keeps waiting for a quiet match long after it stops being live.
func TestHasRecentUnfinishedMatchOutlastsLiveMatch(t *testing.T) {
	t.Parallel()

	for _, tt := range []struct {
		name       string
		touchedAgo time.Duration
		want       bool
	}{
		{name: "quiet for an hour", touchedAgo: time.Hour, want: true},
		// Within the same UTC day this caught a comparison against SQLite's
		// space-separated datetime(), which let every same-day row through.
		{name: "untouched for 7 hours", touchedAgo: 7 * time.Hour},
		{name: "untouched for 2 days", touchedAgo: 48 * time.Hour},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			store := newReplayArchiveTestStore(t)
			insertLiveTestMatch(t, store, "match", tt.touchedAgo, tt.touchedAgo, tt.touchedAgo)
			requireLiveMatch(t, store, 0)
			got, err := store.hasRecentUnfinishedMatch(context.Background())
			if err != nil {
				t.Fatalf("hasRecentUnfinishedMatch: %v", err)
			}
			if got != tt.want {
				t.Fatalf("hasRecentUnfinishedMatch = %v, want %v", got, tt.want)
			}
			if _, ran, err := store.RunMaintenanceIfIdle(context.Background()); err != nil {
				t.Fatalf("RunMaintenanceIfIdle: %v", err)
			} else if ran == tt.want {
				t.Fatalf("maintenance ran = %v, want %v", ran, !tt.want)
			}
		})
	}
}

func liveCountsTestObject(instanceID, cardID, seatID int64, zoneType string) model.MatchReplayFrameObjectRow {
	return model.MatchReplayFrameObjectRow{
		InstanceID:       instanceID,
		CardID:           cardID,
		OwnerSeatID:      int64Ptr(seatID),
		ControllerSeatID: int64Ptr(seatID),
		ZoneType:         zoneType,
		Visibility:       "public",
	}
}

func TestGetMatchDetailCountsLiveOpponentCopiesFromFrames(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	const (
		recast   = int64(7001)
		pair     = int64(7002)
		stale    = int64(7003)
		instant  = int64(7004)
		arenaID  = "match-live-opponent"
		oppSeat  = int64(2)
		selfSeat = int64(1)
	)
	tx := mustBeginTx(t, store)
	if _, err := store.UpsertMatchStart(ctx, tx, arenaID, "Traditional_Ladder", selfSeat, "2026-03-12T19:06:52Z"); err != nil {
		t.Fatalf("UpsertMatchStart: %v", err)
	}
	type liveFrame struct {
		links   [][2]int64
		objects []model.MatchReplayFrameObjectRow
	}
	frames := []liveFrame{
		{objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(10, recast, oppSeat, "battlefield"),
			liveCountsTestObject(30, stale, oppSeat, "battlefield"),
			liveCountsTestObject(40, instant, oppSeat, "stack"),
		}},
		// The recast card dies and comes back: every move gets a new instance
		// id (linked by ObjectIdChanged) and leaves the old one in Limbo, but
		// it is still one card.
		{links: [][2]int64{{10, 11}, {40, 41}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(10, recast, oppSeat, "limbo"),
			liveCountsTestObject(11, recast, oppSeat, "graveyard"),
			liveCountsTestObject(20, pair, oppSeat, "battlefield"),
			liveCountsTestObject(21, pair, oppSeat, "hand"),
			liveCountsTestObject(30, stale, oppSeat, "battlefield"),
			liveCountsTestObject(31, stale, oppSeat, "battlefield"),
			liveCountsTestObject(40, instant, oppSeat, "limbo"),
			liveCountsTestObject(41, instant, oppSeat, "graveyard"),
		}},
		{links: [][2]int64{{11, 12}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(11, recast, oppSeat, "limbo"),
			liveCountsTestObject(12, recast, oppSeat, "battlefield"),
			liveCountsTestObject(41, instant, oppSeat, "graveyard"),
		}},
		// A second copy of the instant is cast from the hidden hand. It never
		// coexists with the first outside the graveyard, yet it is a new card.
		{links: [][2]int64{{90, 50}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(41, instant, oppSeat, "graveyard"),
			liveCountsTestObject(50, instant, oppSeat, "stack"),
		}},
		{links: [][2]int64{{50, 51}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(41, instant, oppSeat, "graveyard"),
			liveCountsTestObject(50, instant, oppSeat, "limbo"),
			liveCountsTestObject(51, instant, oppSeat, "graveyard"),
		}},
	}
	for i, frame := range frames {
		insertAnnotatedReplayTestFrame(t, store, tx, arenaID, 1, int64(i+1), 1, `{"1":20,"2":20}`, objectIDChangedAnnotations(frame.links...), frame.objects)
		for _, object := range frame.objects {
			if err := store.UpsertMatchOpponentCardInstance(ctx, tx, arenaID, 1, object.InstanceID, object.CardID, "2026-03-12T19:07:00Z", "gre_public_replay"); err != nil {
				t.Fatalf("UpsertMatchOpponentCardInstance: %v", err)
			}
		}
	}
	mustCommit(t, tx)
	matchID := matchRowID(t, store, arenaID)
	// Analytics derived earlier in the match are stale and lower than what
	// the frames now show.
	if _, err := store.db.ExecContext(ctx, `
		INSERT INTO match_opponent_card_counts (match_id, card_id, max_copies, derived_at)
		VALUES (?, ?, 1, '2026-03-12T19:06:59Z')
	`, matchID, stale); err != nil {
		t.Fatalf("insert stale opponent count: %v", err)
	}

	detail, err := store.GetMatchDetail(ctx, matchID)
	if err != nil {
		t.Fatalf("GetMatchDetail: %v", err)
	}
	got := map[int64]int64{}
	for _, card := range detail.OpponentObservedCards {
		got[card.CardID] = card.Quantity
	}
	want := map[int64]int64{recast: 1, pair: 2, stale: 2, instant: 2}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("opponent observed quantities = %v, want %v", got, want)
	}
	batched, err := store.ListMatchOpponentCardQuantities(ctx, []int64{matchID})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(batched[matchID], want) {
		t.Fatalf("batched live quantities = %v, want %v", batched[matchID], want)
	}
}

func TestGetLiveKnownSelfCardCountsSkipsLimbo(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	const arenaID = "match-live-self"
	tx := mustBeginTx(t, store)
	if _, err := store.UpsertMatchStart(ctx, tx, arenaID, "Traditional_Ladder", 1, "2026-03-12T19:06:52Z"); err != nil {
		t.Fatalf("UpsertMatchStart: %v", err)
	}
	insertReplayTestFrame(t, store, tx, arenaID, 1, 1, 1, `{"1":20,"2":20}`, []model.MatchReplayFrameObjectRow{
		// A resolved spell: its stack instance lingers in Limbo next to the
		// graveyard instance that replaced it.
		liveCountsTestObject(50, 8001, 1, "limbo"),
		liveCountsTestObject(51, 8001, 1, "graveyard"),
		liveCountsTestObject(52, 8002, 1, "hand"),
		liveCountsTestObject(53, 8003, 1, "library"),
	})
	mustCommit(t, tx)

	counts, available, err := store.GetLiveKnownSelfCardCounts(ctx, matchRowID(t, store, arenaID), 1)
	if err != nil {
		t.Fatalf("GetLiveKnownSelfCardCounts: %v", err)
	}
	if !available {
		t.Fatalf("GetLiveKnownSelfCardCounts: expected state available")
	}
	want := map[int64]int64{8001: 1, 8002: 1}
	if !reflect.DeepEqual(counts, want) {
		t.Fatalf("known self counts = %v, want %v", counts, want)
	}
}

// objectIDChangedAnnotations renders the GRE annotations Arena emits when a
// card moves zones and takes a new instance id, one per {orig, new} pair.
func objectIDChangedAnnotations(links ...[2]int64) string {
	parts := make([]string, 0, len(links))
	for _, link := range links {
		parts = append(parts, fmt.Sprintf(
			`{"type":["AnnotationType_ObjectIdChanged"],"details":[{"key":"orig_id","valueInt32":[%d]},{"key":"new_id","valueInt32":[%d]}]}`,
			link[0], link[1],
		))
	}
	return `{"annotations":[` + strings.Join(parts, ",") + `]}`
}
