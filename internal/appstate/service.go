package appstate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/solean/ponder/internal/ai"
	"github.com/solean/ponder/internal/applog"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/ingest"
	"github.com/solean/ponder/internal/model"
	"github.com/solean/ponder/internal/version"
)

const defaultPollInterval = 2 * time.Second

// Stat is cheap; only changed files enter the parser between regular polls.
const liveLogCheckInterval = 100 * time.Millisecond

const supportDirName = "ponder"

type Options struct {
	Store               *db.Store
	DBPath              string
	SupportDir          string
	ConfigPath          string
	DefaultLogPath      string
	DefaultPrevLogPath  string
	DefaultPollInterval time.Duration
	// AppLogDir is where the app writes its own log files; empty when it
	// logs only to stderr (development builds, headless serve).
	AppLogDir              string
	Capabilities           Capabilities
	OverlayShortcutChanged func(string) error
	AppIconChanged         func(string) error
	// LiveDataChanged runs after a successful live parse commits new lines.
	// It must return promptly and is called without holding the service lock.
	LiveDataChanged func()
}

// Capabilities advertises native-shell integrations available to the frontend.
// These are false in headless serve mode; the desktop app enables supported ones.
type Capabilities struct {
	PickFile bool `json:"pickFile"`
	Reveal   bool `json:"reveal"`
	AppIcon  bool `json:"appIcon"`
}

type Config struct {
	AppIcon             string           `json:"appIcon"`
	Overlay             *OverlaySettings `json:"overlay,omitempty"`
	LogPath             string           `json:"logPath"`
	PollIntervalSeconds int              `json:"pollIntervalSeconds"`
	IncludePrev         bool             `json:"includePrev"`
	AutoStartLive       bool             `json:"autoStartLive"`
	AutoCheckUpdates    bool             `json:"autoCheckUpdates"`
	// StartHiddenAtLogin keeps the main window closed when the launch-at-login
	// agent starts the app; only the menu bar item appears.
	StartHiddenAtLogin bool   `json:"startHiddenAtLogin"`
	AIProvider         string `json:"aiProvider"`
	AIModel            string `json:"aiModel"`
	// SeventeenLandsUserGroup limits draft card ratings to one 17Lands player
	// group ("top", "middle", "bottom"); empty rates across all players.
	SeventeenLandsUserGroup string `json:"seventeenLandsUserGroup"`
	// SeventeenLandsFormat pins draft card ratings to one 17Lands event type
	// (e.g. "PremierDraft"); empty uses the format of the draft being viewed.
	SeventeenLandsFormat string `json:"seventeenLandsFormat"`
	// ArenaAccount limits lists and stats to one Arena account: a persona ID,
	// ArenaAccountAll, or empty for the account the live log shows while
	// Arena runs (every account otherwise).
	ArenaAccount string `json:"arenaAccount"`
}

// ArenaAccountAll is the ArenaAccount setting that shows every account.
const ArenaAccountAll = "all"

var seventeenLandsUserGroups = map[string]bool{"top": true, "middle": true, "bottom": true}

var seventeenLandsFormats = map[string]bool{
	"PremierDraft": true,
	"TradDraft":    true,
	"QuickDraft":   true,
	"PickTwoDraft": true,
}

// UpdateCheck is the outcome of a GitHub release check. CheckedAt lets the UI
// show how fresh the result is.
type UpdateCheck struct {
	CurrentVersion  string `json:"currentVersion"`
	LatestVersion   string `json:"latestVersion,omitempty"`
	UpdateAvailable bool   `json:"updateAvailable"`
	ReleaseURL      string `json:"releaseUrl,omitempty"`
	Note            string `json:"note,omitempty"`
	CheckedAt       string `json:"checkedAt,omitempty"`
}

