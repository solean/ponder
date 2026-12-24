package ingest

import (
	"context"
	"database/sql"
	"fmt"
	"maps"
	"testing"
)

func connectingLine(matchID string) string {
	return "[UnityCrossThreadLogger]Connecting to matchId " + matchID
}

func connectRespLine(cardID int64) string {
	return fmt.Sprintf(`{"timestamp":"1785082945100","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_ConnectResp","systemSeatIds":[2],"connectResp":{"deckMessage":{"deckCards":[%d],"sideboardCards":[900]}}}]}}`, cardID)
}

func roomPlayingLine(matchID string) string {
	return fmt.Sprintf(`{"timestamp":"1785082945200","matchGameRoomStateChangedEvent":{"gameRoomInfo":{"gameRoomConfig":{"matchId":%q,"reservedPlayers":[{"userId":"opp-user","playerName":"Opp","systemSeatId":1,"teamId":1,"eventId":"Traditional_Ladder"},{"userId":"self-user","playerName":"Self","systemSeatId":2,"teamId":2,"eventId":"Traditional_Ladder"}]},"stateType":"MatchGameRoomStateType_Playing"}}}`, matchID)
}

func fullStateLine(matchID string, game int) string {
	return fmt.Sprintf(`{"timestamp":"1785082945300","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_GameStateMessage","systemSeatIds":[2],"gameStateMessage":{"type":"GameStateType_Full","gameStateId":1,"gameInfo":{"matchID":%q,"gameNumber":%d,"stage":"GameStage_Start"}}}]}}`, matchID, game)
}

func submitDeckLines(cardID int64) []string {
	return []string{
		`[UnityCrossThreadLogger]7/26/2026 9:26:47 AM: self-user to Match: ClientToGremessage`,
		fmt.Sprintf(`{"payload":{"type":"ClientMessageType_SubmitDeckResp","submitDeckResp":{"deck":{"deckCards":[%d],"sideboardCards":[900]}}}}`, cardID),
	}
}

// matchStartLines is the order Arena logs a match start in: the ConnectResp
// comes before anything but the connecting line names the match.
func matchStartLines(matchID string, cardID int64) []string {
	return []string{
		connectingLine(matchID),
		connectRespLine(cardID),
		roomPlayingLine(matchID),
		fullStateLine(matchID, 1),
	}
}

func logOf(parts ...any) []string {
	lines := []string{`{"clientId":"self-user","screenName":"Self"}`}
	for _, part := range parts {
		switch part := part.(type) {
		case string:
			lines = append(lines, part)
		case []string:
			lines = append(lines, part...)
		}
	}
	return lines
}

