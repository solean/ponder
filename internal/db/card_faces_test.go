package db

import (
	"context"
	"reflect"
	"testing"

	"github.com/solean/ponder/internal/model"
)

const (
	testAdventurer    = int64(8101) // front of an adventure card
	testAdventure     = int64(8102)
	testDaySide       = int64(8201) // front of a transforming card
	testNightSide     = int64(8202)
	testOrdinary      = int64(8301)
	testUnknownFace   = int64(8401) // an alternate face with no known mapping
	testUnknownsFront = int64(8402)
)

func useTestCardFaces(store *Store) {
	faces := CardFaces{testAdventure: testAdventurer, testNightSide: testDaySide}
	store.SetCardFaceSource(func(context.Context) CardFaces { return faces })
}

type cardFacesTestFrame struct {
	links   [][2]int64
	objects []model.MatchReplayFrameObjectRow
}

// opponentCardFacesFrames plays two copies of an adventure card, one through
// its adventure first, plus a card that transforms in place and two ordinary
// copies.
func opponentCardFacesFrames() []cardFacesTestFrame {
	return []cardFacesTestFrame{
		{objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(10, testAdventure, 2, "stack"),
			liveCountsTestObject(20, testDaySide, 2, "battlefield"),
			liveCountsTestObject(30, testOrdinary, 2, "battlefield"),
			liveCountsTestObject(40, testUnknownFace, 2, "stack"),
		}},
		// The adventure resolves into exile, where the card shows its front
		// again. The transformed card keeps its instance id.
		{links: [][2]int64{{10, 11}, {40, 41}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(11, testAdventurer, 2, "exile"),
			liveCountsTestObject(20, testNightSide, 2, "battlefield"),
			liveCountsTestObject(30, testOrdinary, 2, "battlefield"),
			liveCountsTestObject(31, testOrdinary, 2, "battlefield"),
			liveCountsTestObject(41, testUnknownsFront, 2, "graveyard"),
		}},
		// The first copy is cast from exile while a second is cast as an
		// adventure from hand.
		{links: [][2]int64{{11, 12}}, objects: []model.MatchReplayFrameObjectRow{
			liveCountsTestObject(12, testAdventurer, 2, "battlefield"),
			liveCountsTestObject(15, testAdventure, 2, "stack"),
			liveCountsTestObject(20, testNightSide, 2, "battlefield"),
		}},
	}
}

var wantOpponentCardFaces = map[int64]int64{
	testAdventurer: 2,
	testDaySide:    1,
	testOrdinary:   2,
	// Without a mapping each face is still its own card.
	testUnknownFace:   1,
	testUnknownsFront: 1,
}

func insertCardFacesMatch(t *testing.T, store *Store, arenaID string, frames []cardFacesTestFrame) int64 {
	t.Helper()
	ctx := context.Background()
	tx := mustBeginTx(t, store)
	id, err := store.UpsertMatchStart(ctx, tx, arenaID, "Ladder", 1, "2026-03-12T19:06:52Z")
	if err != nil {
		t.Fatalf("UpsertMatchStart: %v", err)
	}
	for i, frame := range frames {
		insertAnnotatedReplayTestFrame(t, store, tx, arenaID, 1, int64(i+1), 1, `{"1":20,"2":20}`,
			objectIDChangedAnnotations(frame.links...), frame.objects)
		for _, object := range frame.objects {
			if err := store.UpsertMatchOpponentCardInstance(ctx, tx, arenaID, 1, object.InstanceID, object.CardID, "2026-03-12T19:07:00Z", "gre_public_replay"); err != nil {
				t.Fatalf("UpsertMatchOpponentCardInstance: %v", err)
			}
		}
	}
	mustCommit(t, tx)
	return id
}

func requireOpponentCards(t *testing.T, store *Store, when string, matchID int64, want map[int64]int64) {
	t.Helper()
	_, cards, err := store.GetMatchOverview(context.Background(), matchID)
	if err != nil {
		t.Fatalf("%s: GetMatchOverview: %v", when, err)
	}
	got := map[int64]int64{}
	for _, card := range cards {
		got[card.CardID] += card.Quantity
	}
	if len(cards) != len(got) || !reflect.DeepEqual(got, want) {
		t.Fatalf("%s: opponent cards = %+v, want %v", when, cards, want)
	}
}

