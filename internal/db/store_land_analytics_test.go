package db

import (
	"context"
	"fmt"
	"reflect"
	"testing"

	"github.com/solean/ponder/internal/model"
)

func landFrame(id, turn, owner int64, phase string, cards map[int64]int64, annotations string) model.MatchReplayFrameRow {
	frame := testShapeFrame(id, turn, 20, 20, cards)
	frame.PrevGameStateID = pointerInt64(id - 1)
	frame.Phase = phase
	for index := range frame.Objects {
		frame.Objects[index].OwnerSeatID = pointerInt64(1)
	}
	frame.AnnotationsJSON = fmt.Sprintf(`{"annotations":[{"type":["AnnotationType_PhaseOrStepModified"],"affectedIds":[%d]}%s]}`, owner, annotations)
	return frame
}
func transfer(category string, id int64) string {
	return fmt.Sprintf(`,{"type":["AnnotationType_ZoneTransfer"],"affectedIds":[%d],"details":[{"key":"category","valueString":[%q]}]}`, id, category)
}

func TestLandAnalyticsCountsOnlyExplicitGameplayDraws(t *testing.T) {
	frames := []model.MatchReplayFrameRow{
		landFrame(1, 1, 1, "beginning", map[int64]int64{1: 100}, transfer("Draw", 1)), // opening baseline
		landFrame(2, 1, 1, "main1", map[int64]int64{1: 100, 2: 101, 3: 102, 4: 103}, transfer("Draw", 2)+transfer("Draw", 3)+transfer("Draw", 4)),
		landFrame(3, 1, 1, "main2", map[int64]int64{1: 100, 2: 101, 3: 102, 4: 103, 5: 100}, transfer("Draw", 2)+transfer("Return", 5)),
	}
	got := deriveLandAnalytics(frames, "play", map[int64]bool{100: true, 101: true, 102: false}).Turns[0]
	if got.LandsDrawn != 1 || got.SpellsDrawn != 1 || got.UnknownDrawn != 1 {
		t.Fatalf("draws=%#v", got)
	}
	if got.LandDropStatus != "incomplete" {
		t.Fatalf("partial final turn=%s", got.LandDropStatus)
	}
}

func TestLandAnalyticsRequiresCompleteObservedOwnMainPhase(t *testing.T) {
	baseline := func() []model.MatchReplayFrameRow {
		return []model.MatchReplayFrameRow{
			landFrame(1, 1, 1, "ending", map[int64]int64{1: 102}, ""),
			// Explicit owner says self on even turn: extra turns must override parity.
			landFrame(2, 2, 1, "beginning", map[int64]int64{1: 102}, ""),
			landFrame(3, 2, 1, "main1", map[int64]int64{1: 102}, ""),
			landFrame(4, 3, 2, "beginning", map[int64]int64{1: 102}, ""),
		}
	}
	tests := []struct {
		name, want string
		change     func([]model.MatchReplayFrameRow)
	}{
		{"no land", "no_land_available", func([]model.MatchReplayFrameRow) {}},
		{"held land", "land_available", func(f []model.MatchReplayFrameRow) { f[2].Objects[0].CardID = 100 }},
		{"unknown type", "unobserved", func(f []model.MatchReplayFrameRow) { f[2].Objects[0].CardID = 999 }},
		{"recording gap", "incomplete", func(f []model.MatchReplayFrameRow) { f[2].PrevGameStateID = pointerInt64(99) }},
		{"missing start", "incomplete", func(f []model.MatchReplayFrameRow) { f[1].Phase = "main1" }},
		{"gap at end", "incomplete", func(f []model.MatchReplayFrameRow) { f[3].PrevGameStateID = pointerInt64(99) }},
		{"terminal snapshot", "incomplete", func(f []model.MatchReplayFrameRow) { f[3].GameStage = "GameStage_GameOver" }},
		{"not own turn", "opponent_turn", func(f []model.MatchReplayFrameRow) {
			f[1].AnnotationsJSON = `{"annotations":[]}`
			f[2].AnnotationsJSON = `{"annotations":[]}`
		}},
		{"unknown ownership", "unobserved", func(f []model.MatchReplayFrameRow) {
			f[1].AnnotationsJSON = `{"annotations":[]}`
			f[2].AnnotationsJSON = `{"annotations":[]}`
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			frames := baseline()
			tt.change(frames)
			playDraw := "play"
			if tt.name == "unknown ownership" {
				playDraw = ""
			}
			got := deriveLandAnalytics(frames, playDraw, map[int64]bool{100: true, 102: false}).Turns[1]
			if got.LandDropStatus != tt.want {
				t.Fatalf("status=%s want %s", got.LandDropStatus, tt.want)
			}
		})
	}
}