type OperationResult struct {
	Kind             string   `json:"kind"`
	Files            []string `json:"files"`
	LinesRead        int64    `json:"linesRead"`
	BytesRead        int64    `json:"bytesRead"`
	RawEventsStored  int64    `json:"rawEventsStored"`
	MatchesUpserted  int64    `json:"matchesUpserted"`
	RankSnapshots    int64    `json:"rankSnapshots"`
	EconomySnapshots int64    `json:"economySnapshots"`
	DecksUpserted    int64    `json:"decksUpserted"`
	DraftPicksAdded  int64    `json:"draftPicksAdded"`
	StartedAt        string   `json:"startedAt"`
	CompletedAt      string   `json:"completedAt"`
	DurationMs       int64    `json:"durationMs"`
	HasActivity      bool     `json:"hasActivity"`
}

type Status struct {
	Version               string           `json:"version"`
	OSVersion             string           `json:"osVersion,omitempty"`
	DBPath                string           `json:"dbPath"`
	DBSizeBytes           int64            `json:"dbSizeBytes"`
	SupportDir            string           `json:"supportDir"`
	ConfigPath            string           `json:"configPath"`
	DefaultLogPath        string           `json:"defaultLogPath"`
	DefaultPrevLogPath    string           `json:"defaultPrevLogPath"`
	Config                Config           `json:"config"`
	ActiveLogPath         string           `json:"activeLogPath"`
	PreviousLogPath       string           `json:"previousLogPath"`
	ActiveLogPathExists   bool             `json:"activeLogPathExists"`
	PreviousLogPathExists bool             `json:"previousLogPathExists"`
	DetailedLogs          string           `json:"detailedLogs,omitempty"` // DetailedLogsEnabled, DetailedLogsDisabled, or "" if unknown.
	AppLogDir             string           `json:"appLogDir,omitempty"`
	AppLogPath            string           `json:"appLogPath,omitempty"`
	AppLogPathExists      bool             `json:"appLogPathExists"`
	LiveRunning           bool             `json:"liveRunning"`
	LiveStartedAt         string           `json:"liveStartedAt,omitempty"`
	LiveLastTickAt        string           `json:"liveLastTickAt,omitempty"`
	LastImport            *OperationResult `json:"lastImport,omitempty"`
	LastLiveActivity      *OperationResult `json:"lastLiveActivity,omitempty"`
	LastError             string           `json:"lastError,omitempty"`
	Capabilities          Capabilities     `json:"capabilities"`
	UpdateCheck           *UpdateCheck     `json:"updateCheck,omitempty"`
	ConfigReset           *ConfigReset     `json:"configReset,omitempty"`
	// LastDataFile is the last backup or export the user saved, or backup
	// they restored from, this session.
	LastDataFile string `json:"lastDataFile,omitempty"`
	// SafetyBackupPath is the copy of the data a restore or delete replaced.
	SafetyBackupPath string `json:"safetyBackupPath,omitempty"`
}

type Service struct {
	store              *db.Store
	dbPath             string
	supportDir         string
	configPath         string
	defaultLogPath     string
	defaultPrevLogPath string
	defaultPoll        time.Duration
	appLogDir          string
	capabilities       Capabilities

	updateMu               sync.Mutex
	overlayShortcutChanged func(string) error
	appIconChanged         func(string) error
	liveDataChanged        func()
	liveMu                 sync.Mutex // Serializes starting and joining the live loop.
	liveClosed             bool
	liveCancel             context.CancelFunc
	liveDone               chan struct{}
	mu                     sync.RWMutex
	config                 Config
	liveRunning            bool
	liveParser             *ingest.Parser
	liveStartedAt          time.Time
	liveLastTickAt         time.Time
	liveHistoryRevision    uint64
	lastImport             *OperationResult
	lastLiveActivity       *OperationResult
	lastError              string
	lastUpdateCheck        *UpdateCheck
	configReset            *ConfigReset
	lastDataFile           string
	lastSafetyBackup       string
}

