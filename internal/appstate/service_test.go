package appstate

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/solean/ponder/internal/ai"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/ingest"
)

func TestSupportDirPathUsesPonderName(t *testing.T) {
	base := t.TempDir()
	got := supportDirPath(base)
	want := filepath.Join(base, "ponder")
	if got != want {
		t.Fatalf("support dir = %q, want %q", got, want)
	}
}

func TestNormalizeConfigPreservesAISelection(t *testing.T) {
	defaults := normalizeConfig(Config{}, 2*time.Second)
	if defaults.AIProvider != ai.ProviderClaude || defaults.AIModel != ai.DefaultClaudeModel {
		t.Fatalf("default AI config = %q/%q", defaults.AIProvider, defaults.AIModel)
	}

	openAI := normalizeConfig(Config{AIProvider: " openai ", AIModel: " gpt-test "}, 2*time.Second)
	if openAI.AIProvider != ai.ProviderOpenAI || openAI.AIModel != "gpt-test" {
		t.Fatalf("OpenAI config = %q/%q", openAI.AIProvider, openAI.AIModel)
	}
}

func TestNormalizeConfigDropsUnknownSeventeenLandsSettings(t *testing.T) {
	kept := normalizeConfig(Config{SeventeenLandsUserGroup: "top", SeventeenLandsFormat: "QuickDraft"}, 2*time.Second)
	if kept.SeventeenLandsUserGroup != "top" || kept.SeventeenLandsFormat != "QuickDraft" {
		t.Fatalf("17Lands settings = %q/%q", kept.SeventeenLandsUserGroup, kept.SeventeenLandsFormat)
	}

	// 17Lands answers an unknown group with no ratings at all, so fall back
	// to all players rather than blanking every draft.
	dropped := normalizeConfig(Config{SeventeenLandsUserGroup: "Top", SeventeenLandsFormat: "Sealed"}, 2*time.Second)
	if dropped.SeventeenLandsUserGroup != "" || dropped.SeventeenLandsFormat != "" {
		t.Fatalf("unknown 17Lands settings kept: %q/%q", dropped.SeventeenLandsUserGroup, dropped.SeventeenLandsFormat)
	}
}

func TestNewServiceAutoStartsLiveByDefault(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "ponder.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}

	currentLogPath := filepath.Join(tmpDir, "Player.log")
	if err := os.WriteFile(currentLogPath, nil, 0o644); err != nil {
		t.Fatalf("write current log: %v", err)
	}

	service, err := NewService(Options{
		Store:               db.NewStore(database),
		DBPath:              dbPath,
		SupportDir:          filepath.Join(tmpDir, "support"),
		DefaultLogPath:      currentLogPath,
		DefaultPrevLogPath:  filepath.Join(tmpDir, "Player-prev.log"),
		DefaultPollInterval: time.Hour,
	})
	if err != nil {
		t.Fatalf("new service: %v", err)
	}
	if !service.Config().AutoStartLive {
		t.Fatal("new service should enable automatic live tracking")
	}

	started, err := service.MaybeAutoStartLive()
	if err != nil {
		t.Fatalf("auto-start live: %v", err)
	}
	if !started || !service.Status().LiveRunning {
		t.Fatalf("auto-start result = %v, live running = %v", started, service.Status().LiveRunning)
	}
	if _, err := service.StopLive(); err != nil {
		t.Fatalf("stop live: %v", err)
	}
}

func TestStopLiveWaitsForLoopExit(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		ctx, cancel := context.WithCancel(t.Context())
		loopDone := make(chan struct{})
		service := &Service{liveRunning: true, liveCancel: cancel, liveDone: loopDone}
		var status Status
		var returned bool
		go func() {
			status, _ = service.StopLive()
			returned = true
		}()

		<-ctx.Done()
		time.Sleep(3 * time.Second) // Advance past the former two-second timeout.
		synctest.Wait()
		if !service.Status().LiveRunning {
			t.Error("tracking reported stopped while the cancelled loop was still running")
		}
		if returned {
			t.Error("StopLive returned before the loop exited")
		}

		close(loopDone)
		synctest.Wait()
		if !returned || status.LiveRunning {
			t.Errorf("after the loop exited: StopLive returned=%t, live running=%t", returned, status.LiveRunning)
		}
	})
}

// Stopping live tracking cancels any parse in flight. That cancellation must
// not surface as a tracking error, or the menu bar and Settings would report
// "needs attention" right after the user turned tracking off.
func TestLiveLoopCancellationIsNotAnError(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "ponder.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}
	logPath := filepath.Join(tmpDir, "Player.log")
	if err := os.WriteFile(logPath, nil, 0o644); err != nil {
		t.Fatalf("write log: %v", err)
	}
	store := db.NewStore(database)
	service, err := NewService(Options{Store: store, DBPath: dbPath, SupportDir: filepath.Join(tmpDir, "support"), DefaultLogPath: logPath})
	if err != nil {
		t.Fatalf("new service: %v", err)
	}

	stopped, cancel := context.WithCancel(ctx)
	cancel()
	service.runLiveLoop(stopped, make(chan struct{}), ingest.NewParser(store), []string{logPath}, logPath, time.Hour)
	if lastError := service.Status().LastError; lastError != "" {
		t.Fatalf("last error after cancellation = %q", lastError)
	}
}

