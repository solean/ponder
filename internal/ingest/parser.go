package ingest

import (
	"bufio"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/solean/ponder/internal/checkpoint"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

var (
	reOutgoing          = regexp.MustCompile(`^\[UnityCrossThreadLogger\]==>\s+([A-Za-z0-9_]+)\s+(.*)$`)
	reComplete          = regexp.MustCompile(`^<==\s+([A-Za-z0-9_]+)\(([^)]*)\)`)
	rePersonaPlain      = regexp.MustCompile(`"PersonaId":"([A-Za-z0-9_\-]+)"`)
	rePersonaEscaped    = regexp.MustCompile(`\\\"PersonaId\\\":\\\"([A-Za-z0-9_\-]+)\\\"`)
	rePersonaMatchTo    = regexp.MustCompile(`Match to ([A-Za-z0-9_\-]+):`)
	reClientID          = regexp.MustCompile(`"clientId"\s*:\s*"([A-Za-z0-9_\-]+)"`)
	reScreenName        = regexp.MustCompile(`"screenName"\s*:\s*"([^"]+)"`)
	reUnityLogTimestamp = regexp.MustCompile(`^\[UnityCrossThreadLogger\](\d{1,2}/\d{1,2}/\d{4} \d{1,2}:\d{2}:\d{2} (?:AM|PM))(.*)$`)
)

type Parser struct {
	store      *db.Store
	stateMu    sync.Mutex
	personaID  string
	playerName string
	// playerNamePersonaID is the account playerName was last saved for.
	playerNamePersonaID     string
	pendingCompletedMatches []string
	deletedMatches          checkpoint.DeletedMatches
	historicalReplayLogs    map[string]bool
	headerZones             [headerKindCount]headerZone
	// headerLoc overrides time.Local for header times; tests pin it.
	headerLoc *time.Location
}

func NewParser(store *db.Store) *Parser {
	parser := &Parser{
		store: store,
	}

	if store != nil {
		if playerName, err := store.PlayerName(context.Background()); err == nil {
			parser.playerName = playerName
		}
	}

	return parser
}

type parseState struct {
	// History writes that don't have their own ParseStats counter.
	historyChanged bool
	// Legacy prefix recovery must not hydrate old diffs from newer stored frames.
	reconstructingCheckpoint bool
	// Analytics read committed replay data. This batch-local set is drained
	// after commit and is deliberately excluded from parser checkpoints.
	analyticsMatches map[int64]struct{}
	// personaRowsSince marks where the open batch's rows begin, so they can be
	// tagged with the account that was active while they were written. Batch
	// local like analyticsMatches; nil outside a live ingest transaction.
	personaRowsSince          db.PersonaWatermarks
	personaID                 string
	playerName                string
	activeMatchID             string
	selfSeatByMatch           map[string]int64
	turnByMatch               map[string]int64
	activePlayerByMatch       map[string]int64
	phaseByMatch              map[string]string
	zoneTypeByMatch           map[string]map[int64]string
	zoneVisibilityByMatch     map[string]map[int64]string
	zoneOwnerSeatByMatch      map[string]map[int64]int64
	gameNumberByMatch         map[string]int64
	deckByEvent               map[string]string
	replayByMatchGame         map[string]*replayPublicState
	lastUnityLogTimestamp     string
	lastClockAnchor           time.Time
	lastClockAnchorLine       int64
	pendingSuffixedHeader     time.Time
	pendingResponseMethod     string
	pendingResponseRequestID  string
	pendingResponseObservedAt string
	collectingClientGREJSON   bool
	clientGREJSON             strings.Builder
	pendingGameDeckSnapshot   *pendingGameDeckSnapshot
}

const (
	// connectingToMatchPrefix precedes the match ID Arena logs when it opens a
	// match connection, before that connection's first GRE message.
	connectingToMatchPrefix = "[UnityCrossThreadLogger]Connecting to matchId "

	deckSourceConnect = "gre_connect"
	deckSourceSubmit  = "gre_submit_deck"
)

type pendingGameDeckSnapshot struct {
	MainCardIDs      []int64
	SideboardCardIDs []int64
	ObservedAt       string
	Source           string
	ArenaMatchID     string
	ExpectedGame     int64
}

const maxClientGREJSONBytes = 4 * 1024 * 1024

func (s *parseState) beginClientGREJSON() {
	s.collectingClientGREJSON = true
	s.clientGREJSON.Reset()
}

func (s *parseState) clearClientGREJSON() {
	s.collectingClientGREJSON = false
	s.clientGREJSON.Reset()
}

func (s *parseState) rememberPendingGameDeckSnapshot(
	deck greDeck,
	observedAt, source, arenaMatchID string,
	expectedGame int64,
) {
	if len(deck.DeckCards) == 0 {
		return
	}
	arenaMatchID = strings.TrimSpace(arenaMatchID)
	if arenaMatchID == "" {
		return
	}
	if pending := s.pendingGameDeckSnapshot; pending != nil && source == deckSourceConnect &&
		pending.Source == deckSourceSubmit && pending.ArenaMatchID == arenaMatchID {
		// Reconnecting between games must not discard the list already
		// submitted for the next one.
		return
	}
	s.pendingGameDeckSnapshot = &pendingGameDeckSnapshot{
		MainCardIDs:      append([]int64(nil), deck.DeckCards...),
		SideboardCardIDs: append([]int64(nil), deck.SideboardCards...),
		ObservedAt:       strings.TrimSpace(observedAt),
		Source:           strings.TrimSpace(source),
		ArenaMatchID:     arenaMatchID,
		ExpectedGame:     expectedGame,
	}
}

func (s *parseState) activateMatch(arenaMatchID string) {
	arenaMatchID = strings.TrimSpace(arenaMatchID)
	if arenaMatchID == "" {
		return
	}
	if pending := s.pendingGameDeckSnapshot; pending != nil && pending.ArenaMatchID != arenaMatchID {
		s.pendingGameDeckSnapshot = nil
	}
	if arenaMatchID != s.activeMatchID {
		// Arena plays one match at a time, so a new match means every other
		// match is over, including one abandoned without a MatchCompleted.
		s.forgetMatchesExcept(arenaMatchID)
	}
	s.activeMatchID = arenaMatchID
}

// forgetMatch drops a finished match's per-match state. Every checkpoint
// serializes the whole parseState, so keeping it would grow each save with
// every match played in the log; replayByMatchGame holds full game objects.
func (s *parseState) forgetMatch(arenaMatchID string) {
	arenaMatchID = strings.TrimSpace(arenaMatchID)
	if arenaMatchID == "" {
		return
	}
	s.forgetMatchesWhere(func(matchID string) bool { return matchID == arenaMatchID })
}

func (s *parseState) forgetMatchesExcept(arenaMatchID string) {
	s.forgetMatchesWhere(func(matchID string) bool { return matchID != arenaMatchID })
}

func (s *parseState) forgetMatchesWhere(forget func(matchID string) bool) {
	deleteMatches(s.selfSeatByMatch, forget)
	deleteMatches(s.turnByMatch, forget)
	deleteMatches(s.activePlayerByMatch, forget)
	deleteMatches(s.phaseByMatch, forget)
	deleteMatches(s.zoneTypeByMatch, forget)
	deleteMatches(s.zoneVisibilityByMatch, forget)
	deleteMatches(s.zoneOwnerSeatByMatch, forget)
	deleteMatches(s.gameNumberByMatch, forget)
	for key := range s.replayByMatchGame {
		// Keys are "<matchID>:<game>"; Arena match IDs are UUIDs, without colons.
		matchID := key
		if i := strings.LastIndexByte(key, ':'); i >= 0 {
			matchID = key[:i]
		}
		if forget(matchID) {
			delete(s.replayByMatchGame, key)
		}
	}
}

func deleteMatches[V any](byMatch map[string]V, forget func(matchID string) bool) {
	for matchID := range byMatch {
		if forget(matchID) {
			delete(byMatch, matchID)
		}
	}
}

func (s *parseState) pendingGameDeckMatches(arenaMatchID string, gameNumber int64) bool {
	pending := s.pendingGameDeckSnapshot
	if pending == nil || strings.TrimSpace(arenaMatchID) != pending.ArenaMatchID {
		return false
	}
	return pending.ExpectedGame <= 0 || pending.ExpectedGame == gameNumber
}

func (s *parseState) clearPendingGameDeckForMatch(arenaMatchID string) {
	arenaMatchID = strings.TrimSpace(arenaMatchID)
	if pending := s.pendingGameDeckSnapshot; pending != nil && pending.ArenaMatchID == arenaMatchID {
		s.pendingGameDeckSnapshot = nil
	}
}

func isClientToGREMessageHeader(line string) bool {
	return strings.Contains(strings.ToLower(strings.TrimSpace(line)), " to match: clienttogremessage")
}

// appendClientGREJSON collects Arena's pretty-printed ClientToGRE payload.
// json.Valid is deliberately used as the terminator: brace counting is easy to
// fool with strings, while these payloads are small enough to validate per line.
func (s *parseState) appendClientGREJSON(line string) ([]byte, bool) {
	if !s.collectingClientGREJSON {
		return nil, false
	}
	trimmed := strings.TrimSpace(line)
	if s.clientGREJSON.Len() == 0 && !strings.HasPrefix(trimmed, "{") {
		return nil, false
	}
	if s.clientGREJSON.Len() > 0 {
		s.clientGREJSON.WriteByte('\n')
	}
	s.clientGREJSON.WriteString(line)
	if s.clientGREJSON.Len() > maxClientGREJSONBytes {
		s.clearClientGREJSON()
		return nil, false
	}

	payload := []byte(s.clientGREJSON.String())
	if !json.Valid(payload) {
		return nil, false
	}
	out := append([]byte(nil), payload...)
	s.clearClientGREJSON()
	return out, true
}

func (s *parseState) rememberEventDeck(eventName, arenaDeckID string) {
	eventName = strings.TrimSpace(eventName)
	arenaDeckID = strings.TrimSpace(arenaDeckID)
	if eventName == "" || arenaDeckID == "" {
		return
	}
	if s.deckByEvent == nil {
		s.deckByEvent = make(map[string]string)
	}
	s.deckByEvent[eventName] = arenaDeckID
}

func (s *parseState) eventDeck(eventName string) string {
	eventName = strings.TrimSpace(eventName)
	if eventName == "" || s.deckByEvent == nil {
		return ""
	}
	return s.deckByEvent[eventName]
}

func (s *parseState) rememberSelfSeat(matchID string, seatID int64) {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || seatID <= 0 {
		return
	}
	if s.selfSeatByMatch == nil {
		s.selfSeatByMatch = make(map[string]int64)
	}
	s.selfSeatByMatch[matchID] = seatID
}

func (s *parseState) selfSeat(matchID string) int64 {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || s.selfSeatByMatch == nil {
		return 0
	}
	return s.selfSeatByMatch[matchID]
}

func (s *parseState) rememberTurn(matchID string, turnNumber int64) {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || turnNumber <= 0 {
		return
	}
	if s.turnByMatch == nil {
		s.turnByMatch = make(map[string]int64)
	}
	s.turnByMatch[matchID] = turnNumber
}

func (s *parseState) turn(matchID string) int64 {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || s.turnByMatch == nil {
		return 0
	}
	return s.turnByMatch[matchID]
}

func (s *parseState) rememberActivePlayer(matchID string, seatID int64) {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || seatID <= 0 {
		return
	}
	if s.activePlayerByMatch == nil {
		s.activePlayerByMatch = make(map[string]int64)
	}
	s.activePlayerByMatch[matchID] = seatID
}

func (s *parseState) activePlayer(matchID string) int64 {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || s.activePlayerByMatch == nil {
		return 0
	}
	return s.activePlayerByMatch[matchID]
}

func (s *parseState) rememberPhase(matchID, phase string) {
	matchID = strings.TrimSpace(matchID)
	phase = normalizeGREPhase(phase)
	if matchID == "" || phase == "" {
		return
	}
	if s.phaseByMatch == nil {
		s.phaseByMatch = make(map[string]string)
	}
	s.phaseByMatch[matchID] = phase
}

func (s *parseState) phase(matchID string) string {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || s.phaseByMatch == nil {
		return ""
	}
	return s.phaseByMatch[matchID]
}

func (s *parseState) rememberZoneType(matchID string, zoneID int64, zoneType string) {
	matchID = strings.TrimSpace(matchID)
	zoneType = normalizeGREZoneType(zoneType)
	if matchID == "" || zoneID <= 0 || zoneType == "" {
		return
	}
	if s.zoneTypeByMatch == nil {
		s.zoneTypeByMatch = make(map[string]map[int64]string)
	}
	byZone, ok := s.zoneTypeByMatch[matchID]
	if !ok {
		byZone = make(map[int64]string)
		s.zoneTypeByMatch[matchID] = byZone
	}
	byZone[zoneID] = zoneType
}

func (s *parseState) zoneType(matchID string, zoneID int64) string {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || zoneID <= 0 || s.zoneTypeByMatch == nil {
		return ""
	}
	byZone := s.zoneTypeByMatch[matchID]
	if byZone == nil {
		return ""
	}
	return byZone[zoneID]
}

func (s *parseState) rememberZoneVisibility(matchID string, zoneID int64, visibility string) {
	matchID = strings.TrimSpace(matchID)
	visibility = normalizeGREVisibility(visibility)
	if matchID == "" || zoneID <= 0 || visibility == "" {
		return
	}
	if s.zoneVisibilityByMatch == nil {
		s.zoneVisibilityByMatch = make(map[string]map[int64]string)
	}
	byZone, ok := s.zoneVisibilityByMatch[matchID]
	if !ok {
		byZone = make(map[int64]string)
		s.zoneVisibilityByMatch[matchID] = byZone
	}
	byZone[zoneID] = visibility
}

func (s *parseState) zoneVisibility(matchID string, zoneID int64) string {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || zoneID <= 0 || s.zoneVisibilityByMatch == nil {
		return ""
	}
	byZone := s.zoneVisibilityByMatch[matchID]
	if byZone == nil {
		return ""
	}
	return byZone[zoneID]
}

func (s *parseState) rememberZoneOwnerSeat(matchID string, zoneID, ownerSeatID int64) {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || zoneID <= 0 || ownerSeatID <= 0 {
		return
	}
	if s.zoneOwnerSeatByMatch == nil {
		s.zoneOwnerSeatByMatch = make(map[string]map[int64]int64)
	}
	byZone, ok := s.zoneOwnerSeatByMatch[matchID]
	if !ok {
		byZone = make(map[int64]int64)
		s.zoneOwnerSeatByMatch[matchID] = byZone
	}
	byZone[zoneID] = ownerSeatID
}

func (s *parseState) zoneOwnerSeat(matchID string, zoneID int64) int64 {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || zoneID <= 0 || s.zoneOwnerSeatByMatch == nil {
		return 0
	}
	byZone := s.zoneOwnerSeatByMatch[matchID]
	if byZone == nil {
		return 0
	}
	return byZone[zoneID]
}

func (s *parseState) rememberGameNumber(matchID string, gameNumber int64) {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || gameNumber <= 0 {
		return
	}
	if s.gameNumberByMatch == nil {
		s.gameNumberByMatch = make(map[string]int64)
	}
	if s.gameNumberByMatch[matchID] != gameNumber {
		// Arena stops restating turnInfo between games, so a remembered turn,
		// phase, and active player describe the game that just ended. Dropping
		// them keeps the next game's pre-game frames (its mulligan sequence)
		// turnless instead of stamping them with the previous game's last turn.
		delete(s.turnByMatch, matchID)
		delete(s.phaseByMatch, matchID)
		delete(s.activePlayerByMatch, matchID)
	}
	s.gameNumberByMatch[matchID] = gameNumber
}

func (s *parseState) gameNumber(matchID string) int64 {
	matchID = strings.TrimSpace(matchID)
	if matchID == "" || s.gameNumberByMatch == nil {
		return 0
	}
	return s.gameNumberByMatch[matchID]
}

func (s *parseState) clearPendingResponse() {
	s.pendingResponseMethod = ""
	s.pendingResponseRequestID = ""
	s.pendingResponseObservedAt = ""
}

// PersonaID returns the Arena account the parser last saw log in, or "".
func (p *Parser) PersonaID() string {
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	return p.personaID
}

func (p *Parser) deletedMatch(id string) bool {
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	return p.deletedMatches.Contains(id)
}

func (p *Parser) rememberPersonaID(personaID string) {
	personaID = strings.TrimSpace(personaID)
	if personaID == "" {
		return
	}
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	if p.personaID != "" && p.personaID != personaID {
		// A rank response for the new account cannot complete the old account's
		// pending match, even when the login happens between parser calls.
		p.pendingCompletedMatches = nil
	}
	p.personaID = personaID
}

// rememberPlayerName reports whether the name is new for this account, so it
// is saved once per account and name rather than on every log line.
func (p *Parser) rememberPlayerName(personaID, playerName string) bool {
	playerName = strings.TrimSpace(playerName)
	if playerName == "" {
		return false
	}
	personaID = strings.TrimSpace(personaID)
	p.stateMu.Lock()
	defer p.stateMu.Unlock()
	if p.playerName == playerName && p.playerNamePersonaID == personaID {
		return false
	}
	p.playerName = playerName
	p.playerNamePersonaID = personaID
	return true
}

type outgoingEnvelope struct {
	ID      string          `json:"id"`
	Request json.RawMessage `json:"request"`
}

type eventJoinRequest struct {
	EventName         string `json:"EventName"`
	EntryCurrencyType string `json:"EntryCurrencyType"`
	EntryCurrencyPaid int64  `json:"EntryCurrencyPaid"`
}

type eventClaimPrizeRequest struct {
	EventName string `json:"EventName"`
}

type eventSetDeckRequest struct {
	EventName string `json:"EventName"`
	Summary   struct {
		DeckID     string `json:"DeckId"`
		Name       string `json:"Name"`
		Attributes []struct {
			Name  string `json:"name"`
			Value string `json:"value"`
		} `json:"Attributes"`
	} `json:"Summary"`
	Deck struct {
		MainDeck []struct {
			CardID   int64 `json:"cardId"`
			Quantity int64 `json:"quantity"`
		} `json:"MainDeck"`
		Sideboard []struct {
			CardID   int64 `json:"cardId"`
			Quantity int64 `json:"quantity"`
		} `json:"Sideboard"`
		CommandZone []struct {
			CardID   int64 `json:"cardId"`
			Quantity int64 `json:"quantity"`
		} `json:"CommandZone"`
		Companions []struct {
			CardID   int64 `json:"cardId"`
			Quantity int64 `json:"quantity"`
		} `json:"Companions"`
	} `json:"Deck"`
}

type clientToGREEnvelope struct {
	Payload *struct {
		Type           string `json:"type"`
		SubmitDeckResp *struct {
			Deck greDeck `json:"deck"`
		} `json:"submitDeckResp"`
	} `json:"payload"`
}

const ingestSignatureWindowBytes int64 = 4096

// ingestFileSignature fingerprints the bytes immediately before a durable
// cursor. Appends leave that window unchanged; truncation or log rotation does
// not, even when the replacement file has already grown past the old offset.
func ingestFileSignature(file *os.File, offset int64) (string, error) {
	if offset <= 0 {
		return "", nil
	}
	windowSize := min(offset, ingestSignatureWindowBytes)
	start := offset - windowSize
	var window [ingestSignatureWindowBytes]byte
	n, err := file.ReadAt(window[:windowSize], start)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	if int64(n) != windowSize {
		return "", io.ErrUnexpectedEOF
	}
	sum := sha256.Sum256(window[:n])
	return hex.EncodeToString(sum[:]), nil
}

func (p *Parser) ParseFile(ctx context.Context, logPath string, resume bool) (model.ParseStats, error) {
	stats := model.ParseStats{LogPath: logPath, StartedAt: time.Now().UTC()}

	file, err := os.Open(logPath)
	if err != nil {
		return stats, fmt.Errorf("open log file: %w", err)
	}
	defer file.Close()

	// Read before awaiting the writer so unchanged EOF polls remain read-only.
	// Read again after acquiring it: another Parser may have committed while we
	// waited, and both global and per-log context must describe that same cursor.
	var supersededProgress db.IngestState
	loadProgress := func() (db.IngestState, int64, error) {
		supersededProgress = db.IngestState{}
		progress := db.IngestState{}
		if resume {
			var err error
			progress, err = p.store.GetIngestCursor(ctx, logPath)
			if err != nil {
				return progress, 0, err
			}
		}
		info, err := file.Stat()
		if err != nil {
			return progress, 0, fmt.Errorf("stat log file: %w", err)
		}
		if progress.Offset > info.Size() {
			supersededProgress = progress
			progress = db.IngestState{}
		} else if progress.Offset > 0 {
			signature, err := ingestFileSignature(file, progress.Offset)
			if err != nil {
				return progress, 0, fmt.Errorf("fingerprint log cursor: %w", err)
			}
			if progress.FileSignature == "" || signature != progress.FileSignature {
				supersededProgress = progress
				progress = db.IngestState{}
			}
		}
		if resume && !progress.Found && info.Size() > 0 {
			// Arena renames Player.log to Player-prev.log. Reuse a matching
			// cursor so old rank responses cannot consume the latest global queue.
			// Explicit zero-cursor backfills must still replay their own history.
			cursors, err := p.store.ListIngestCursors(ctx)
			if err != nil {
				return progress, 0, err
			}
			for _, candidate := range cursors {
				if candidate.LogPath == logPath || candidate.Offset > info.Size() {
					continue
				}
				signature, err := ingestFileSignature(file, candidate.Offset)
				if err != nil {
					return progress, 0, fmt.Errorf("fingerprint rotated log: %w", err)
				}
				if signature == candidate.FileSignature {
					progress = candidate
					break
				}
			}
		}
		return progress, info.Size(), nil
	}
	progress, fileSize, err := loadProgress()
	if err != nil {
		return stats, err
	}
	if progress.Offset > 0 && progress.Offset == fileSize && progress.LogPath == logPath {
		if err := p.loadParserCheckpoint(ctx); err != nil {
			return stats, err
		}
		stats.CompletedAt = time.Now().UTC()
		return stats, nil
	}

	// Batch transactions and trailing repairs share one write-workload slot.
	releaseWriter, err := p.store.AcquireWriter(ctx)
	if err != nil {
		return stats, fmt.Errorf("await write slot: %w", err)
	}
	defer releaseWriter()
	progress, fileSize, err = loadProgress()
	if err != nil {
		return stats, err
	}
	if err := p.loadParserCheckpoint(ctx); err != nil {
		return stats, err
	}
	if progress.Offset > 0 && progress.Offset == fileSize && progress.LogPath == logPath {
		stats.CompletedAt = time.Now().UTC()
		return stats, nil
	}
	if err := p.primeHeaderZones(file, progress.Offset); err != nil {
		return stats, err
	}

	// Backfills reset offsets but retain the old nonempty cursor signature. A
	// genuine empty-log checkpoint has an empty signature and may carry cross-log
	// state, so it must not reset a pending rank queue when its first line arrives.
	historicalReplay := !resume || (progress.Found && progress.Offset == 0 && progress.FileSignature != "")
	p.stateMu.Lock()
	if historicalReplay {
		// An explicit reimport includes matches from before a deletion.
		p.deletedMatches = nil
		if len(p.historicalReplayLogs) == 0 || p.historicalReplayLogs[logPath] {
			p.pendingCompletedMatches = nil
			p.historicalReplayLogs = make(map[string]bool)
		}
		p.historicalReplayLogs[logPath] = true
	} else {
		p.historicalReplayLogs = nil
	}
	p.stateMu.Unlock()

	// Always restore from the durable snapshot, even on a reused Parser, so a
	// cancelled or failed transaction cannot leave in-memory state ahead of it.
	var state *parseState
	if resume && progress.Found && !historicalReplay {
		withContext, err := p.store.GetIngestState(ctx, progress.LogPath)
		if err != nil {
			return stats, err
		}
		progress.ContextJSON = withContext.ContextJSON
		state, _ = decodeParseCheckpoint(progress.ContextJSON)
	}
	if state == nil {
		state = &parseState{personaID: p.personaID, playerName: p.playerName}
		if progress.Offset > 0 {
			if err := p.reconstructCheckpoint(ctx, file, logPath, progress, state); err != nil {
				return stats, err
			}
			state.historyChanged = false // Reconstructing the prefix rolls back its writes.
		}
	}
	startOffset, startLine := progress.Offset, progress.LineNo
	if _, err := file.Seek(startOffset, io.SeekStart); err != nil {
		return stats, fmt.Errorf("seek to offset %d: %w", startOffset, err)
	}
	reader := bufio.NewReaderSize(file, 4*1024*1024)

	tx, err := p.store.BeginTx(ctx)
	if err != nil {
		return stats, fmt.Errorf("begin tx: %w", err)
	}
	defer func() {
		// commit() clears tx when it cannot open the next batch transaction, so
		// the rollback must tolerate a nil handle: calling Rollback on it panics
		// and would mask the begin error that actually failed the parse.
		if tx != nil {
			_ = tx.Rollback()
		}
	}()
	if supersededProgress.Found {
		if err := p.preserveRotatedCheckpoint(ctx, tx, logPath, supersededProgress); err != nil {
			return stats, err
		}
	}
	if state.personaRowsSince, err = p.store.PersonaWatermarks(ctx, tx); err != nil {
		return stats, err
	}

	const batchSize = int64(500)
	lineNo := startLine
	byteOffset := startOffset
	linesSinceCommit := int64(0)

	saveCheckpoint := func() error {
		signature, err := ingestFileSignature(file, byteOffset)
		if err != nil {
			return fmt.Errorf("fingerprint log checkpoint: %w", err)
		}
		contextJSON, err := encodeParseCheckpoint(state)
		if err != nil {
			return fmt.Errorf("encode ingest context: %w", err)
		}
		parserJSON, err := p.encodeParserCheckpoint()
		if err != nil {
			return fmt.Errorf("encode parser context: %w", err)
		}
		return p.store.SaveIngestCheckpoint(ctx, tx, logPath, byteOffset, lineNo, signature, contextJSON, parserJSON)
	}
	// Rows written before the batch learns its account wait for a later
	// commit: the watermarks only advance once they have been claimed.
	claimPersonaRows := func() (bool, error) {
		if state.personaID == "" {
			return false, nil
		}
		return true, p.store.ClaimPersonaRows(ctx, tx, state.personaID, state.personaRowsSince)
	}
	recordCommit := func() {
		stats.HistoryChanged = stats.HistoryChanged || state.historyChanged ||
			stats.MatchesUpserted > 0 || stats.RankSnapshots > 0 || stats.DecksUpserted > 0 ||
			stats.DraftPicksAdded > 0 || stats.EconomySnapshots > 0
	}
	commit := func() error {
		claimed, err := claimPersonaRows()
		if err != nil {
			return err
		}
		if err := saveCheckpoint(); err != nil {
			return err
		}

		if err := tx.Commit(); err != nil {
			return fmt.Errorf("commit tx: %w", err)
		}
		recordCommit()
		if err := p.refreshCompletedMatchAnalytics(ctx, state); err != nil {
			return err
		}
		newTx, beginErr := p.store.BeginTx(ctx)
		if beginErr != nil {
			tx = nil
			return fmt.Errorf("begin new tx: %w", beginErr)
		}
		tx = newTx
		linesSinceCommit = 0
		if claimed {
			if state.personaRowsSince, err = p.store.PersonaWatermarks(ctx, tx); err != nil {
				return err
			}
		}
		return nil
	}

	for {
		lineStartOffset := byteOffset
		line, readErr := reader.ReadString('\n')
		if readErr != nil && !errors.Is(readErr, io.EOF) {
			return stats, fmt.Errorf("read line: %w", readErr)
		}
		if len(line) == 0 && errors.Is(readErr, io.EOF) {
			break
		}
		// A live read can land in the middle of Arena writing a line. Leave an
		// unterminated tail at its original cursor so the next poll rereads the
		// complete line instead of splitting a JSON token across parser calls.
		if resume && errors.Is(readErr, io.EOF) {
			break
		}

		lineNo++
		byteOffset += int64(len(line))
		stats.LinesRead++
		stats.BytesRead += int64(len(line))
		linesSinceCommit++

		trimmed := strings.TrimRight(line, "\r\n")
		if err := p.processLine(ctx, tx, &stats, state, logPath, lineNo, lineStartOffset, trimmed); err != nil {
			return stats, fmt.Errorf("process line %d: %w", lineNo, err)
		}

		if linesSinceCommit >= batchSize {
			if err := commit(); err != nil {
				return stats, err
			}
		}

		if errors.Is(readErr, io.EOF) {
			break
		}
	}

	if _, err := claimPersonaRows(); err != nil {
		return stats, err
	}
	if err := saveCheckpoint(); err != nil {
		return stats, err
	}

	if err := tx.Commit(); err != nil {
		return stats, fmt.Errorf("commit final tx: %w", err)
	}
	recordCommit()
	if err := p.refreshCompletedMatchAnalytics(ctx, state); err != nil {
		return stats, err
	}

	// Historical imports reconcile older rows once after parsing. Live polls
	// already persist packs and picks inline; scanning all retained draft history
	// here holds the writer gate and delays the next pack by many seconds.
	// Explicit maintenance also runs these repairs for existing databases.
	if historicalReplay && (stats.RawEventsStored > 0 || stats.DraftPicksAdded > 0) {
		if err := p.store.RepairDraftDataFromRawEvents(ctx); err != nil {
			return stats, fmt.Errorf("repair draft data after ingest: %w", err)
		}
		if err := p.store.RepairEventRunInstances(ctx); err != nil {
			return stats, fmt.Errorf("repair event runs after ingest: %w", err)
		}
	}

	stats.CompletedAt = time.Now().UTC()
	return stats, nil
}

func (p *Parser) processLine(ctx context.Context, tx *sql.Tx, stats *model.ParseStats, state *parseState, logPath string, lineNo, byteOffset int64, line string) error {
	line = strings.TrimSpace(line)
	if line == "" {
		return nil
	}

	p.observeLogClock(state, lineNo, line)

	// ClientToGRE deck submissions are emitted as a header followed by a
	// pretty-printed JSON object. Abort an incomplete object at the next Unity
	// record so a truncated payload cannot swallow the rest of the log.
	if state.collectingClientGREJSON && strings.HasPrefix(line, "[UnityCrossThreadLogger]") {
		state.clearClientGREJSON()
	}
	if isClientToGREMessageHeader(line) {
		state.beginClientGREJSON()
		return nil
	}
	if state.collectingClientGREJSON {
		payload, complete := state.appendClientGREJSON(line)
		if !complete {
			return nil
		}
		return p.handleClientToGREJSON(payload, state)
	}

	for _, pattern := range []*regexp.Regexp{rePersonaPlain, rePersonaEscaped, rePersonaMatchTo, reClientID} {
		match := pattern.FindStringSubmatch(line)
		if len(match) != 2 || strings.HasPrefix(match[1], "NoInstallID") {
			continue
		}
		id := strings.TrimSpace(match[1])
		if state.personaID != "" && state.personaID != id {
			// The batch's rows so far belong to the former account.
			rowsSince := state.personaRowsSince
			if rowsSince != nil {
				if err := p.store.ClaimPersonaRows(ctx, tx, state.personaID, rowsSince); err != nil {
					return err
				}
				var err error
				if rowsSince, err = p.store.PersonaWatermarks(ctx, tx); err != nil {
					return err
				}
			}
			// Discard the former account's match, deck and response context.
			*state = parseState{
				historyChanged:           true,
				reconstructingCheckpoint: state.reconstructingCheckpoint,
				lastUnityLogTimestamp:    state.lastUnityLogTimestamp,
				personaRowsSince:         rowsSince,
			}
		}
		state.personaID = id
		break
	}
	if state.personaID != "" {
		p.rememberPersonaID(state.personaID)
		// Rows are claimed for the account at commit, after these lookups run.
		ctx = db.WithIngestAccount(ctx, state.personaID)
	}
	if m := reScreenName.FindStringSubmatch(line); len(m) == 2 {
		playerName := strings.TrimSpace(m[1])
		if playerName != "" && playerName != state.playerName {
			state.playerName = playerName
		}
	}
	if state.playerName != "" {
		if p.rememberPlayerName(state.personaID, state.playerName) {
			state.historyChanged = true
			if err := p.store.SavePlayerName(ctx, tx, state.personaID, state.playerName); err != nil {
				return err
			}
		}
	}

	if strings.HasPrefix(line, "{") &&
		(strings.Contains(line, "\"InventoryInfo\"") || strings.Contains(line, "\"DTO_InventoryInfo\"") ||
			strings.Contains(line, "\"Course\"") || strings.Contains(line, "\"Courses\"") || strings.Contains(line, "\"CourseId\"")) {
		if err := p.handleCourseAndEconomyJSON(ctx, tx, stats, state, logPath, lineNo, line); err != nil {
			return err
		}
	}

	if state.pendingResponseMethod != "" && strings.HasPrefix(line, "{") {
		if err := p.handleMethodResponse(ctx, tx, stats, state, logPath, lineNo, byteOffset, line); err != nil {
			return err
		}
		return nil
	}

	if m := reOutgoing.FindStringSubmatch(line); len(m) == 3 {
		method := m[1]
		envelopeJSON := m[2]
		if err := p.handleOutgoing(ctx, tx, stats, state, logPath, lineNo, byteOffset, method, envelopeJSON); err != nil {
			return err
		}
		return nil
	}

	if m := reComplete.FindStringSubmatch(line); len(m) == 3 {
		if stored, err := p.store.InsertRawEvent(ctx, tx, logPath, lineNo, byteOffset, "method_complete", m[1], m[2], nil, ""); err != nil {
			return err
		} else if stored {
			stats.RawEventsStored++
		}
		switch m[1] {
		case "RankGetCombinedRankInfo", "BotDraftDraftStatus", "BotDraftDraftPick":
			state.pendingResponseMethod = m[1]
			state.pendingResponseRequestID = m[2]
			state.pendingResponseObservedAt = state.lastUnityLogTimestamp
		default:
			state.clearPendingResponse()
		}
		return nil
	}

	if state.pendingResponseMethod != "" {
		state.clearPendingResponse()
	}

	if arenaMatchID, ok := strings.CutPrefix(line, connectingToMatchPrefix); ok {
		// ConnectResp carries game 1's deck but no match ID, and often arrives
		// before the room state that names the match.
		if !p.deletedMatch(arenaMatchID) {
			state.activateMatch(arenaMatchID)
		}
		return nil
	}

	if payload, ok := strings.CutPrefix(line, draftNotifyPrefix); ok {
		return p.handleDraftNotify(ctx, tx, state, payload)
	}

	if strings.HasPrefix(line, "{") {
		if strings.Contains(line, "\"matchGameRoomStateChangedEvent\"") {
			if err := p.handleRoomStateJSON(ctx, tx, stats, logPath, lineNo, byteOffset, line, state); err != nil {
				return err
			}
			return nil
		}
		if strings.Contains(line, "\"greToClientEvent\"") {
			if err := p.handleGREJSON(ctx, tx, line, state); err != nil {
				return err
			}
			return nil
		}
	}

	return nil
}

func (p *Parser) handleClientToGREJSON(payload []byte, state *parseState) error {
	if state == nil || len(payload) == 0 {
		return nil
	}

	var env clientToGREEnvelope
	if err := json.Unmarshal(payload, &env); err != nil || env.Payload == nil || env.Payload.SubmitDeckResp == nil {
		return nil
	}
	if !strings.EqualFold(strings.TrimSpace(env.Payload.Type), "ClientMessageType_SubmitDeckResp") {
		return nil
	}

	expectedGame := state.gameNumber(state.activeMatchID)
	if expectedGame > 0 {
		expectedGame++
	}
	state.rememberPendingGameDeckSnapshot(
		env.Payload.SubmitDeckResp.Deck,
		state.lastUnityLogTimestamp,
		deckSourceSubmit,
		state.activeMatchID,
		expectedGame,
	)
	return nil
}

func decodeRawRequest(raw json.RawMessage) ([]byte, error) {
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return nil, nil
	}

	if strings.HasPrefix(trimmed, "\"") {
		var inner string
		if err := json.Unmarshal([]byte(trimmed), &inner); err != nil {
			return nil, fmt.Errorf("decode string request: %w", err)
		}
		inner = strings.TrimSpace(inner)
		if inner == "" {
			return nil, nil
		}
		if strings.HasPrefix(inner, "{") || strings.HasPrefix(inner, "[") {
			return []byte(inner), nil
		}
		return []byte(strconv.Quote(inner)), nil
	}

	return []byte(trimmed), nil
}