func NewService(opts Options) (*Service, error) {
	if opts.Store == nil {
		return nil, fmt.Errorf("appstate store is required")
	}
	dbPath := strings.TrimSpace(opts.DBPath)
	if dbPath == "" {
		return nil, fmt.Errorf("appstate db path is required")
	}

	supportDir, err := resolveSupportDir(opts.SupportDir)
	if err != nil {
		return nil, err
	}

	configPath := strings.TrimSpace(opts.ConfigPath)
	if configPath == "" {
		configPath = filepath.Join(supportDir, "config.json")
	}

	currentLogPath := strings.TrimSpace(opts.DefaultLogPath)
	prevLogPath := strings.TrimSpace(opts.DefaultPrevLogPath)
	if currentLogPath == "" || prevLogPath == "" {
		current, prev, err := DefaultMTGALogPaths()
		if err == nil {
			if currentLogPath == "" {
				currentLogPath = current
			}
			if prevLogPath == "" {
				prevLogPath = prev
			}
		}
	}

	poll := opts.DefaultPollInterval
	if poll <= 0 {
		poll = defaultPollInterval
	}

	cfg := Config{
		PollIntervalSeconds: max(1, int(poll.Round(time.Second)/time.Second)),
		IncludePrev:         true,
		AutoStartLive:       true,
		AutoCheckUpdates:    true,
		AIProvider:          ai.DefaultProvider,
		AIModel:             ai.DefaultClaudeModel,
	}

	var configReset *ConfigReset
	if raw, err := os.ReadFile(configPath); err == nil {
		var saved Config
		if unmarshalErr := json.Unmarshal(raw, &saved); unmarshalErr == nil {
			cfg = normalizeConfig(saved, poll)
		} else {
			configReset = backupCorruptConfig(configPath, raw, unmarshalErr, time.Now())
			log.Printf("appstate: %s; starting with default settings (backup: %q)", configReset.Reason, configReset.BackupPath)
		}
	} else if !os.IsNotExist(err) {
		return nil, fmt.Errorf("read appstate config: %w", err)
	}

	return &Service{
		store:                  opts.Store,
		dbPath:                 dbPath,
		supportDir:             supportDir,
		configPath:             configPath,
		defaultLogPath:         currentLogPath,
		defaultPrevLogPath:     prevLogPath,
		defaultPoll:            poll,
		appLogDir:              strings.TrimSpace(opts.AppLogDir),
		capabilities:           opts.Capabilities,
		config:                 normalizeConfig(cfg, poll),
		overlayShortcutChanged: opts.OverlayShortcutChanged,
		appIconChanged:         opts.AppIconChanged,
		liveDataChanged:        opts.LiveDataChanged,
		configReset:            configReset,
	}, nil
}

func (s *Service) Status() Status {
	s.mu.RLock()
	cfg := s.config
	liveRunning := s.liveRunning
	liveStartedAt := s.liveStartedAt
	liveLastTickAt := s.liveLastTickAt
	lastImport := cloneOperationResult(s.lastImport)
	lastLiveActivity := cloneOperationResult(s.lastLiveActivity)
	lastError := s.lastError
	var lastUpdateCheck *UpdateCheck
	if s.lastUpdateCheck != nil {
		cloned := *s.lastUpdateCheck
		lastUpdateCheck = &cloned
	}
	var configReset *ConfigReset
	if s.configReset != nil {
		cloned := *s.configReset
		configReset = &cloned
	}
	lastDataFile := s.lastDataFile
	lastSafetyBackup := s.lastSafetyBackup
	s.mu.RUnlock()

	activeLogPath := strings.TrimSpace(cfg.LogPath)
	if activeLogPath == "" {
		activeLogPath = s.defaultLogPath
	}

	prevLogPath := ""
	if strings.TrimSpace(cfg.LogPath) == "" && cfg.IncludePrev {
		prevLogPath = s.defaultPrevLogPath
	}

	appLogPath := ""
	if s.appLogDir != "" {
		appLogPath = filepath.Join(s.appLogDir, applog.FileName)
	}

	return Status{
		Version:               version.Version,
		OSVersion:             osVersion(),
		DBPath:                s.dbPath,
		DBSizeBytes:           databaseSize(s.dbPath),
		SupportDir:            s.supportDir,
		ConfigPath:            s.configPath,
		DefaultLogPath:        s.defaultLogPath,
		DefaultPrevLogPath:    s.defaultPrevLogPath,
		Config:                cfg,
		ActiveLogPath:         activeLogPath,
		PreviousLogPath:       prevLogPath,
		ActiveLogPathExists:   fileExists(activeLogPath),
		PreviousLogPathExists: fileExists(prevLogPath),
		DetailedLogs:          detectDetailedLogs(activeLogPath),
		AppLogDir:             s.appLogDir,
		AppLogPath:            appLogPath,
		AppLogPathExists:      fileExists(appLogPath),
		LiveRunning:           liveRunning,
		LiveStartedAt:         formatTime(liveStartedAt),
		LiveLastTickAt:        formatTime(liveLastTickAt),
		LastImport:            lastImport,
		LastLiveActivity:      lastLiveActivity,
		LastError:             lastError,
		Capabilities:          s.capabilities,
		UpdateCheck:           lastUpdateCheck,
		ConfigReset:           configReset,
		LastDataFile:          lastDataFile,
		SafetyBackupPath:      lastSafetyBackup,
	}
}

