package db

import (
	"bytes"
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"
	"time"
)

const archiveTestTime = "2026-03-12T20:00:00Z"

// downgradeReplayArchive rewrites a match's archive as version 1, with the row
// ids that format stored, and returns the stored bytes.
func downgradeReplayArchive(t *testing.T, store *Store, matchID int64) []byte {
	t.Helper()
	frames, found, err := loadReplayArchivePayload(context.Background(), store.db, matchID)
	if err != nil || !found {
		t.Fatalf("load archive to downgrade: found=%v err=%v", found, err)
	}
	rowID := int64(9000)
	for i := range frames {
		for j := range frames[i].Objects {
			rowID++
			frames[i].Objects[j].ID = rowID
		}
	}
	raw, err := json.Marshal(replayArchivePayload{SchemaVersion: replayArchiveVersionFullFrames, Frames: frames})
	if err != nil {
		t.Fatalf("marshal version 1 archive: %v", err)
	}
	return storeVersion1Archive(t, store, matchID, raw)
}

func storeVersion1Archive(t *testing.T, store *Store, matchID int64, raw []byte) []byte {
	t.Helper()
	compressed := getZstdEncoder().EncodeAll(raw, nil)
	if _, err := store.db.Exec(`
		UPDATE match_replay_archives SET schema_version = 1, payload_zstd = ?, updated_at = ? WHERE match_id = ?
	`, compressed, archiveTestTime, matchID); err != nil {
		t.Fatalf("store version 1 archive: %v", err)
	}
	return compressed
}

// setupArchivedTestMatch saves a finished match whose replay is archived.
func setupArchivedTestMatch(t *testing.T, store *Store, arenaMatchID string) int64 {
	t.Helper()
	setupReplayTestMatch(t, store, arenaMatchID, "2026-03-12T19:00:00Z")
	tx := mustBeginTx(t, store)
	if archived, err := store.ArchiveMatchReplay(context.Background(), tx, arenaMatchID); err != nil || !archived {
		t.Fatalf("ArchiveMatchReplay = %v, %v; want true", archived, err)
	}
	mustCommit(t, tx)
	mustExec(t, store.db, `UPDATE matches SET result = 'win', ended_at = '2026-03-12T19:30:00Z' WHERE arena_match_id = '`+arenaMatchID+`'`)
	var matchID int64
	if err := store.db.QueryRow(`SELECT id FROM matches WHERE arena_match_id = ?`, arenaMatchID).Scan(&matchID); err != nil {
		t.Fatal(err)
	}
	return matchID
}

type storedReplayArchive struct {
	Version, Frames, Objects int64
	Payload                  []byte
	UpdatedAt                string
}

func readStoredReplayArchive(t *testing.T, store *Store, matchID int64) storedReplayArchive {
	t.Helper()
	var out storedReplayArchive
	if err := store.db.QueryRow(`
		SELECT schema_version, frame_count, object_count, payload_zstd, updated_at
		FROM match_replay_archives WHERE match_id = ?
	`, matchID).Scan(&out.Version, &out.Frames, &out.Objects, &out.Payload, &out.UpdatedAt); err != nil {
		t.Fatalf("read stored archive: %v", err)
	}
	return out
}

func TestNewReplayArchivesShareRepeatedObjects(t *testing.T) {
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "shared")

	stored := readStoredReplayArchive(t, store, matchID)
	payload, err := decodeReplayArchive(stored.Payload)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Version != 2 || payload.SchemaVersion != 2 {
		t.Fatalf("archive version = %d (payload %d), want 2", stored.Version, payload.SchemaVersion)
	}
	// Four frames hold 3, 4, 4 and 3 objects. Only the creature's tapped state
	// changes between them, so there are 5 distinct states.
	if stored.Objects != 14 || len(payload.Objects) != 5 {
		t.Fatalf("archive has %d objects in %d states, want 14 in 5", stored.Objects, len(payload.Objects))
	}
}

