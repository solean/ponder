package ingest

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/solean/ponder/internal/model"
)

type logBusinessEvent struct {
	EventType     int64   `json:"EventType"`
	EventTime     string  `json:"EventTime"`
	EventName     string  `json:"EventName"`
	EventID       string  `json:"EventId"`
	DraftID       string  `json:"DraftId"`
	MatchID       string  `json:"MatchId"`
	SeatID        int64   `json:"SeatId"`
	SeatNumber    int64   `json:"SeatNumber"`
	TeamID        int64   `json:"TeamId"`
	WinningTeamID int64   `json:"WinningTeamId"`
	WinningReason string  `json:"WinningReason"`
	TurnCount     int64   `json:"TurnCount"`
	SecondsCount  int64   `json:"SecondsCount"`
	PackNumber    int64   `json:"PackNumber"`
	PickNumber    int64   `json:"PickNumber"`
	PickGrpID     int64   `json:"PickGrpId"`
	CardsInPack   []int64 `json:"CardsInPack"`
}

type roomPlayer struct {
	UserID       string `json:"userId"`
	PlayerName   string `json:"playerName"`
	SystemSeatID int64  `json:"systemSeatId"`
	TeamID       int64  `json:"teamId"`
	EventID      string `json:"eventId"`
}

type roomResultEntry struct {
	Scope         string `json:"scope"`
	Result        string `json:"result"`
	WinningTeamID int64  `json:"winningTeamId"`
	Reason        string `json:"reason"`
}

type roomStateEnvelope struct {
	Timestamp                      string `json:"timestamp"`
	MatchGameRoomStateChangedEvent *struct {
		GameRoomInfo *struct {
			GameRoomConfig *struct {
				MatchID         string       `json:"matchId"`
				ReservedPlayers []roomPlayer `json:"reservedPlayers"`
			} `json:"gameRoomConfig"`
			StateType        string `json:"stateType"`
			FinalMatchResult *struct {
				MatchID              string            `json:"matchId"`
				MatchCompletedReason string            `json:"matchCompletedReason"`
				ResultList           []roomResultEntry `json:"resultList"`
			} `json:"finalMatchResult"`
			Players []roomPlayer `json:"players"`
		} `json:"gameRoomInfo"`
	} `json:"matchGameRoomStateChangedEvent"`
}

// archiveCompletedMatchReplay compacts a finished match's replay frame rows
// into the compressed archive so the row tables only ever hold live matches,
// and queues analytics to be derived after the ingest batch commits.
func (p *Parser) archiveCompletedMatchReplay(ctx context.Context, tx *sql.Tx, state *parseState, arenaMatchID, result string) error {
	if result != "win" && result != "loss" && result != "draw" {
		return nil
	}
	if _, err := p.store.ArchiveMatchReplay(ctx, tx, arenaMatchID); err != nil {
		return err
	}
	if !state.reconstructingCheckpoint {
		var matchID int64
		if err := tx.QueryRowContext(ctx, `SELECT id FROM matches WHERE arena_match_id = ?`, arenaMatchID).Scan(&matchID); err != nil {
			return fmt.Errorf("lookup completed match for analytics: %w", err)
		}
		if state.analyticsMatches == nil {
			state.analyticsMatches = make(map[int64]struct{})
		}
		state.analyticsMatches[matchID] = struct{}{}
	}
	return nil
}

// ParseFile still holds the writer slot here, but its transaction must be
// committed: RefreshMatchAnalytics reads the replay and opens its own write tx.
func (p *Parser) refreshCompletedMatchAnalytics(ctx context.Context, state *parseState) error {
	matchIDs := make([]int64, 0, len(state.analyticsMatches))
	for matchID := range state.analyticsMatches {
		matchIDs = append(matchIDs, matchID)
	}
	sort.Slice(matchIDs, func(i, j int) bool { return matchIDs[i] < matchIDs[j] })
	for _, matchID := range matchIDs {
		if err := p.store.RefreshMatchAnalytics(ctx, matchID); err != nil {
			return fmt.Errorf("refresh analytics after ingest for match %d: %w", matchID, err)
		}
		delete(state.analyticsMatches, matchID)
	}
	return nil
}

func parseRoomTimestamp(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	v, err := strconv.ParseInt(raw, 10, 64)
	if err != nil {
		return ""
	}

	var ts time.Time
	switch {
	case v >= 1_000_000_000_000 && v < 10_000_000_000_000:
		ts = time.UnixMilli(v)
	case v >= 1_000_000_000 && v < 10_000_000_000:
		ts = time.Unix(v, 0)
	default:
		return ""
	}
	return ts.UTC().Format(time.RFC3339Nano)
}

func roomEventName(players []roomPlayer) string {
	for _, pl := range players {
		eventID := strings.TrimSpace(pl.EventID)
		if eventID != "" {
			return eventID
		}
	}
	return ""
}

func normalizeWinningReason(reason string) string {
	reason = strings.TrimSpace(reason)
	reason = strings.TrimPrefix(reason, "ResultReason_")
	reason = strings.TrimPrefix(reason, "WinningReason_")
	return reason
}

func chooseMatchResult(results []roomResultEntry) (int64, string) {
	return chooseResultForScope(results, "MatchScope_Match")
}

func chooseGameResult(results []roomResultEntry) (int64, string) {
	return chooseResultForScope(results, "MatchScope_Game")
}