// DismissConfigReset clears the startup notice about a reset config once the
// user has seen it. The backup file stays where it is.
func (s *Service) DismissConfigReset() Status {
	s.mu.Lock()
	s.configReset = nil
	s.mu.Unlock()
	return s.Status()
}

// Config returns a snapshot of persisted runtime and AI preferences.
func (s *Service) Config() Config {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.config
}

// SetUpdateCheck records the latest release-check result so it rides along on
// the status payload instead of vanishing when the settings page unmounts.
func (s *Service) SetUpdateCheck(result UpdateCheck) {
	s.mu.Lock()
	s.lastUpdateCheck = &result
	s.mu.Unlock()
}

// MaybeAutoStartLive starts the live poller when the saved config asks for it.
// The poller waits if Arena has yet to create the active log.
func (s *Service) MaybeAutoStartLive() (bool, error) {
	s.mu.RLock()
	cfg := s.config
	running := s.liveRunning
	s.mu.RUnlock()

	if !cfg.AutoStartLive || running {
		return false, nil
	}
	if _, err := s.StartLive(); err != nil {
		return false, err
	}
	return true, nil
}

// RevealablePaths lists the filesystem paths the UI displays; the desktop
// reveal endpoint refuses anything outside this set.
func (s Status) RevealablePaths() []string {
	paths := []string{
		s.DBPath,
		s.SupportDir,
		s.ConfigPath,
		s.ActiveLogPath,
		s.PreviousLogPath,
		s.DefaultLogPath,
		s.DefaultPrevLogPath,
		s.AppLogDir,
		s.LastDataFile,
		s.SafetyBackupPath,
	}
	if s.ConfigReset != nil {
		paths = append(paths, s.ConfigReset.BackupPath)
	}
	return paths
}

// ErrInvalidAppIcon means UpdateConfig was asked for an app icon that doesn't
// exist. It's the caller's mistake, so the API reports it as a bad request.
var ErrInvalidAppIcon = errors.New("unknown app icon")

func (s *Service) UpdateConfig(next Config) (Status, error) {
	s.updateMu.Lock()
	defer s.updateMu.Unlock()
	previous := s.Config()
	next.Overlay = previous.Overlay // Dedicated overlay endpoint owns these settings.
	// Older clients omit this field when saving unrelated preferences.
	if next.AppIcon == "" {
		next.AppIcon = previous.AppIcon
	} else if !validAppIcon(next.AppIcon) {
		return s.Status(), ErrInvalidAppIcon
	}
	cfg := normalizeConfig(next, s.defaultPoll)
	iconChanged := cfg.AppIcon != previous.AppIcon
	if iconChanged {
		if s.appIconChanged == nil {
			return s.Status(), fmt.Errorf("app icon selection is unavailable")
		}
		if err := s.appIconChanged(cfg.AppIcon); err != nil {
			return s.Status(), err
		}
	}
	if err := s.saveConfig(cfg); err != nil {
		if iconChanged {
			if rollbackErr := s.appIconChanged(previous.AppIcon); rollbackErr != nil {
				return s.Status(), fmt.Errorf("%v; restore app icon: %w", err, rollbackErr)
			}
		}
		return s.Status(), err
	}

	s.liveMu.Lock()
	s.mu.Lock()
	restartLive := s.liveRunning && trackingConfigChanged(s.config, cfg)
	s.config = cfg
	s.mu.Unlock()

	var err error
	if restartLive {
		s.stopLive()
		if startErr := s.startLive(); startErr != nil {
			err = fmt.Errorf("%w: %w", ErrLiveRestartFailed, startErr)
			// startLive records the fixable failures; make sure the status
			// explains every other one too.
			s.mu.Lock()
			if s.lastError == "" {
				s.lastError = "Live tracking stopped because it couldn't restart with the new settings."
			}
			s.mu.Unlock()
		}
	}
	s.liveMu.Unlock()

	return s.Status(), err
}