func TestMaintenanceConvertsVersion1Archives(t *testing.T) {
	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "convert")
	if err := store.RefreshMatchAnalytics(ctx, matchID); err != nil {
		t.Fatal(err)
	}
	downgradeReplayArchive(t, store, matchID)
	before := readStoredReplayArchive(t, store, matchID)
	replay, err := store.ListMatchReplayFrames(ctx, matchID)
	if err != nil {
		t.Fatalf("load version 1 replay: %v", err)
	}
	if len(replay) != 4 || len(replay[1].Objects) != 4 {
		t.Fatalf("version 1 replay did not load in full: %d frames", len(replay))
	}

	result, err := store.RunMaintenance(ctx)
	if err != nil {
		t.Fatalf("RunMaintenance: %v", err)
	}
	if result.ArchivesConverted != 1 || result.AnalyticsRefreshed != 0 {
		t.Fatalf("converted %d and refreshed %d, want 1 and 0", result.ArchivesConverted, result.AnalyticsRefreshed)
	}
	after := readStoredReplayArchive(t, store, matchID)
	if after.Version != 2 {
		t.Fatalf("archive version = %d, want 2", after.Version)
	}
	if after.UpdatedAt != before.UpdatedAt || after.Frames != before.Frames || after.Objects != before.Objects {
		t.Fatalf("conversion changed more than the format: %+v -> %+v", before, after)
	}
	converted, err := store.ListMatchReplayFrames(ctx, matchID)
	if err != nil {
		t.Fatalf("load converted replay: %v", err)
	}
	if !reflect.DeepEqual(replay, converted) {
		t.Fatal("the replay changed when its archive was converted")
	}

	result, err = store.RunMaintenance(ctx)
	if err != nil {
		t.Fatalf("second RunMaintenance: %v", err)
	}
	if result.ArchivesConverted != 0 || result.AnalyticsRefreshed != 0 {
		t.Fatalf("second pass converted %d and refreshed %d, want nothing to do", result.ArchivesConverted, result.AnalyticsRefreshed)
	}
}

func TestConversionLeavesArchivesItCannotCopyExactly(t *testing.T) {
	for name, raw := range map[string]string{
		"unknown object field": `{"schemaVersion":1,"frames":[{"id":1,"objects":[{"id":1,"instanceId":7,"cardId":8,"zoneType":"hand","fromTheFuture":true}]}]}`,
		"unknown frame field":  `{"schemaVersion":1,"frames":[{"id":1,"fromTheFuture":[1]}]}`,
		"not JSON":             `{"schemaVersion":1,"frames":[`,
		"mislabelled version":  `{"schemaVersion":3,"frames":[]}`,
	} {
		t.Run(name, func(t *testing.T) {
			ctx := context.Background()
			store := newReplayArchiveTestStore(t)
			badID := setupArchivedTestMatch(t, store, "bad")
			goodID := setupArchivedTestMatch(t, store, "good")
			downgradeReplayArchive(t, store, goodID)
			original := storeVersion1Archive(t, store, badID, []byte(raw))

			converted, _, err := store.convertReplayArchives(ctx, false)
			if err != nil {
				t.Fatalf("convertReplayArchives: %v", err)
			}
			if converted != 1 {
				t.Fatalf("converted %d archives, want only the good one", converted)
			}
			if got := readStoredReplayArchive(t, store, badID); got.Version != 1 || !bytes.Equal(got.Payload, original) {
				t.Fatal("an archive that could not be converted was changed")
			}
			if got := readStoredReplayArchive(t, store, goodID); got.Version != 2 {
				t.Fatal("one bad archive stopped the others from converting")
			}
		})
	}
}

func TestConversionKeepsAnArchiveThatChangedMeanwhile(t *testing.T) {
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "race")
	stale := downgradeReplayArchive(t, store, matchID)
	replacement, err := convertReplayArchive(stale)
	if err != nil {
		t.Fatal(err)
	}
	newer := storeVersion1Archive(t, store, matchID, []byte(`{"schemaVersion":1,"frames":[{"id":1}]}`))

	stored, err := store.storeConvertedReplayArchive(context.Background(), matchID, stale, replacement)
	if err != nil {
		t.Fatal(err)
	}
	if got := readStoredReplayArchive(t, store, matchID); stored || !bytes.Equal(got.Payload, newer) {
		t.Fatal("a conversion of the older archive replaced a newer one")
	}
}