// savedGameDecks maps "<match>:<game>" to the single main-deck card each
// fixture deck holds.
func savedGameDecks(t *testing.T, database *sql.DB) map[string]int64 {
	t.Helper()
	rows, err := database.Query(`
		SELECT m.arena_match_id || ':' || s.game_number, c.card_id
		FROM match_game_deck_snapshots s
		JOIN matches m ON m.id = s.match_id
		JOIN match_game_deck_snapshot_cards c ON c.snapshot_id = s.id AND c.section = 'main'
	`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	decks := make(map[string]int64)
	for rows.Next() {
		var key string
		var cardID int64
		if err := rows.Scan(&key, &cardID); err != nil {
			t.Fatal(err)
		}
		decks[key] = cardID
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return decks
}

func TestConnectDeckIsSavedToItsMatch(t *testing.T) {
	for _, tc := range []struct {
		name  string
		lines []string
		want  map[string]int64
	}{
		{
			name:  "connect response before room state",
			lines: logOf(matchStartLines("match-a", 101)),
			want:  map[string]int64{"match-a:1": 101},
		},
		{
			name:  "back-to-back matches",
			lines: logOf(matchStartLines("match-a", 101), matchCompletedLine("match-a"), matchStartLines("match-b", 201)),
			want:  map[string]int64{"match-a:1": 101, "match-b:1": 201},
		},
		{
			name:  "previous match abandoned without a completion",
			lines: logOf(matchStartLines("match-a", 101), matchStartLines("match-b", 201)),
			want:  map[string]int64{"match-a:1": 101, "match-b:1": 201},
		},
		{
			name: "previous match completes after the next connects",
			lines: logOf(matchStartLines("match-a", 101),
				connectingLine("match-b"), matchCompletedLine("match-a"),
				connectRespLine(201), roomPlayingLine("match-b"), fullStateLine("match-b", 1)),
			want: map[string]int64{"match-a:1": 101, "match-b:1": 201},
		},
		{
			name: "previous match completes after the next connect response",
			lines: logOf(matchStartLines("match-a", 101),
				connectingLine("match-b"), connectRespLine(201), matchCompletedLine("match-a"),
				roomPlayingLine("match-b"), fullStateLine("match-b", 1)),
			want: map[string]int64{"match-a:1": 101, "match-b:1": 201},
		},
		{
			name: "room state before connect response",
			lines: logOf(roomPlayingLine("match-a"), connectRespLine(101), fullStateLine("match-a", 1),
				matchCompletedLine("match-a"),
				roomPlayingLine("match-b"), connectRespLine(201), fullStateLine("match-b", 1)),
			want: map[string]int64{"match-a:1": 101, "match-b:1": 201},
		},
		{
			name: "without a connecting line the deck is dropped, not misfiled",
			lines: logOf(matchStartLines("match-a", 101), matchCompletedLine("match-a"),
				connectRespLine(201), roomPlayingLine("match-b"), fullStateLine("match-b", 1)),
			want: map[string]int64{"match-a:1": 101},
		},
		{
			name:  "later games use submitted decks",
			lines: logOf(matchStartLines("match-a", 101), submitDeckLines(102), fullStateLine("match-a", 2), submitDeckLines(103), fullStateLine("match-a", 3)),
			want:  map[string]int64{"match-a:1": 101, "match-a:2": 102, "match-a:3": 103},
		},
		{
			name:  "reconnect during game 1",
			lines: logOf(matchStartLines("match-a", 101), matchStartLines("match-a", 101), submitDeckLines(102), fullStateLine("match-a", 2)),
			want:  map[string]int64{"match-a:1": 101, "match-a:2": 102},
		},
		{
			name: "reconnect during game 2 keeps the submitted deck",
			lines: logOf(matchStartLines("match-a", 101), submitDeckLines(102), fullStateLine("match-a", 2),
				connectingLine("match-a"), connectRespLine(101), roomPlayingLine("match-a"), fullStateLine("match-a", 2)),
			want: map[string]int64{"match-a:1": 101, "match-a:2": 102},
		},
		{
			name: "reconnect between games keeps the submitted deck",
			lines: logOf(matchStartLines("match-a", 101), submitDeckLines(102),
				connectingLine("match-a"), connectRespLine(101), roomPlayingLine("match-a"), fullStateLine("match-a", 2)),
			want: map[string]int64{"match-a:1": 101, "match-a:2": 102},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			database, store, logPath := checkpointDatabase(t)
			if err := writeLogLines(logPath, tc.lines, false); err != nil {
				t.Fatal(err)
			}
			if _, err := NewParser(store).ParseFile(ctx, logPath, false); err != nil {
				t.Fatal(err)
			}
			if got := savedGameDecks(t, database); !maps.Equal(got, tc.want) {
				t.Fatalf("saved decks = %v, want %v", got, tc.want)
			}
		})
		// Restart the app after every line: each resume starts mid-match from
		// the saved offset and only has the checkpoint to go on.
		t.Run(tc.name+", resumed at every line", func(t *testing.T) {
			ctx := context.Background()
			database, store, logPath := checkpointDatabase(t)
			for i, line := range tc.lines {
				if err := writeLogLines(logPath, []string{line}, i > 0); err != nil {
					t.Fatal(err)
				}
				if _, err := NewParser(store).ParseFile(ctx, logPath, true); err != nil {
					t.Fatal(err)
				}
			}
			if got := savedGameDecks(t, database); !maps.Equal(got, tc.want) {
				t.Fatalf("saved decks = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestConnectingLineOnlyDropsOtherMatchesState(t *testing.T) {
	ctx := context.Background()
	database, store, logPath := checkpointDatabase(t)
	parse := func(lines []string, appendMode bool) (*parseState, []string) {
		t.Helper()
		if err := writeLogLines(logPath, lines, appendMode); err != nil {
			t.Fatal(err)
		}
		if _, err := NewParser(store).ParseFile(ctx, logPath, true); err != nil {
			t.Fatal(err)
		}
		return checkpointMatchIDs(t, store, logPath)
	}

	parse(logOf(matchStartLines("match-a", 101)), false)
	state, _ := parse([]string{connectingLine("match-a")}, true)
	if state.selfSeat("match-a") != 2 || state.gameNumber("match-a") != 1 || state.replayState("match-a", 1) == nil {
		t.Fatal("reconnecting to the running match dropped its state")
	}

	// match-a's result still lands when it arrives after match-b connects.
	state, ids := parse([]string{connectingLine("match-b"), matchCompletedLine("match-a")}, true)
	if state.activeMatchID != "match-b" || len(ids) != 0 {
		t.Fatalf("active match = %q with state for %v, want match-b and none", state.activeMatchID, ids)
	}
	var result string
	if err := database.QueryRow(`SELECT result FROM matches WHERE arena_match_id = 'match-a'`).Scan(&result); err != nil {
		t.Fatal(err)
	}
	if result != "loss" {
		t.Fatalf("match-a result = %q, want loss", result)
	}
}