func TestStartLiveInitialPassIncludesRetainedPreviousLog(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "ponder.db")
	database, err := db.Open(dbPath)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatalf("init db: %v", err)
	}

	currentLogPath := filepath.Join(tmpDir, "Player.log")
	previousLogPath := filepath.Join(tmpDir, "Player-prev.log")
	if err := os.WriteFile(currentLogPath, nil, 0o644); err != nil {
		t.Fatalf("write current log: %v", err)
	}
	previousLines := []string{
		`{"clientId":"self-user","screenName":"Self"}`,
		`{"timestamp":"1785082945000","matchGameRoomStateChangedEvent":{"gameRoomInfo":{"gameRoomConfig":{"reservedPlayers":[{"userId":"opp-user","playerName":"Opp","systemSeatId":1,"teamId":1,"eventId":"Traditional_Ladder"},{"userId":"self-user","playerName":"Self","systemSeatId":2,"teamId":2,"eventId":"Traditional_Ladder"}],"matchId":"previous-log-match"},"stateType":"MatchGameRoomStateType_Playing"}}}`,
		`{"timestamp":"1785082945444","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_ConnectResp","systemSeatIds":[2],"connectResp":{"deckMessage":{"deckCards":[100,100,200],"sideboardCards":[300]}}},{"type":"GREMessageType_GameStateMessage","systemSeatIds":[2],"gameStateMessage":{"type":"GameStateType_Full","gameStateId":1,"gameInfo":{"matchID":"previous-log-match","gameNumber":1,"stage":"GameStage_Start"}}}]}}`,
		`[UnityCrossThreadLogger]7/26/2026 9:26:47 AM: self-user to Match: ClientToGremessage`,
		`{"payload":{"type":"ClientMessageType_SubmitDeckResp","submitDeckResp":{"deck":{"deckCards":[100,200,300],"sideboardCards":[100]}}}}`,
		`{"timestamp":"1785083207407","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_GameStateMessage","systemSeatIds":[2],"gameStateMessage":{"type":"GameStateType_Full","gameStateId":1,"gameInfo":{"matchID":"previous-log-match","gameNumber":2,"stage":"GameStage_Start"}}}]}}`,
	}
	if err := os.WriteFile(previousLogPath, []byte(strings.Join(previousLines, "\n")+"\n"), 0o644); err != nil {
		t.Fatalf("write previous log: %v", err)
	}

	service, err := NewService(Options{
		Store:               db.NewStore(database),
		DBPath:              dbPath,
		SupportDir:          filepath.Join(tmpDir, "support"),
		DefaultLogPath:      currentLogPath,
		DefaultPrevLogPath:  previousLogPath,
		DefaultPollInterval: time.Hour,
	})
	if err != nil {
		t.Fatalf("new service: %v", err)
	}
	if _, err := service.StartLive(); err != nil {
		t.Fatalf("start live: %v", err)
	}
	defer func() {
		_, _ = service.StopLive()
	}()

	deadline := time.Now().Add(2 * time.Second)
	for {
		var snapshots int64
		err := database.QueryRowContext(ctx, `
			SELECT COUNT(*)
			FROM match_game_deck_snapshots s
			JOIN matches m ON m.id = s.match_id
			WHERE m.arena_match_id = 'previous-log-match' AND s.game_number = 2
		`).Scan(&snapshots)
		if err != nil {
			t.Fatalf("count previous-log snapshots: %v", err)
		}
		if snapshots == 1 && service.LiveHistoryRevision() > 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the initial live pass did not publish the previous log's history")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestStartLiveRestoresMatchContextAfterStop(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	dir := t.TempDir()
	database, err := db.Open(filepath.Join(dir, "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := db.Init(ctx, database); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(dir, "Player.log")
	initial := []string{
		`{"clientId":"self-user","screenName":"Self"}`,
		`{"timestamp":"1772330782273","matchGameRoomStateChangedEvent":{"gameRoomInfo":{"gameRoomConfig":{"reservedPlayers":[{"userId":"opp-user","playerName":"Opp","systemSeatId":1,"teamId":1,"eventId":"Traditional_Ladder"},{"userId":"self-user","playerName":"Self","systemSeatId":2,"teamId":2,"eventId":"Traditional_Ladder"}],"matchId":"live-restart"},"stateType":"MatchGameRoomStateType_Playing"}}}`,
		`{"timestamp":"1772330782309","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_GameStateMessage","systemSeatIds":[2],"gameStateMessage":{"type":"GameStateType_Full","gameStateId":1,"gameInfo":{"matchID":"live-restart","gameNumber":2},"turnInfo":{"phase":"Phase_Main1","turnNumber":3},"zones":[{"zoneId":28,"type":"ZoneType_Battlefield"}],"gameObjects":[{"instanceId":101,"grpId":5001,"type":"GameObjectType_Card","zoneId":28,"visibility":"Visibility_Public","ownerSeatId":1}]}}]}}`,
	}
	if err := os.WriteFile(logPath, []byte(strings.Join(initial, "\n")+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	service, err := NewService(Options{Store: db.NewStore(database), DBPath: filepath.Join(dir, "test.db"), SupportDir: filepath.Join(dir, "support"), DefaultLogPath: logPath, DefaultPrevLogPath: filepath.Join(dir, "Player-prev.log"), DefaultPollInterval: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	defer service.StopLive()
	tick := func() {
		t.Helper()
		if _, err := service.StartLive(); err != nil {
			t.Fatal(err)
		}
		deadline := time.Now().Add(3 * time.Second)
		for service.Status().LiveLastTickAt == "" {
			if time.Now().After(deadline) {
				t.Fatal("live initial pass did not finish")
			}
			time.Sleep(10 * time.Millisecond)
		}
		if status := service.Status(); status.LastError != "" {
			t.Fatalf("live error: %s", status.LastError)
		}
		if _, err := service.StopLive(); err != nil {
			t.Fatal(err)
		}
	}
	tick()
	initialRevision := service.LiveHistoryRevision()
	if initialRevision == 0 {
		t.Fatal("the initial match did not advance the history revision")
	}
	file, err := os.OpenFile(logPath, os.O_APPEND|os.O_WRONLY, 0600)
	if err != nil {
		t.Fatal(err)
	}
	diff := `{"timestamp":"1772330782310","greToClientEvent":{"greToClientMessages":[{"type":"GREMessageType_GameStateMessage","gameStateMessage":{"type":"GameStateType_Diff","gameStateId":2,"prevGameStateId":1,"gameObjects":[{"instanceId":102,"grpId":5002,"type":"GameObjectType_Card","zoneId":28,"visibility":"Visibility_Public","ownerSeatId":1}]}}]}}`
	if _, err := file.WriteString(diff + "\n"); err != nil {
		t.Fatal(err)
	}
	file.Close()
	for range 3 {
		tick()
	}
	if got := service.LiveHistoryRevision(); got != initialRevision {
		t.Fatalf("replay traffic and idle restarts changed the history revision from %d to %d", initialRevision, got)
	}
	var plays, opponentCards, frames, correctContext int
	for _, item := range []struct {
		query string
		dest  *int
	}{
		{`SELECT count(*) FROM match_card_plays`, &plays},
		{`SELECT count(*) FROM match_opponent_card_instances`, &opponentCards},
		{`SELECT count(*) FROM match_replay_frames`, &frames},
		{`SELECT count(*) FROM match_card_plays WHERE game_number=2 AND turn_number=3 AND phase='main1'`, &correctContext},
	} {
		if err := database.QueryRowContext(ctx, item.query).Scan(item.dest); err != nil {
			t.Fatal(err)
		}
	}
	if plays != 2 || opponentCards != 2 || frames != 2 || correctContext != 2 {
		t.Fatalf("after repeated stop/start: plays=%d opponent=%d frames=%d correct context=%d, want 2 each", plays, opponentCards, frames, correctContext)
	}
}

func TestAutoStartLiveWaitsForMissingLog(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		dir := t.TempDir()
		dbPath := filepath.Join(dir, "ponder.db")
		database, err := db.Open(dbPath)
		if err != nil {
			t.Fatal(err)
		}
		defer database.Close()
		if err := db.Init(t.Context(), database); err != nil {
			t.Fatal(err)
		}

		logDir := filepath.Join(dir, "arena")
		logPath := filepath.Join(logDir, "Player.log")
		parsed := make(chan struct{}, 1)
		service, err := NewService(Options{
			Store:               db.NewStore(database),
			DBPath:              dbPath,
			SupportDir:          dir,
			DefaultLogPath:      logPath,
			DefaultPrevLogPath:  filepath.Join(logDir, "Player-prev.log"),
			DefaultPollInterval: time.Second,
			LiveDataChanged:     func() { parsed <- struct{}{} },
		})
		if err != nil {
			t.Fatal(err)
		}
		defer service.StopLive()
		started, err := service.MaybeAutoStartLive()
		if err != nil || !started {
			t.Fatalf("auto-start with no log: started=%t, error=%v", started, err)
		}

		time.Sleep(3 * time.Second)
		if status := service.Status(); !status.LiveRunning || status.ActiveLogPathExists || status.LastError != "" || status.LiveLastTickAt != "" {
			t.Fatalf("while waiting: live=%t, log exists=%t, error=%q, last tick=%q",
				status.LiveRunning, status.ActiveLogPathExists, status.LastError, status.LiveLastTickAt)
		}
		if err := os.Mkdir(logDir, 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(logPath, []byte("Arena log line\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		select {
		case <-parsed:
		case <-time.After(500 * time.Millisecond):
			t.Fatal("the log was not picked up by the file change check")
		}
		status := service.Status()
		if status.LastLiveActivity == nil || status.LastLiveActivity.LinesRead != 1 || status.LastError != "" {
			t.Fatalf("after the log appeared: activity=%+v, error=%q", status.LastLiveActivity, status.LastError)
		}
	})
}