// ErrLiveRestartFailed wraps the error when UpdateConfig saved the config but
// couldn't restart live tracking with it. Live tracking is then stopped, and
// the status's LastError says why.
var ErrLiveRestartFailed = errors.New("settings saved, but live tracking couldn't restart")

// Errors from ParseNow and StartLive that users can fix themselves, by stopping
// live tracking or changing the log path. The API reports them as bad requests
// with their message; anything else is an internal failure.
var (
	ErrLiveTrackingRunning = errors.New("stop live tracking before running a manual import")
	ErrNoDefaultLogs       = errors.New("no default MTGA logs found in ~/Library/Logs/Wizards Of The Coast/MTGA (use a custom log path)")
	ErrNoLogPath           = errors.New("no active MTGA log path configured")
	ErrLogNotFound         = errors.New("log file not found")
	ErrLogPathIsDirectory  = errors.New("log path is a directory")
)

func (s *Service) ParseNow(ctx context.Context, resume bool) (OperationResult, error) {
	s.mu.RLock()
	cfg := s.config
	liveRunning := s.liveRunning
	s.mu.RUnlock()

	if liveRunning {
		return OperationResult{}, ErrLiveTrackingRunning
	}

	logPaths, err := ResolveParseLogPaths(cfg.LogPath, cfg.IncludePrev)
	if err != nil {
		s.setLastError(err.Error())
		return OperationResult{}, err
	}

	parser := ingest.NewParser(s.store)
	statsByFile := make([]model.ParseStats, 0, len(logPaths))
	for _, logPath := range logPaths {
		if err := checkImportLogPath(logPath); err != nil {
			s.setLastError(err.Error())
			return OperationResult{}, err
		}
		stats, err := parser.ParseFile(ctx, logPath, resume)
		if err != nil {
			s.setLastError(err.Error())
			return OperationResult{}, fmt.Errorf("parse %s: %w", logPath, err)
		}
		statsByFile = append(statsByFile, stats)
	}

	result := summarizeOperation("import", logPaths, statsByFile)

	s.mu.Lock()
	s.lastImport = cloneOperationResult(&result)
	s.lastError = ""
	s.mu.Unlock()

	return result, nil
}

func (s *Service) StartLive() (Status, error) {
	s.liveMu.Lock()
	err := s.startLive()
	s.liveMu.Unlock()
	return s.Status(), err
}