func chooseResultForScope(results []roomResultEntry, preferredScope string) (int64, string) {
	var preferredTeamID int64
	var preferredReason string
	var fallbackTeamID int64
	var fallbackReason string
	preferredScope = strings.TrimSpace(preferredScope)
	for _, r := range results {
		if r.WinningTeamID <= 0 {
			continue
		}
		reason := normalizeWinningReason(r.Reason)
		if preferredScope != "" && strings.EqualFold(strings.TrimSpace(r.Scope), preferredScope) {
			preferredTeamID = r.WinningTeamID
			preferredReason = reason
		}
		fallbackTeamID = r.WinningTeamID
		fallbackReason = reason
	}
	if preferredTeamID > 0 {
		return preferredTeamID, preferredReason
	}
	return fallbackTeamID, fallbackReason
}

func (p *Parser) handleRoomStateJSON(ctx context.Context, tx *sql.Tx, stats *model.ParseStats, logPath string, lineNo, byteOffset int64, line string, state *parseState) error {
	var env roomStateEnvelope
	if err := json.Unmarshal([]byte(line), &env); err != nil {
		return nil
	}
	if env.MatchGameRoomStateChangedEvent == nil || env.MatchGameRoomStateChangedEvent.GameRoomInfo == nil || env.MatchGameRoomStateChangedEvent.GameRoomInfo.GameRoomConfig == nil {
		return nil
	}

	info := env.MatchGameRoomStateChangedEvent.GameRoomInfo
	config := info.GameRoomConfig
	if config.MatchID == "" || p.deletedMatch(config.MatchID) {
		return nil
	}

	players := info.Players
	if len(config.ReservedPlayers) > 0 {
		players = config.ReservedPlayers
	}

	eventName := roomEventName(config.ReservedPlayers)
	if eventName == "" {
		eventName = roomEventName(players)
	}
	matchTS := parseRoomTimestamp(env.Timestamp)

	selfSeen := false
	var selfSeatID int64
	var selfTeamID int64
	opponentName := ""
	opponentUserID := ""
	personaID := strings.TrimSpace(state.personaID)

	for _, pl := range players {
		playerUserID := strings.TrimSpace(pl.UserID)
		playerName := strings.TrimSpace(pl.PlayerName)

		if personaID != "" && playerUserID == personaID {
			selfSeen = true
			if pl.SystemSeatID > 0 {
				selfSeatID = pl.SystemSeatID
			}
			if pl.TeamID > 0 {
				selfTeamID = pl.TeamID
			}
			if playerName != "" && playerName != state.playerName {
				state.playerName = playerName
				if p.rememberPlayerName(personaID, playerName) {
					if err := p.store.SavePlayerName(ctx, tx, personaID, playerName); err != nil {
						return err
					}
				}
			}
			continue
		}
		if opponentName == "" {
			// Avoid ever setting self as opponent by name when known.
			if state.playerName != "" && strings.EqualFold(playerName, strings.TrimSpace(state.playerName)) {
				continue
			}
			opponentName = playerName
			opponentUserID = playerUserID
		}
	}

	if _, err := p.store.UpsertMatchStart(ctx, tx, config.MatchID, eventName, selfSeatID, matchTS); err != nil {
		return err
	}
	matchCompleted := strings.EqualFold(strings.TrimSpace(info.StateType), "MatchGameRoomStateType_MatchCompleted")
	if !matchCompleted || state.activeMatchID == "" {
		// A late completion for the previous match must not take over from the
		// one Arena is already connecting to, or drop its pending deck.
		state.activateMatch(config.MatchID)
	}
	state.rememberSelfSeat(config.MatchID, selfSeatID)
	if eventName != "" {
		linked := false
		if arenaDeckID := state.eventDeck(eventName); arenaDeckID != "" {
			linked, _ = p.store.LinkMatchToDeckByArenaDeckID(ctx, tx, config.MatchID, arenaDeckID, "event_deck")
		}
		if !linked {
			_ = p.store.LinkMatchToLatestDeckByEvent(ctx, tx, config.MatchID, eventName, "room_state")
		}
	}

	if selfSeen && (strings.TrimSpace(opponentName) != "" || strings.TrimSpace(opponentUserID) != "") {
		if err := p.store.UpdateMatchOpponent(ctx, tx, config.MatchID, opponentName, opponentUserID); err != nil {
			return err
		}
	}

	if matchCompleted {
		state.clearPendingGameDeckForMatch(config.MatchID)
	}
	if matchCompleted && selfTeamID > 0 && info.FinalMatchResult != nil {
		winningTeamID, reason := chooseMatchResult(info.FinalMatchResult.ResultList)
		if winningTeamID > 0 {
			if _, result, changed, err := p.store.UpdateMatchEnd(ctx, tx, config.MatchID, selfTeamID, winningTeamID, 0, 0, reason, matchTS); err != nil {
				return err
			} else if err := p.queueCompletedMatchIfRankPending(ctx, tx, config.MatchID, result, changed); err != nil {
				return err
			} else if err := p.archiveCompletedMatchReplay(ctx, tx, state, config.MatchID, result); err != nil {
				return err
			}
		}
	}

	if matchCompleted {
		// Nothing after MatchCompleted reads this match's GRE state; in real
		// logs the next GRE message is the following match's ConnectResp.
		state.forgetMatch(config.MatchID)
	}

	if stored, err := p.store.InsertRawEvent(ctx, tx, logPath, lineNo, byteOffset, "room_state", "matchGameRoomStateChangedEvent", "", nil, ""); err != nil {
		return err
	} else if stored {
		stats.RawEventsStored++
	}
	stats.MatchesUpserted++
	return nil
}