func TestOpponentCardsCountFacesAsOneCard(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	useTestCardFaces(store)
	id := insertCardFacesMatch(t, store, "match-faces", opponentCardFacesFrames())
	requireOpponentCards(t, store, "live", id, wantOpponentCardFaces)

	// Ending the match archives its frames, so the match page reads the counts
	// derived from them.
	tx := mustBeginTx(t, store)
	if _, _, _, err := store.UpdateMatchEnd(ctx, tx, "match-faces", 1, 1, 9, 420, "Game", "2026-03-12T19:13:52Z"); err != nil {
		t.Fatalf("UpdateMatchEnd: %v", err)
	}
	if _, err := store.ArchiveMatchReplay(ctx, tx, "match-faces"); err != nil {
		t.Fatalf("ArchiveMatchReplay: %v", err)
	}
	mustCommit(t, tx)
	if err := store.RefreshMatchAnalytics(ctx, id); err != nil {
		t.Fatalf("RefreshMatchAnalytics: %v", err)
	}
	requireOpponentCards(t, store, "finished", id, wantOpponentCardFaces)
}

// Matches finished before faces were resolved stored a row per face.
func TestOpponentCardsMergeStoredFaceRows(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	useTestCardFaces(store)
	tx := mustBeginTx(t, store)
	id, err := store.UpsertMatchStart(ctx, tx, "match-old", "Ladder", 1, "2026-03-12T19:06:52Z")
	if err != nil {
		t.Fatalf("UpsertMatchStart: %v", err)
	}
	for card, copies := range map[int64]int64{testAdventurer: 1, testAdventure: 2, testOrdinary: 3} {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO match_opponent_card_counts (match_id, card_id, max_copies, derived_at)
			VALUES (?, ?, ?, '2026-03-12T19:20:00Z')
		`, id, card, copies); err != nil {
			t.Fatalf("insert opponent count: %v", err)
		}
	}
	mustCommit(t, tx)
	requireOpponentCards(t, store, "stored", id, map[int64]int64{testAdventurer: 2, testOrdinary: 3})
}

// A count derived before Arena revealed that a spell was a copy is stored under
// the card's front face, not the face the copy showed.
func TestMarkingCopyClearsCountStoredUnderFrontFace(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	useTestCardFaces(store)
	id := insertCardFacesMatch(t, store, "match-copy", []cardFacesTestFrame{{objects: []model.MatchReplayFrameObjectRow{
		liveCountsTestObject(10, testAdventure, 2, "stack"),
		liveCountsTestObject(11, testAdventure, 2, "stack"),
	}}})
	if err := store.RefreshMatchAnalytics(ctx, id); err != nil {
		t.Fatalf("RefreshMatchAnalytics: %v", err)
	}
	requireOpponentCards(t, store, "before the copy is known", id, map[int64]int64{testAdventurer: 2})

	tx := mustBeginTx(t, store)
	if err := store.MarkMatchCardPlayCopy(ctx, tx, "match-copy", 1, 11, true); err != nil {
		t.Fatalf("MarkMatchCardPlayCopy: %v", err)
	}
	mustCommit(t, tx)
	requireOpponentCards(t, store, "after the copy is known", id, map[int64]int64{testAdventurer: 1})
}

func TestGetLiveKnownSelfCardCountsResolvesFaces(t *testing.T) {
	t.Parallel()

	store := newReplayArchiveTestStore(t)
	useTestCardFaces(store)
	id := insertCardFacesMatch(t, store, "match-self", []cardFacesTestFrame{{objects: []model.MatchReplayFrameObjectRow{
		liveCountsTestObject(10, testAdventure, 1, "stack"),
		liveCountsTestObject(11, testAdventurer, 1, "hand"),
		liveCountsTestObject(20, testNightSide, 1, "battlefield"),
		liveCountsTestObject(30, testOrdinary, 1, "battlefield"),
		liveCountsTestObject(31, testOrdinary, 1, "graveyard"),
		liveCountsTestObject(40, testUnknownFace, 1, "stack"),
	}}})
	counts, available, err := store.GetLiveKnownSelfCardCounts(context.Background(), id, 1)
	if err != nil || !available {
		t.Fatalf("GetLiveKnownSelfCardCounts: available %v, %v", available, err)
	}
	want := map[int64]int64{testAdventurer: 2, testDaySide: 1, testOrdinary: 2, testUnknownFace: 1}
	if !reflect.DeepEqual(counts, want) {
		t.Fatalf("known self counts = %v, want %v", counts, want)
	}
}