// startLive must be called with liveMu held.
func (s *Service) startLive() error {
	if s.liveClosed {
		return errors.New("live tracking is shutting down")
	}
	if s.liveDone != nil {
		return nil
	}

	cfg := s.Config()
	activeLogPath := strings.TrimSpace(cfg.LogPath)
	if activeLogPath == "" {
		activeLogPath = s.defaultLogPath
	}
	if activeLogPath == "" {
		s.setLastError(ErrNoLogPath.Error())
		return ErrNoLogPath
	}
	if err := validateLiveLogPath(activeLogPath); err != nil {
		s.setLastError(err.Error())
		return err
	}

	poll := time.Duration(cfg.PollIntervalSeconds) * time.Second
	if poll <= 0 {
		poll = s.defaultPoll
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	initialLogPaths := s.initialLiveLogPaths(cfg, activeLogPath)
	s.liveCancel = cancel
	s.liveDone = done

	s.mu.Lock()
	s.liveRunning = true
	s.liveStartedAt = time.Now().UTC()
	s.liveLastTickAt = time.Time{}
	s.lastError = ""
	s.mu.Unlock()

	parser := ingest.NewParser(s.store)
	s.mu.Lock()
	s.liveParser = parser
	s.mu.Unlock()
	go s.runLiveLoop(ctx, done, parser, initialLogPaths, activeLogPath, poll)
	return nil
}

func (s *Service) StopLive() (Status, error) {
	s.liveMu.Lock()
	s.stopLive()
	s.liveMu.Unlock()
	return s.Status(), nil
}

// ShutdownLive stops and joins the poller and prevents it from being restarted.
func (s *Service) ShutdownLive() {
	s.liveMu.Lock()
	defer s.liveMu.Unlock()
	s.liveClosed = true
	s.stopLive()
}

// stopLive must be called with liveMu held. The loop can still take mu while
// finishing its current tick.
func (s *Service) stopLive() {
	if s.liveDone == nil {
		return
	}
	s.liveCancel()
	<-s.liveDone
	s.liveCancel = nil
	s.liveDone = nil
	s.mu.Lock()
	s.liveRunning = false
	s.liveParser = nil
	s.mu.Unlock()
}

// LiveArenaAccount returns the Arena account in the log live tracking reads,
// or "" when tracking is off or the log hasn't named an account yet.
func (s *Service) LiveArenaAccount() string {
	s.mu.RLock()
	parser := s.liveParser
	s.mu.RUnlock()
	if parser == nil {
		return ""
	}
	return parser.PersonaID()
}

// LiveHistoryRevision advances after live tracking commits history, including
// startup catch-up. It survives poller restarts and is cheap to read on every
// title bar poll, even when the whole match took place between two polls.
func (s *Service) LiveHistoryRevision() uint64 {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.liveHistoryRevision
}

func (s *Service) runLiveLoop(
	ctx context.Context,
	done chan struct{},
	parser *ingest.Parser,
	initialLogPaths []string,
	activeLogPath string,
	poll time.Duration,
) {
	defer close(done)

	runTick := func(logPaths []string) {
		parsedPaths := make([]string, 0, len(logPaths))
		statsByFile := make([]model.ParseStats, 0, len(logPaths))
		for _, logPath := range logPaths {
			stats, err := parser.ParseFile(ctx, logPath, true)
			if stats.HistoryChanged {
				s.mu.Lock()
				s.liveHistoryRevision++
				s.mu.Unlock()
			}
			if err != nil {
				// StopLive cancels mid-parse; that is not a tracking failure.
				if ctx.Err() != nil {
					return
				}
				if errors.Is(err, os.ErrNotExist) {
					continue
				}
				now := time.Now().UTC()
				s.mu.Lock()
				s.liveLastTickAt = now
				s.lastError = fmt.Sprintf("live parse error for %s: %v", logPath, err)
				s.mu.Unlock()
				return
			}
			parsedPaths = append(parsedPaths, logPath)
			statsByFile = append(statsByFile, stats)
		}
		if len(statsByFile) == 0 {
			return
		}
		now := time.Now().UTC()

		s.mu.Lock()
		s.liveLastTickAt = now
		result := summarizeOperation("live", parsedPaths, statsByFile)
		for _, stats := range statsByFile {
			result.HasActivity = result.HasActivity || hasActivity(stats)
		}
		if result.HasActivity {
			s.lastLiveActivity = cloneOperationResult(&result)
			s.lastError = ""
		}
		s.mu.Unlock()
		if result.LinesRead > 0 && s.liveDataChanged != nil {
			s.liveDataChanged()
		}
	}

	// Capture before parsing so writes arriving during a parse are noticed on
	// the next check. The regular poll remains a fallback for missed changes.
	lastInfo, _ := os.Stat(activeLogPath)
	runTick(initialLogPaths)

	ticker := time.NewTicker(poll)
	defer ticker.Stop()
	changeTicker := time.NewTicker(liveLogCheckInterval)
	defer changeTicker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			lastInfo, _ = os.Stat(activeLogPath)
			runTick([]string{activeLogPath})
		case <-changeTicker.C:
			info, err := os.Stat(activeLogPath)
			if err != nil {
				lastInfo = nil
				continue
			}
			if lastInfo != nil && os.SameFile(lastInfo, info) &&
				lastInfo.Size() == info.Size() && lastInfo.ModTime().Equal(info.ModTime()) {
				continue
			}
			lastInfo = info
			runTick([]string{activeLogPath})
		}
	}
}