func formatFromAttributes(attrs []struct {
	Name  string `json:"name"`
	Value string `json:"value"`
}) string {
	for _, a := range attrs {
		if strings.EqualFold(strings.TrimSpace(a.Name), "Format") {
			return strings.Trim(strings.TrimSpace(a.Value), `"`)
		}
	}
	return ""
}

func cardSectionCards(section string, in []struct {
	CardID   int64 `json:"cardId"`
	Quantity int64 `json:"quantity"`
}) []db.DeckCard {
	out := make([]db.DeckCard, 0, len(in))
	for _, c := range in {
		if c.Quantity <= 0 {
			continue
		}
		out = append(out, db.DeckCard{Section: section, CardID: c.CardID, Quantity: c.Quantity})
	}
	return out
}

func (p *Parser) handleOutgoing(ctx context.Context, tx *sql.Tx, stats *model.ParseStats, state *parseState, logPath string, lineNo, byteOffset int64, method, envelopeJSON string) error {
	var env outgoingEnvelope
	if err := json.Unmarshal([]byte(envelopeJSON), &env); err != nil {
		if stored, err := p.store.InsertRawEvent(ctx, tx, logPath, lineNo, byteOffset, "outgoing_unparsed", method, "", nil, ""); err != nil {
			return err
		} else if stored {
			stats.RawEventsStored++
		}
		return nil
	}

	requestPayload, err := decodeRawRequest(env.Request)
	if err != nil {
		return fmt.Errorf("decode raw request for %s: %w", method, err)
	}

	// Check before storing the raw request, which also contains the match ID.
	var evt logBusinessEvent
	if method == "LogBusinessEvents" {
		if err := json.Unmarshal(requestPayload, &evt); err != nil {
			evt = logBusinessEvent{}
		} else if p.deletedMatch(evt.MatchID) {
			return nil
		}
	}
	if stored, err := p.store.InsertRawEvent(ctx, tx, logPath, lineNo, byteOffset, "outgoing", method, env.ID, requestPayload, ""); err != nil {
		return err
	} else if stored {
		stats.RawEventsStored++
	}
	observedAt := state.lastUnityLogTimestamp

	switch method {
	case "EventJoin":
		var req eventJoinRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if req.EventName == "" {
			return nil
		}
		if err := p.store.UpsertEventRunJoin(ctx, tx, req.EventName, req.EntryCurrencyType, req.EntryCurrencyPaid, observedAt); err != nil {
			return err
		}
		state.historyChanged = true
	case "EventClaimPrize":
		var req eventClaimPrizeRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if req.EventName != "" {
			if err := p.store.MarkEventRunClaimed(ctx, tx, req.EventName, observedAt); err != nil {
				return err
			}
			state.historyChanged = true
		}
	case "EventSetDeckV2", "EventSetDeckV3":
		var req eventSetDeckRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if req.Summary.DeckID == "" {
			return nil
		}
		cards := make([]db.DeckCard, 0, len(req.Deck.MainDeck)+len(req.Deck.Sideboard)+len(req.Deck.CommandZone)+len(req.Deck.Companions))
		cards = append(cards, cardSectionCards("main", req.Deck.MainDeck)...)
		cards = append(cards, cardSectionCards("sideboard", req.Deck.Sideboard)...)
		cards = append(cards, cardSectionCards("command", req.Deck.CommandZone)...)
		cards = append(cards, cardSectionCards("companion", req.Deck.Companions)...)

		format := formatFromAttributes(req.Summary.Attributes)
		lastUpdated := ""
		for _, a := range req.Summary.Attributes {
			if strings.EqualFold(strings.TrimSpace(a.Name), "LastUpdated") {
				lastUpdated = strings.Trim(strings.TrimSpace(a.Value), `"`)
				break
			}
		}

		_, err := p.store.UpsertDeck(ctx, tx, req.Summary.DeckID, req.EventName, req.Summary.Name, format, "event_set_deck", lastUpdated, cards)
		if err != nil {
			return err
		}
		state.rememberEventDeck(req.EventName, req.Summary.DeckID)
		stats.DecksUpserted++
	case "EventPlayerDraftMakePick":
		var req playerDraftPickRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if req.DraftID == "" {
			return nil
		}
		draftID := req.DraftID
		sessionID, err := p.store.EnsureDraftSession(ctx, tx, "", &draftID, false, observedAt)
		if err != nil {
			return err
		}
		if err := p.store.InsertDraftPick(ctx, tx, sessionID, req.Pack, req.Pick, req.GrpIDs, nil, observedAt); err != nil {
			return err
		}
		stats.DraftPicksAdded++
	case "BotDraftDraftPick":
		var req botDraftPickRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if req.EventName == "" {
			return nil
		}
		sessionID, err := p.store.EnsureDraftSession(ctx, tx, req.EventName, nil, true, observedAt)
		if err != nil {
			return err
		}
		picked := parseStringIDsToInt64(req.PickInfo.CardIDs)
		if err := p.store.InsertDraftPick(ctx, tx, sessionID, req.PickInfo.PackNumber, req.PickInfo.PickNumber, picked, nil, observedAt); err != nil {
			return err
		}
		stats.DraftPicksAdded++
	case "DraftCompleteDraft":
		var req draftCompleteRequest
		if err := json.Unmarshal(requestPayload, &req); err != nil {
			return nil
		}
		if err := p.store.CompleteDraftSession(ctx, tx, req.EventName, nil, req.IsBotDraft, observedAt); err != nil {
			return err
		}
		state.historyChanged = true
	case "LogBusinessEvents":
		switch evt.EventType {
		case 24:
			if evt.DraftID == "" || evt.PackNumber <= 0 || evt.PickNumber <= 0 {
				return nil
			}

			eventName := evt.EventID
			if eventName == "" {
				eventName = evt.EventName
			}
			draftTS := evt.EventTime
			if strings.TrimSpace(draftTS) == "" {
				draftTS = observedAt
			}

			draftID := evt.DraftID
			sessionID, err := p.store.EnsureDraftSession(ctx, tx, eventName, &draftID, false, draftTS)
			if err != nil {
				return err
			}

			var picked []int64
			if evt.PickGrpID > 0 {
				picked = []int64{evt.PickGrpID}
			}
			if err := p.store.InsertDraftPick(ctx, tx, sessionID, evt.PackNumber, evt.PickNumber, picked, evt.CardsInPack, draftTS); err != nil {
				return err
			}
			state.historyChanged = true
		case 3:
			if evt.MatchID == "" {
				return nil
			}
			eventName := evt.EventID
			if eventName == "" {
				eventName = evt.EventName
			}
			_, err := p.store.UpsertMatchStart(ctx, tx, evt.MatchID, eventName, evt.SeatID, evt.EventTime)
			if err != nil {
				return err
			}
			state.activateMatch(evt.MatchID)
			state.rememberSelfSeat(evt.MatchID, evt.SeatID)
			linked := false
			if arenaDeckID := state.eventDeck(eventName); arenaDeckID != "" {
				linked, _ = p.store.LinkMatchToDeckByArenaDeckID(ctx, tx, evt.MatchID, arenaDeckID, "event_deck")
			}
			if !linked {
				_ = p.store.LinkMatchToLatestDeckByEvent(ctx, tx, evt.MatchID, eventName, "pre_match")
			}
			stats.MatchesUpserted++
		case 4:
			if evt.MatchID == "" {
				return nil
			}
			state.historyChanged = true
			state.clearPendingGameDeckForMatch(evt.MatchID)
			_, result, changed, err := p.store.UpdateMatchEnd(ctx, tx, evt.MatchID, evt.TeamID, evt.WinningTeamID, evt.TurnCount, evt.SecondsCount, evt.WinningReason, evt.EventTime)
			if err != nil {
				return err
			}
			if err := p.queueCompletedMatchIfRankPending(ctx, tx, evt.MatchID, result, changed); err != nil {
				return err
			}
			if err := p.archiveCompletedMatchReplay(ctx, tx, state, evt.MatchID, result); err != nil {
				return err
			}
		}
	}

	return nil
}
