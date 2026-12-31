package ingest

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/solean/ponder/internal/checkpoint"
	"github.com/solean/ponder/internal/db"
)

func TestDeleteAllDataResumesWithoutDeletedContext(t *testing.T) {
	ctx := context.Background()
	database, store, path := checkpointDatabase(t)
	parser := NewParser(store)
	parse := func(lines ...string) {
		t.Helper()
		if err := writeLogLines(path, lines, true); err != nil {
			t.Fatal(err)
		}
		stats, err := parser.ParseFile(ctx, path, true)
		if err != nil || stats.LinesRead != int64(len(lines)) {
			t.Fatalf("read %d lines, want %d: %v", stats.LinesRead, len(lines), err)
		}
	}

	fixture := checkpointFixture()
	if err := os.WriteFile(path, nil, 0600); err != nil {
		t.Fatal(err)
	}
	parse(fixture[0], checkpointCompletedMatch("finished", "self-user"), fixture[1], fixture[2], "<== RankGetCombinedRankInfo(pending)")
	before, err := store.GetIngestCursor(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.DeleteAllData(ctx); err != nil {
		t.Fatal(err)
	}
	after, err := store.GetIngestCursor(ctx, path)
	if err != nil || after != before {
		t.Fatalf("cursor after delete = %+v, want %+v: %v", after, before, err)
	}
	saved, err := store.GetIngestState(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	var wire parseCheckpoint
	if !checkpoint.Decode(saved.ContextJSON, &wire) || !reflect.DeepEqual(wire, parseCheckpoint{Version: checkpoint.Version}) {
		t.Fatal("delete must leave an explicitly empty checkpoint, not a legacy cursor or game state")
	}
	parse() // An idle poll on the same parser must forget the account and rank queue.
	if parser.PersonaID() != "" || parser.playerName != "" || parser.playerNamePersonaID != "" || len(parser.pendingCompletedMatches) != 0 {
		t.Fatal("parser retained a deleted identity or rank queue")
	}

	// Reopen the database as on launch, then consume a suffix from the rotated log.
	if err := database.Close(); err != nil {
		t.Fatal(err)
	}
	database, err = db.Open(filepath.Join(filepath.Dir(path), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	store = db.NewStore(database)
	parser = NewParser(store)
	previous := filepath.Join(filepath.Dir(path), "Player-prev.log")
	if err := os.Rename(path, previous); err != nil {
		t.Fatal(err)
	}
	path = previous
	parse(`{"constructedLevel":2}`, fixture[3], connectingToMatchPrefix+"match-context", fixture[1], fixture[2])
	parser = NewParser(store)
	parse(checkpointCompletedMatch("finished", "self-user"), checkpointCompletedMatch("match-context", "self-user"),
		`[UnityCrossThreadLogger]==> LogBusinessEvents {"id":"end","request":{"EventType":4,"MatchId":"match-context","TeamId":2,"WinningTeamId":1}}`)
	for _, table := range []string{"matches", "match_replay_frames", "events_raw", "match_rank_snapshots"} {
		var count int
		if err := database.QueryRow("SELECT COUNT(*) FROM " + table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s after deleted match continued = %d rows: %v", table, count, err)
		}
	}
	if parser.PersonaID() != "" || parser.playerName != "" || len(parser.pendingCompletedMatches) != 0 {
		t.Fatal("old log prefix restored deleted account or rank state")
	}

	// A fresh login and match must still collect results and rank, even when
	// Arena sends a late result from the deleted match in between.
	parse(`{"clientId":"next-user","screenName":"New"}`, strings.NewReplacer("match-context", "next", "self-user", "next-user").Replace(fixture[1]),
		checkpointCompletedMatch("match-context", "self-user"), checkpointCompletedMatch("next", "next-user"),
		"<== RankGetCombinedRankInfo(new)", `{"constructedLevel":7}`)
	var matches, level int
	if err := database.QueryRow(`SELECT COUNT(*) FROM matches`).Scan(&matches); err != nil || matches != 1 {
		t.Fatalf("got %d matches, want only the new match: %v", matches, err)
	}
	if err := database.QueryRow(`SELECT constructed_level FROM match_rank_snapshots r JOIN matches m ON m.id=r.match_id
		WHERE m.arena_match_id='next' AND m.persona_id='next-user' AND m.result='loss'`).Scan(&level); err != nil || level != 7 {
		t.Fatalf("new match rank = %d: %v", level, err)
	}
}

func TestDeleteAfterCompletedMatch(t *testing.T) {
	ctx := context.Background()
	database, store, path := checkpointDatabase(t)
	result := checkpointCompletedMatch("finished", "self-user")
	lines := []string{checkpointFixture()[0], result, "<== RankGetCombinedRankInfo(done)", `{"constructedLevel":3}`}
	if err := writeLogLines(path, lines, false); err != nil {
		t.Fatal(err)
	}
	if stats, err := NewParser(store).ParseFile(ctx, path, true); err != nil || stats.RankSnapshots != 1 {
		t.Fatalf("initial rank snapshots = %d: %v", stats.RankSnapshots, err)
	}
	for range 2 {
		if err := store.DeleteAllData(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if err := writeLogLines(path, []string{result}, true); err != nil {
		t.Fatal(err)
	}
	parser := NewParser(store)
	if stats, err := parser.ParseFile(ctx, path, true); err != nil || stats.LinesRead != 1 || stats.MatchesUpserted != 0 {
		t.Fatalf("resuming a completed match: %+v, %v", stats, err)
	}
	var count int
	if err := database.QueryRow("SELECT COUNT(*) FROM matches").Scan(&count); err != nil || count != 0 {
		t.Fatalf("duplicate result recreated a match: %d, %v", count, err)
	}
	// Deliberately importing the file from the beginning still works.
	if stats, err := parser.ParseFile(ctx, path, false); err != nil || stats.RankSnapshots != 1 {
		t.Fatalf("explicit reimport: %+v, %v", stats, err)
	}
}