func validateLiveLogPath(path string) error {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("check active log path: %w", err)
	}
	if info.IsDir() {
		return fmt.Errorf("%w: %s", ErrLogPathIsDirectory, path)
	}
	return nil
}

// checkImportLogPath reports a manual-import log that's missing or a directory
// as the user's mistake, before the parser turns it into an internal error.
func checkImportLogPath(path string) error {
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("%w: %s", ErrLogNotFound, path)
	}
	if err != nil {
		return fmt.Errorf("check log path: %w", err)
	}
	if info.IsDir() {
		return fmt.Errorf("%w: %s", ErrLogPathIsDirectory, path)
	}
	return nil
}

// initialLiveLogPaths imports the retained Player-prev.log once on each live
// start before tailing Player.log. Resume cursors make this cheap after the
// first pass, while ensuring one-time schema backfills that reset both cursors
// actually revisit both retained files.
func (s *Service) initialLiveLogPaths(cfg Config, activeLogPath string) []string {
	paths := make([]string, 0, 2)
	if strings.TrimSpace(cfg.LogPath) == "" && cfg.IncludePrev {
		previousLogPath := strings.TrimSpace(s.defaultPrevLogPath)
		if previousLogPath != "" && previousLogPath != activeLogPath && fileExists(previousLogPath) {
			paths = append(paths, previousLogPath)
		}
	}
	return append(paths, activeLogPath)
}

func (s *Service) saveConfig(cfg Config) error {
	payload, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal config: %w", err)
	}
	if err := WriteFileAtomic(s.configPath, append(payload, '\n'), 0o644); err != nil {
		return fmt.Errorf("write config: %w", err)
	}
	return nil
}

func (s *Service) setLastError(message string) {
	s.mu.Lock()
	s.lastError = strings.TrimSpace(message)
	s.mu.Unlock()
}

func resolveSupportDir(explicit string) (string, error) {
	explicit = strings.TrimSpace(explicit)
	if explicit != "" {
		return explicit, nil
	}
	return DefaultSupportDir()
}

// DefaultSupportDir resolves the Ponder application support directory.
func DefaultSupportDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", fmt.Errorf("resolve user config dir: %w", err)
	}
	return supportDirPath(base), nil
}

func supportDirPath(base string) string {
	return filepath.Join(base, supportDirName)
}

func normalizeConfig(cfg Config, poll time.Duration) Config {
	if !validAppIcon(cfg.AppIcon) {
		cfg.AppIcon = "white"
	}
	if cfg.Overlay == nil || ValidateOverlaySettings(*cfg.Overlay) != nil {
		defaults := DefaultOverlaySettings()
		cfg.Overlay = &defaults
	}
	cfg.LogPath = strings.TrimSpace(cfg.LogPath)
	if cfg.PollIntervalSeconds <= 0 {
		cfg.PollIntervalSeconds = max(1, int(poll.Round(time.Second)/time.Second))
	}
	cfg.AIProvider = ai.NormalizeProvider(cfg.AIProvider)
	cfg.AIModel = ai.NormalizeModel(cfg.AIProvider, cfg.AIModel)
	if !seventeenLandsUserGroups[cfg.SeventeenLandsUserGroup] {
		cfg.SeventeenLandsUserGroup = ""
	}
	if !seventeenLandsFormats[cfg.SeventeenLandsFormat] {
		cfg.SeventeenLandsFormat = ""
	}
	cfg.ArenaAccount = strings.TrimSpace(cfg.ArenaAccount)
	if cfg.ArenaAccount != ArenaAccountAll && !db.IsValidPersonaID(cfg.ArenaAccount) {
		cfg.ArenaAccount = ""
	}
	return cfg
}