func TestConversionPausesForALiveMatch(t *testing.T) {
	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "waiting")
	downgradeReplayArchive(t, store, matchID)
	now := nowUTC()
	if _, err := store.db.Exec(`
		INSERT INTO matches (arena_match_id, started_at, created_at, updated_at) VALUES ('live', ?, ?, ?)
	`, now, now, now); err != nil {
		t.Fatal(err)
	}

	converted, paused, err := store.convertReplayArchives(ctx, true)
	if err != nil || converted != 0 || !paused {
		t.Fatalf("during a match: converted=%d paused=%v err=%v, want a pause", converted, paused, err)
	}
	mustExec(t, store.db, `UPDATE matches SET result = 'win' WHERE arena_match_id = 'live'`)
	converted, paused, err = store.convertReplayArchives(ctx, true)
	if err != nil || converted != 1 || paused {
		t.Fatalf("after the match: converted=%d paused=%v err=%v, want 1 converted", converted, paused, err)
	}
}

// Ingest must be able to write between conversions, so nothing but storing a
// result may need the write slot.
func TestConversionTakesTheWriteSlotOnlyToStore(t *testing.T) {
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "slot")
	downgradeReplayArchive(t, store, matchID)

	release, err := store.AcquireWriter(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	_, _, err = store.convertReplayArchives(ctx, false)
	release()
	if err == nil {
		t.Fatal("a conversion was stored while another writer held the slot")
	}
	if got := readStoredReplayArchive(t, store, matchID); got.Version != 1 {
		t.Fatal("the archive changed without the write slot")
	}
	if _, _, err := store.convertReplayArchives(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	if got := readStoredReplayArchive(t, store, matchID); got.Version != 2 {
		t.Fatal("the archive was not converted once the slot was free")
	}
}

func TestNewFramesMergeIntoAVersion1Archive(t *testing.T) {
	ctx := context.Background()
	store := newReplayArchiveTestStore(t)
	matchID := setupArchivedTestMatch(t, store, "merge")
	downgradeReplayArchive(t, store, matchID)
	tx := mustBeginTx(t, store)
	insertReplayTestFrame(t, store, tx, "merge", 2, 10, 1, `{"1":20,"2":20}`, replayTestObjects(1))
	if _, err := store.ArchiveMatchReplay(ctx, tx, "merge"); err != nil {
		t.Fatal(err)
	}
	mustCommit(t, tx)

	if got := readStoredReplayArchive(t, store, matchID); got.Version != 2 || got.Frames != 5 || got.Objects != 17 {
		t.Fatalf("merged archive = version %d, %d frames, %d objects; want 2, 5, 17", got.Version, got.Frames, got.Objects)
	}
	frames, _, err := loadReplayArchivePayload(ctx, store.db, matchID)
	if err != nil {
		t.Fatal(err)
	}
	// Game 2 opens with the same object states as game 1. Changing one of them
	// must not reach the other game through the shared list.
	frames[3].Objects[0].IsCopy = true
	if frames[0].Objects[0].IsCopy {
		t.Fatal("loaded frames share their objects")
	}
}

func TestReplayArchiveRejectsBadObjectRefs(t *testing.T) {
	for _, refs := range []string{"[1]", "[-1]"} {
		raw := `{"schemaVersion":2,"objects":[{"instanceId":7,"cardId":8,"zoneType":"hand"}],"frames":[{"id":1,"objectRefs":` + refs + `}]}`
		_, err := decodeReplayArchive(getZstdEncoder().EncodeAll([]byte(raw), nil))
		if err == nil || !strings.Contains(err.Error(), "decode match replay archive") {
			t.Fatalf("refs %s: err = %v, want a decode error", refs, err)
		}
	}
}