func TestLandAnalyticsDoesNotMistakeLandPlayedForMiss(t *testing.T) {
	frames := []model.MatchReplayFrameRow{landFrame(1, 1, 1, "ending", map[int64]int64{1: 102}, ""), landFrame(2, 2, 1, "beginning", map[int64]int64{1: 102}, ""), landFrame(3, 2, 1, "main1", map[int64]int64{1: 102}, transfer("PlayLand", 9)), landFrame(4, 3, 2, "beginning", map[int64]int64{1: 102}, "")}
	frames[2].Objects = append(frames[2].Objects, model.MatchReplayFrameObjectRow{InstanceID: 9, CardID: 100, PlayerSide: "self", ZoneType: "battlefield", OwnerSeatID: pointerInt64(1)})
	got := deriveLandAnalytics(frames, "play", map[int64]bool{100: true, 102: false}).Turns[1]
	if got.LandsPlayed != 1 || got.LandDropStatus != "land_played" {
		t.Fatalf("land play=%#v", got)
	}
	frames[2].AnnotationsJSON = `{"annotations":[{"type":["AnnotationType_PhaseOrStepModified"],"affectedIds":[1]}]}`
	uncertain := deriveLandAnalytics(frames, "play", map[int64]bool{100: true, 102: false}).Turns[1]
	if uncertain.LandDropStatus != "unobserved" {
		t.Fatalf("unannotated battlefield entry=%#v", uncertain)
	}
}

func TestLandAnalyticsCountsSameIDAfterLeavingDestination(t *testing.T) {
	frames := []model.MatchReplayFrameRow{
		landFrame(1, 1, 1, "beginning", map[int64]int64{1: 102}, ""),
		landFrame(2, 1, 1, "main1", map[int64]int64{1: 102, 9: 100}, transfer("Draw", 9)),
		landFrame(3, 1, 1, "main1", map[int64]int64{1: 102, 9: 100}, transfer("Draw", 9)), // repeated event
		landFrame(4, 1, 1, "main1", map[int64]int64{1: 102}, ""),                          // returned to library
		landFrame(5, 1, 1, "main2", map[int64]int64{1: 102, 9: 100}, transfer("Draw", 9)),
		landFrame(6, 1, 1, "main2", map[int64]int64{1: 102}, transfer("PlayLand", 9)),
		landFrame(7, 2, 2, "beginning", map[int64]int64{1: 102}, ""), // bounced off battlefield
		landFrame(8, 3, 1, "beginning", map[int64]int64{1: 102}, ""),
		landFrame(9, 3, 1, "main1", map[int64]int64{1: 102}, transfer("PlayLand", 9)),
	}
	land := model.MatchReplayFrameObjectRow{InstanceID: 9, CardID: 100, PlayerSide: "self", ZoneType: "battlefield", OwnerSeatID: pointerInt64(1)}
	frames[5].Objects = append(frames[5].Objects, land)
	frames[8].Objects = append(frames[8].Objects, land)
	got := deriveLandAnalytics(frames, "play", map[int64]bool{100: true, 102: false}).Turns
	if got[0].LandsDrawn != 2 || got[0].LandsPlayed != 1 || got[2].LandsPlayed != 1 {
		t.Fatalf("reentries=%#v", got)
	}
}