func validAppIcon(value string) bool {
	switch value {
	case "white", "blue", "charcoal",
		"ember-light", "ember-dark", "bamboo-light", "bamboo-dark",
		"steel-light", "steel-dark", "white-light", "white-dark",
		"verdigris-light", "verdigris-dark",
		"solarized-light", "solarized-dark", "tokyo-light", "tokyo-dark",
		"charcoal-light", "charcoal-dark":
		return true
	}
	return false
}

func trackingConfigChanged(a, b Config) bool {
	return a.LogPath != b.LogPath ||
		a.PollIntervalSeconds != b.PollIntervalSeconds ||
		a.IncludePrev != b.IncludePrev ||
		a.AutoStartLive != b.AutoStartLive
}

func summarizeOperation(kind string, paths []string, stats []model.ParseStats) OperationResult {
	out := OperationResult{
		Kind:  kind,
		Files: append([]string(nil), paths...),
	}
	if len(stats) == 0 {
		now := time.Now().UTC()
		out.StartedAt = now.Format(time.RFC3339Nano)
		out.CompletedAt = out.StartedAt
		return out
	}

	startedAt := stats[0].StartedAt
	completedAt := stats[0].CompletedAt
	for _, item := range stats {
		if item.StartedAt.Before(startedAt) {
			startedAt = item.StartedAt
		}
		if item.CompletedAt.After(completedAt) {
			completedAt = item.CompletedAt
		}
		out.LinesRead += item.LinesRead
		out.BytesRead += item.BytesRead
		out.RawEventsStored += item.RawEventsStored
		out.MatchesUpserted += item.MatchesUpserted
		out.RankSnapshots += item.RankSnapshots
		out.EconomySnapshots += item.EconomySnapshots
		out.DecksUpserted += item.DecksUpserted
		out.DraftPicksAdded += item.DraftPicksAdded
	}
	out.StartedAt = formatTime(startedAt)
	out.CompletedAt = formatTime(completedAt)
	out.DurationMs = completedAt.Sub(startedAt).Milliseconds()
	out.HasActivity = out.LinesRead > 0 ||
		out.RawEventsStored > 0 ||
		out.MatchesUpserted > 0 ||
		out.EconomySnapshots > 0 ||
		out.DecksUpserted > 0 ||
		out.DraftPicksAdded > 0
	return out
}

func cloneOperationResult(result *OperationResult) *OperationResult {
	if result == nil {
		return nil
	}
	cloned := *result
	cloned.Files = append([]string(nil), result.Files...)
	return &cloned
}

// databaseSize totals the SQLite database file plus its -wal/-shm sidecars.
func databaseSize(dbPath string) int64 {
	dbPath = strings.TrimSpace(dbPath)
	if dbPath == "" {
		return 0
	}
	var total int64
	for _, path := range []string{dbPath, dbPath + "-wal", dbPath + "-shm"} {
		if info, err := os.Stat(path); err == nil && !info.IsDir() {
			total += info.Size()
		}
	}
	return total
}

func fileExists(path string) bool {
	path = strings.TrimSpace(path)
	if path == "" {
		return false
	}
	info, err := os.Stat(path)
	return err == nil && !info.IsDir()
}

func hasActivity(stats model.ParseStats) bool {
	return stats.LinesRead > 0 ||
		stats.RawEventsStored > 0 ||
		stats.MatchesUpserted > 0 ||
		stats.EconomySnapshots > 0 ||
		stats.DecksUpserted > 0 ||
		stats.DraftPicksAdded > 0
}

func formatTime(value time.Time) string {
	if value.IsZero() {
		return ""
	}
	return value.UTC().Format(time.RFC3339Nano)
}