func TestLandAnalyticsEmptyHandWithoutMembershipEvidenceIsUnknown(t *testing.T) {
	frames := []model.MatchReplayFrameRow{landFrame(1, 1, 1, "ending", map[int64]int64{1: 102}, ""), landFrame(2, 2, 1, "beginning", map[int64]int64{1: 102}, ""), landFrame(3, 2, 1, "main1", nil, ""), landFrame(4, 3, 2, "beginning", map[int64]int64{1: 102}, "")}
	frames[2].Objects = []model.MatchReplayFrameObjectRow{{InstanceID: 99, CardID: 100, PlayerSide: "opponent", ZoneType: "battlefield"}}
	got := deriveLandAnalytics(frames, "play", map[int64]bool{100: true, 102: false}).Turns[1]
	if got.LandDropStatus != "unobserved" {
		t.Fatalf("empty snapshot=%#v", got)
	}
}

func TestLandAnalyticsExcludesMulliganAndInheritedSetupTurns(t *testing.T) {
	frames := []model.MatchReplayFrameRow{
		landFrame(1, 11, 1, "main1", map[int64]int64{7: 100}, transfer("Draw", 7)),
		landFrame(2, 11, 1, "main1", map[int64]int64{8: 102}, transfer("Draw", 8)),
		landFrame(3, 1, 1, "beginning", map[int64]int64{9: 102}, transfer("Draw", 9)),
		landFrame(4, 1, 1, "main1", map[int64]int64{9: 102, 10: 100}, transfer("Draw", 10)),
	}
	frames[0].GameStage = "GameStage_Mulligan"
	frames[1].GameStage = "GameStage_Mulligan"
	got := deriveLandAnalytics(normalizeReplayGameFrames(frames), "play", map[int64]bool{100: true, 102: false}).Turns
	if len(got) != 1 || got[0].LandsDrawn != 1 || got[0].SpellsDrawn != 0 {
		t.Fatalf("setup draws=%#v", got)
	}
}

const landStatsTestMatch = "land-stats"

// addLandStatsFrame records one of the player's turns the way live tracking
// does, without the card plays or draws that would list its cards elsewhere.
func addLandStatsFrame(t *testing.T, store *Store, stateID, turn int64, phase string, objects ...model.MatchReplayFrameObjectRow) {
	t.Helper()
	ctx := context.Background()
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback() }()
	annotations := `{"annotations":[{"type":["AnnotationType_PhaseOrStepModified"],"affectedIds":[1]}]}`
	if _, err := store.ReplaceMatchReplayFrame(ctx, tx, landStatsTestMatch, 1, stateID, stateID-1, turn,
		"GameStateType_Full", "GameStage_Play", phase, "", "", "2026-07-18T00:00:01Z", "test",
		nil, nil, []byte(annotations), objects); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
}

func selfObject(instanceID, cardID int64, zone string) model.MatchReplayFrameObjectRow {
	return model.MatchReplayFrameObjectRow{InstanceID: instanceID, CardID: cardID, OwnerSeatID: pointerInt64(1), PlayerSide: "self", ZoneType: zone}
}

// newLandStatsMatch saves a match whose own turn 2 holds spell 102 while card
// 200 arrives on the battlefield without being played.
func newLandStatsMatch(t *testing.T) (*Store, int64) {
	t.Helper()
	ctx := context.Background()
	database := openTempSQLiteDB(t)
	if err := Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	store := NewStore(database)
	if err := store.UpsertCardTypeLines(ctx, map[int64]string{102: "Instant"}); err != nil {
		t.Fatal(err)
	}
	tx, err := store.BeginTx(ctx)
	if err != nil {
		t.Fatal(err)
	}
	matchID, err := store.UpsertMatchStart(ctx, tx, landStatsTestMatch, "Ladder", 1, "2026-07-18T00:00:00Z")
	if err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	hand := selfObject(1, 102, "hand")
	addLandStatsFrame(t, store, 1, 1, "ending", hand)
	addLandStatsFrame(t, store, 2, 2, "beginning", hand)
	addLandStatsFrame(t, store, 3, 2, "main1", hand, selfObject(2, 200, "battlefield"))
	addLandStatsFrame(t, store, 4, 3, "beginning", hand)
	return store, matchID
}

func ensuredLandTurns(t *testing.T, store *Store, matchID int64) []model.GameLandTurn {
	t.Helper()
	ctx := context.Background()
	if err := store.EnsureMatchAnalytics(ctx, matchID); err != nil {
		t.Fatal(err)
	}
	games, err := store.ListMatchGames(ctx, matchID)
	if err != nil {
		t.Fatal(err)
	}
	if len(games) != 1 || games[0].LandAnalytics == nil {
		t.Fatalf("games = %+v, want one with land stats", games)
	}
	return games[0].LandAnalytics.Turns
}

// ageAnalytics moves the match and its derivation into the past, so only what
// a test changes next is newer.
func ageAnalytics(t *testing.T, store *Store) {
	t.Helper()
	for _, statement := range []string{
		`UPDATE matches SET updated_at = '2026-07-18T00:00:00Z'`,
		`UPDATE match_replay_frames SET created_at = '2026-07-18T00:00:00Z'`,
		`UPDATE card_types SET updated_at = '2026-07-18T00:00:00Z'`,
		`UPDATE match_analytics_coverage SET derived_at = '2026-07-19T00:00:00Z'`,
	} {
		mustExec(t, store.db, statement)
	}
}

func TestSavedLandStatsNeedNoReplay(t *testing.T) {
	t.Parallel()
	store, matchID := newLandStatsMatch(t)
	want := ensuredLandTurns(t, store, matchID)
	ageAnalytics(t, store)
	mustExec(t, store.db, `DELETE FROM match_replay_frames`)

	if got := ensuredLandTurns(t, store, matchID); len(got) != 3 || !reflect.DeepEqual(got, want) {
		t.Fatalf("land turns without a replay = %+v, want the saved %+v", got, want)
	}
}

func TestLandStatsRefreshWhenCalculationChanges(t *testing.T) {
	t.Parallel()
	store, matchID := newLandStatsMatch(t)
	want := ensuredLandTurns(t, store, matchID)
	ageAnalytics(t, store)
	mustExec(t, store.db, `UPDATE games SET land_stats = '{"turns":[]}'`)
	if got := ensuredLandTurns(t, store, matchID); len(got) != 0 {
		t.Fatalf("land turns = %+v, want the saved value while the version matches", got)
	}

	mustExec(t, store.db, `UPDATE match_analytics_coverage SET land_stats_version = 0`)
	if got := ensuredLandTurns(t, store, matchID); !reflect.DeepEqual(got, want) {
		t.Fatalf("land turns after a version change = %+v, want %+v", got, want)
	}
}

// Card 200 is only ever seen on the battlefield, so neither game_card_stats
// nor match_card_plays lists it.
func TestLandStatsRefreshWhenCardTypeIsLearned(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	store, matchID := newLandStatsMatch(t)
	if got := ensuredLandTurns(t, store, matchID)[1].LandDropStatus; got != "unobserved" {
		t.Fatalf("status with an unknown card = %s, want unobserved", got)
	}
	cardIDs, err := store.ListMatchAnalyticsCardIDs(ctx, matchID)
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range cardIDs {
		if id == 200 {
			t.Fatal("card 200 is listed elsewhere, so this test no longer covers the saved card list")
		}
	}
	ageAnalytics(t, store)

	if err := store.UpsertCardTypeLines(ctx, map[int64]string{200: "Creature"}); err != nil {
		t.Fatal(err)
	}
	if got := ensuredLandTurns(t, store, matchID)[1].LandDropStatus; got != "no_land_available" {
		t.Fatalf("status once the card is known = %s, want no_land_available", got)
	}
}

func TestLandStatsFollowLiveMatch(t *testing.T) {
	t.Parallel()
	store, matchID := newLandStatsMatch(t)
	if got := len(ensuredLandTurns(t, store, matchID)); got != 3 {
		t.Fatalf("land turns = %d, want 3", got)
	}
	ageAnalytics(t, store)

	addLandStatsFrame(t, store, 5, 4, "beginning", selfObject(1, 102, "hand"))
	if got := len(ensuredLandTurns(t, store, matchID)); got != 4 {
		t.Fatalf("land turns after a new turn = %d, want 4", got)
	}
}
