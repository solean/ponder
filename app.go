package main

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/solean/ponder/internal/api"
	"github.com/solean/ponder/internal/applog"
	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/model"
)

const (
	// devAPIEnvVar optionally exposes the API on a localhost port for browser
	// development (`bun run dev:desktop`). Set to an address ("127.0.0.1:39123")
	// or "1" for that default. The desktop webview itself never needs it: the API
	// is mounted on the Wails asset server, same-origin.
	devAPIEnvVar = "PONDER_DEV_API"

	// desktopDBEnvVar lets local Wails development reuse an existing database.
	// Installed apps use the application-support database when it is unset.
	desktopDBEnvVar = "PONDER_DB_PATH"

	// Cursor polling drives previews only; the native window never captures input.
	overlayPointerPollInterval = time.Second / 30

	// A still cursor's position is resent this often anyway, so hover catches
	// up when rows move under it (a refetched deck list, a resized panel).
	overlayPointerRefreshInterval = 500 * time.Millisecond

	// mtgaBundleID identifies the MTG Arena client the overlay belongs to. The
	// overlay is bound to that application: it is only ever on screen while
	// Arena is frontmost, and never floats above other apps.
	mtgaBundleID = appstate.ArenaBundleID
)

type App struct {
	start         func() // startup, replaced in tests.
	cancel        context.CancelFunc
	database      *sql.DB
	staticAssets  fs.FS
	logDir        string // Where the app's own logs go; "" when not logging to a file.
	wailsApp      *application.App
	mainWindow    application.Window
	overlayWindow application.Window

	mu             sync.RWMutex
	apiHandler     http.Handler
	recovery       http.Handler // Answers the API after a failed startup, until a retry.
	startupErr     string
	shuttingDown   bool
	runtimeService *appstate.Service
	store          *db.Store
	trayCancel     context.CancelFunc

	overlayHidden        bool
	overlayWake          chan struct{}
	overlayMenuItem      *application.MenuItem
	overlayShortcutLabel string // Shown in menus; "" while another app holds the shortcut.
	overlayShortcut      overlayShortcutBinding
}

func NewApp(staticAssets fs.FS, logDir string) *App {
	a := &App{staticAssets: staticAssets, logDir: logDir, overlayWake: make(chan struct{}, 1)}
	a.overlayShortcut.onPress = a.pressOverlayShortcut
	a.overlayShortcut.onLabel = a.setOverlayShortcutLabel
	a.start = a.startup
	return a
}

func (a *App) setDesktopRuntime(
	wailsApp *application.App,
	mainWindow, overlayWindow application.Window,
) {
	a.wailsApp = wailsApp
	a.mainWindow = mainWindow
	a.overlayWindow = overlayWindow
	a.overlayShortcut.registrar = wailsApp.GlobalShortcut
}

// APIMiddleware mounts the backend API on the Wails asset server so the
// frontend reaches it same-origin: no listening port, no CORS exposure, no
// port collisions. API calls get a 503 until startup finishes. If it failed,
// api.StartupRecovery answers them instead.
func (a *App) APIMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") {
			next.ServeHTTP(w, r)
			return
		}

		a.mu.RLock()
		handler := a.apiHandler
		if handler == nil {
			handler = a.recovery
		}
		a.mu.RUnlock()

		if handler == nil {
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusServiceUnavailable)
			_ = json.NewEncoder(w).Encode(map[string]string{"error": "backend is starting", "status": "starting"})
			return
		}
		handler.ServeHTTP(w, r)
	})
}

func (a *App) onSecondInstanceLaunch(data application.SecondInstanceData) {
	// Turning on launch at login loads the login agent right away, and its
	// RunAtLoad starts a second copy with the login flag. That copy only
	// hands off and quits, so the running app stays as it is.
	if appstate.LaunchedAtLogin(data.Args) {
		return
	}
	a.showMainWindow()
}

// showMainWindow brings the main window forward from the menu bar, a Dock
// click, or a second launch. It ends a hidden login launch first, so the Dock
// icon and Cmd-Tab entry return with the window.
func (a *App) showMainWindow() {
	if a.mainWindow == nil {
		return
	}
	appActivationPolicy.mainWindowShown()
	a.mainWindow.UnMinimise()
	a.mainWindow.Show()
	a.mainWindow.Focus()
}

// failStartup records a startup error, so the window can explain it and offer
// ways to recover. dbPath is "" when startup failed before choosing one.
func (a *App) failStartup(stage string, err error, dbPath string) {
	message := fmt.Sprintf("%s: %v", stage, err)
	log.Printf("desktop startup failed: %s", message)

	appLogPath := ""
	if a.logDir != "" {
		appLogPath = filepath.Join(a.logDir, applog.FileName)
	}
	recovery := api.StartupRecovery{
		Failure: api.DescribeStartupFailure(db.ClassifyOpenFailure(err), message, dbPath, appLogPath),
		Desktop: a,
		Retry:   a.retryStartup,
		Quit: func() {
			if a.wailsApp != nil {
				a.wailsApp.Quit()
			}
		},
	}.Handler()

	a.mu.Lock()
	a.startupErr = message
	a.recovery = recovery
	a.mu.Unlock()
}

// retryStartup runs startup again after it failed, for when the user has fixed
// the cause. A failed startup has closed everything it opened, so nothing is
// left over from the last attempt. It does nothing unless startup has failed,
// so pressing the button twice starts Ponder once.
func (a *App) retryStartup() {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.recovery == nil || a.shuttingDown {
		return
	}
	a.startupErr = ""
	a.recovery = nil
	log.Printf("retrying desktop startup")
	go a.start()
}

// startHiddenAtLogin reports whether a login launch should keep the main
// window closed. A failed startup always shows the window so the error is
// visible.
func (a *App) startHiddenAtLogin() bool {
	a.mu.RLock()
	runtimeService := a.runtimeService
	failed := a.startupErr != ""
	a.mu.RUnlock()
	return !failed && runtimeService != nil && runtimeService.Config().StartHiddenAtLogin
}

// PickLogFile satisfies api.Desktop with a native open dialog. Returns "" if
// the user cancels.
func (a *App) PickLogFile() (string, error) {
	if a.wailsApp == nil {
		return "", fmt.Errorf("desktop runtime not ready")
	}
	defaultDir := ""
	if currentLogPath, _, err := appstate.DefaultMTGALogPaths(); err == nil {
		defaultDir = filepath.Dir(currentLogPath)
	}
	return a.wailsApp.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles:       true,
		CanChooseDirectories: false,
		Title:                "Choose MTGA log file",
		Directory:            defaultDir,
		Filters: []application.FileFilter{
			{DisplayName: "Log files (*.log)", Pattern: "*.log"},
			{DisplayName: "All files", Pattern: "*"},
		},
	}).PromptForSingleSelection()
}

// ChooseSavePath satisfies api.Desktop with a native save dialog, attached to
// the main window. Returns "" if the user cancels.
func (a *App) ChooseSavePath(options api.FileDialog) (string, error) {
	if a.wailsApp == nil {
		return "", fmt.Errorf("desktop runtime not ready")
	}
	dialog := a.wailsApp.Dialog.SaveFileWithOptions(&application.SaveFileDialogOptions{
		CanCreateDirectories: true,
		Title:                options.Title,
		Message:              options.Title,
		Filename:             options.DefaultName,
		ButtonText:           options.ButtonText,
		Filters:              dialogFilters(options.Filters),
		Window:               a.mainWindow,
	})
	return dialog.PromptForSingleSelection()
}

// ChooseOpenPath satisfies api.Desktop with a native open dialog for one file,
// attached to the main window. Returns "" if the user cancels.
func (a *App) ChooseOpenPath(options api.FileDialog) (string, error) {
	if a.wailsApp == nil {
		return "", fmt.Errorf("desktop runtime not ready")
	}
	return a.wailsApp.Dialog.OpenFileWithOptions(&application.OpenFileDialogOptions{
		CanChooseFiles:       true,
		CanChooseDirectories: false,
		Title:                options.Title,
		Message:              options.Title,
		ButtonText:           options.ButtonText,
		Filters:              dialogFilters(options.Filters),
		Window:               a.mainWindow,
	}).PromptForSingleSelection()
}

func dialogFilters(filters []api.FileFilter) []application.FileFilter {
	converted := make([]application.FileFilter, 0, len(filters))
	for _, filter := range filters {
		converted = append(converted, application.FileFilter{DisplayName: filter.DisplayName, Pattern: filter.Pattern})
	}
	return converted
}

// RevealPath satisfies api.Desktop: selects an existing file in the platform
// file manager, opens a directory, or falls back to the parent of a missing
// path.
func (a *App) RevealPath(path string) error {
	if a.wailsApp == nil {
		return fmt.Errorf("desktop runtime not ready")
	}
	info, err := os.Stat(path)
	switch {
	case err != nil && os.IsNotExist(err):
		return a.wailsApp.Env.OpenFileManager(filepath.Dir(path), false)
	case err != nil:
		return err
	case info.IsDir():
		return a.wailsApp.Env.OpenFileManager(path, false)
	default:
		return a.wailsApp.Env.OpenFileManager(path, true)
	}
}

// OpenURL satisfies api.Desktop by opening a link in the user's default browser.
func (a *App) OpenURL(rawURL string) error {
	if a.wailsApp == nil {
		return fmt.Errorf("desktop runtime not ready")
	}
	return a.wailsApp.Browser.OpenURL(rawURL)
}

func (a *App) startup() {
	supportDir, err := appstate.DefaultSupportDir()
	if err != nil {
		a.failStartup("resolve support dir", err, "")
		return
	}
	dbPath := desktopDatabasePath(supportDir)
	if err := os.MkdirAll(supportDir, 0o755); err != nil {
		a.failStartup("create support dir", err, dbPath)
		return
	}
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o755); err != nil {
		a.failStartup("create database dir", err, dbPath)
		return
	}
	log.Printf("using desktop database: %s", dbPath)
	database, err := db.Open(dbPath)
	if err != nil {
		a.failStartup("open database", err, dbPath)
		return
	}
	if err := db.Init(context.Background(), database); err != nil {
		_ = database.Close()
		a.failStartup("initialize database", err, dbPath)
		return
	}

	store := db.NewStore(database)
	currentLogPath, prevLogPath, _ := appstate.DefaultMTGALogPaths()
	runtimeService, err := appstate.NewService(appstate.Options{
		Store:                  store,
		DBPath:                 dbPath,
		SupportDir:             supportDir,
		OverlayShortcutChanged: a.overlayShortcut.change,
		AppIconChanged:         setAppIcon,
		LiveDataChanged:        a.wakeOverlayMonitor,
		DefaultLogPath:         currentLogPath,
		DefaultPrevLogPath:     prevLogPath,
		AppLogDir:              a.logDir,
		Capabilities: appstate.Capabilities{
			PickFile: true,
			Reveal:   true,
			AppIcon:  appIconSupported,
		},
	})
	if err != nil {
		_ = database.Close()
		a.failStartup("initialize runtime state", err, dbPath)
		return
	}

	// Older builds wrote a LaunchAgent with the app's absolute path. Move it
	// to the system login item, which follows the app when it moves.
	if err := appstate.RepairAutostart(); err != nil {
		log.Printf("repair launch at login: %v", err)
	}
	if appIconSupported {
		if err := setAppIcon(runtimeService.Config().AppIcon); err != nil {
			log.Printf("restore app icon: %v", err)
		}
	}
	a.overlayShortcut.configure(runtimeService.OverlaySettings().Shortcut)
	server := api.NewServer(store, "", runtimeService)
	server.SetDesktop(a)
	server.SetArenaLocator(locateArena)
	server.SetArenaDeckViewSource(arenaDeckView)
	// The dev API listener below serves the whole app to a plain browser, so
	// give it the embedded frontend; deep links fall back to index.html there.
	server.SetStaticAssets(a.staticAssets)
	bgCtx, cancel := context.WithCancel(context.Background())

	// Quit can run while startup is initializing the database.
	a.mu.Lock()
	if a.shuttingDown {
		a.mu.Unlock()
		cancel()
		_ = database.Close()
		return
	}
	if started, err := runtimeService.MaybeAutoStartLive(); err != nil {
		log.Printf("auto-start live tracking failed: %v", err)
	} else if started {
		log.Printf("live tracking auto-started")
	}
	a.database = database
	a.cancel = cancel
	a.apiHandler = server.Handler()
	a.runtimeService = runtimeService
	a.store = store
	a.mu.Unlock()
	server.StartUpdateChecker(bgCtx)
	server.StartCardPreviewSync(bgCtx)
	a.startOverlayMonitor(bgCtx, store, runtimeService.OverlaySettings)

	devAddr := strings.TrimSpace(os.Getenv(devAPIEnvVar))
	if devAddr == "" && a.wailsApp != nil && a.wailsApp.Env.Info().Debug {
		// `wails3 dev` exposes the API locally so a regular browser at
		// the Vite dev server can reach it too. Production builds never listen.
		devAddr = "1"
	}
	if devAddr != "" {
		if devAddr == "1" || strings.EqualFold(devAddr, "true") {
			devAddr = "127.0.0.1:39123"
		}
		go func() {
			log.Printf("dev API listener enabled on %s", devAddr)
			if err := server.Run(bgCtx, devAddr); err != nil {
				log.Printf("dev API listener exited: %v", err)
			}
		}()
	}

	go runMaintenanceLoop(bgCtx, store)
}

const (
	// maintenanceInterval spaces passes for sessions that stay up for weeks
	// under launch at login.
	maintenanceInterval = 6 * time.Hour
	// maintenanceRetryInterval is how soon a pass deferred by a live match is
	// tried again.
	maintenanceRetryInterval = 15 * time.Minute
)

// runMaintenanceLoop runs database maintenance at startup and then every
// maintenanceInterval, deferring any pass that would land during a live match.
func runMaintenanceLoop(ctx context.Context, store *db.Store) {
	var delay time.Duration
	for {
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}

		result, ran, err := store.RunMaintenanceIfIdle(ctx)
		switch {
		case ctx.Err() != nil:
			return
		case err != nil:
			log.Printf("db maintenance failed (%+v): %v", result, err)
			delay = maintenanceInterval
		case !ran:
			delay = maintenanceRetryInterval
		default:
			if result.ReplaysArchived > 0 || result.ArchivesRecompressed > 0 || result.ArchivesConverted > 0 || result.RawEventsPruned > 0 || result.AnalyticsRefreshed > 0 {
				log.Printf("db maintenance: archived %d replays, recompressed %d archives, converted %d archives, pruned %d raw events, refreshed %d analytics records, vacuumed %t",
					result.ReplaysArchived, result.ArchivesRecompressed, result.ArchivesConverted, result.RawEventsPruned, result.AnalyticsRefreshed, result.Vacuumed)
			}
			delay = maintenanceInterval
			if result.Paused {
				delay = maintenanceRetryInterval
			}
		}
	}
}

// overlayShownScript forces the overlay's live query to refetch. A window that
// was ordered out can have its webview timers throttled or suspended, so the
// HUD would otherwise come back carrying whatever it last managed to poll.
const overlayShownScript = "window.dispatchEvent(new Event('ponder:overlay-shown'))"

func overlayDraftScript(draft *model.LiveDraft) string {
	detail, _ := json.Marshal(draft)
	return "window.dispatchEvent(new CustomEvent('ponder:draft-changed',{detail:" + string(detail) + "}))"
}

// overlayPointerFeed drops pointer events that repeat the last one sent, so a
// still cursor doesn't make the page hit-test every row 30 times a second.
// Comparing scripts also folds every off-overlay position into one null event.
type overlayPointerFeed struct {
	last   string
	sentAt time.Time
}

func (f *overlayPointerFeed) shouldSend(script string, now time.Time) bool {
	if script == f.last && now.Sub(f.sentAt) < overlayPointerRefreshInterval {
		return false
	}
	f.last, f.sentAt = script, now
	return true
}

// reset makes the next position go out even if it is unchanged, for when the
// page's content or the page itself changed under the cursor.
func (f *overlayPointerFeed) reset() {
	f.last = ""
}

func overlayPointerScript(x, y float64, supported bool) string {
	detail := "null"
	if supported && x >= 0 && x < 1 && y >= 0 && y < 1 {
		detail = fmt.Sprintf("{x:%f,y:%f}", x, y)
	}
	return "window.dispatchEvent(new CustomEvent('ponder:overlay-pointer',{detail:" + detail + "}))"
}

// overlayMenuLabel names the action performed by the app menu.
// The keystroke is part of the label rather than a menu
// accelerator: the shortcut only acts while Arena is in front, and a key
// equivalent would also toggle the overlay whenever Ponder is focused.
func overlayMenuLabel(hidden bool) string {
	return overlayMenuLabelWithShortcut(hidden, "CmdOrCtrl+Shift+O")
}

func overlayMenuLabelWithShortcut(hidden bool, shortcut string) string {
	action := "Hide Game Overlay"
	if hidden {
		action = "Show Game Overlay"
	}
	if shortcut == "" {
		return action + " (shortcut unavailable)"
	}
	return fmt.Sprintf("%s (%s)", action, overlayShortcutText(shortcut))
}

// overlayShortcutText spells a saved shortcut the way the platform's menus do.
func overlayShortcutText(shortcut string) string {
	if runtime.GOOS == "darwin" {
		shortcut = strings.ReplaceAll(shortcut, "CmdOrCtrl", "⌘")
		shortcut = strings.ReplaceAll(shortcut, "Cmd", "⌘")
		shortcut = strings.ReplaceAll(shortcut, "Super", "⌘")
		shortcut = strings.ReplaceAll(shortcut, "Ctrl", "⌃")
		shortcut = strings.ReplaceAll(shortcut, "Alt", "⌥")
		shortcut = strings.ReplaceAll(shortcut, "Shift", "⇧")
		shortcut = strings.ReplaceAll(shortcut, "+", "")
	} else {
		shortcut = strings.ReplaceAll(shortcut, "CmdOrCtrl", "Ctrl")
	}
	return shortcut
}

func (a *App) setOverlayMenuItem(item *application.MenuItem) {
	a.mu.Lock()
	a.overlayMenuItem = item
	hidden := a.overlayHidden
	a.mu.Unlock()
	a.syncOverlayMenuItem(hidden)
}

// syncOverlayMenuItem keeps the app menu's label pointed at the next action and
// the status item's switch on the current state. InvokeSync short-circuits when
// already on the main thread, so a menu click can call it.
func (a *App) syncOverlayMenuItem(hidden bool) {
	a.mu.RLock()
	item := a.overlayMenuItem
	shortcut := a.overlayShortcutLabel
	a.mu.RUnlock()
	if item == nil && !menuBarSupported {
		return
	}
	label := overlayMenuLabelWithShortcut(hidden, shortcut)
	application.InvokeSync(func() {
		if item != nil {
			item.SetLabel(label)
		}
		menuBarRenderOverlay(!hidden, overlayMenuBarStatus(hidden, shortcut))
	})
}

func (a *App) setOverlayShortcutLabel(shortcut string) {
	a.mu.Lock()
	a.overlayShortcutLabel = shortcut
	hidden := a.overlayHidden
	a.mu.Unlock()
	a.syncOverlayMenuItem(hidden)
}

// pressOverlayShortcut handles the system-wide shortcut. The monitor can take
// up to a second to release it after an app switch, so check Arena again here.
func (a *App) pressOverlayShortcut() {
	if overlayTargetFrontmost(mtgaBundleID) {
		a.toggleOverlay()
	}
}

func (a *App) toggleOverlay() {
	a.mu.Lock()
	a.overlayHidden = !a.overlayHidden
	hidden := a.overlayHidden
	a.mu.Unlock()
	a.overlayHiddenChanged(hidden)
}

// setOverlayHidden is for controls that show the current state: a repeated or
// late click cannot flip the overlay back.
func (a *App) setOverlayHidden(hidden bool) {
	a.mu.Lock()
	a.overlayHidden = hidden
	a.mu.Unlock()
	a.overlayHiddenChanged(hidden)
}

func (a *App) overlayHiddenChanged(hidden bool) {
	state := "shown"
	if hidden {
		state = "hidden"
	}
	log.Printf("overlay %s by user", state)
	application.InvokeSync(func() {
		// Read again: a later toggle may have got here first.
		a.mu.RLock()
		hidden := a.overlayHidden
		a.mu.RUnlock()
		setNativeOverlayHidden(hidden)
	})
	a.syncOverlayMenuItem(hidden)
	a.wakeOverlayMonitor()
}

func (a *App) wakeOverlayMonitor() {
	select {
	case a.overlayWake <- struct{}{}:
	default:
	}
}

type overlayWindowStep int

const (
	// overlayWindowDetach: nothing to show, or the user hid an overlay that
	// cannot hide in place.
	overlayWindowDetach overlayWindowStep = iota
	// overlayWindowKeep: leave the attached window as it is.
	overlayWindowKeep
	// overlayWindowCheck: confirm Arena runs, then sync or attach the window.
	overlayWindowCheck
)

// overlayWindowStepFor decides how a state refresh treats the native window.
// Checking Arena and syncing the window costs two main-thread round trips,
// one of them a WindowServer window-list query. Log activity changes the data,
// not the game window: NSWorkspace observers already follow app switches and
// Spaces, and the periodic tick catches window moves and Arena quitting. So
// only the tick re-checks an attached window, while detaching and the first
// attach still happen on any wake.
func overlayWindowStepFor(isLive, hidden, attached, windowTick bool) overlayWindowStep {
	switch {
	case !isLive || hidden:
		return overlayWindowDetach
	case attached && !windowTick:
		return overlayWindowKeep
	default:
		return overlayWindowCheck
	}
}

func (a *App) startOverlayMonitor(ctx context.Context, store *db.Store, overlaySettings func() appstate.OverlaySettings) {
	if a.overlayWindow == nil || a.wailsApp == nil {
		return
	}
	overlayButtonClicked = a.setOverlayHidden

	go func() {
		stateTicker := time.NewTicker(time.Second)
		pointerTicker := time.NewTicker(overlayPointerPollInterval)
		defer stateTicker.Stop()
		defer pointerTicker.Stop()

		attached := false
		visible := false
		wasHidden := false
		hadReadError := false
		var previousDraft *model.LiveDraft
		matchLive, arenaFrontmost := false, false

		var pointerFeed overlayPointerFeed

		setVisible := func(next bool) {
			if next == visible {
				return
			}
			visible = next
			// The page has no pointer after a reload, and an old one after a
			// while off screen.
			pointerFeed.reset()
			if next {
				a.overlayWindow.ExecJS(overlayShownScript)
			}
		}
		detach := func() {
			if !attached {
				return
			}
			detachOverlayWindow(a.overlayWindow)
			attached = false
			setVisible(false)
			log.Printf("overlay window detached")
		}
		// syncShortcut runs after every state refresh, whether or not the overlay
		// is attached or hidden: the shortcut has to bring it back. Only the tick
		// asks for the frontmost app.
		syncShortcut := func(windowTick bool) {
			if ctx.Err() != nil {
				return // Wails releases every shortcut on quit.
			}
			hasContent := overlayHasContent(overlaySettings(), matchLive, previousDraft != nil)
			if !hasContent {
				arenaFrontmost = false
			} else if windowTick {
				arenaFrontmost = overlayTargetFrontmost(mtgaBundleID)
			}
			a.overlayShortcut.sync(hasContent, arenaFrontmost)
		}
		// syncButton runs after syncShortcut, which settles the shortcut named in
		// the tooltip. The attached overlay window keeps the button in place.
		var button overlayButtonState
		syncButton := func() {
			if ctx.Err() != nil {
				return
			}
			a.mu.RLock()
			shortcut := a.overlayShortcutLabel
			a.mu.RUnlock()
			next := overlayButtonStateFor(overlaySettings(), matchLive, previousDraft != nil, shortcut)
			if next == button {
				return
			}
			button = next
			renderOverlayButton(mtgaBundleID, next)
		}
		// windowTick marks the periodic check, as opposed to a wake from log
		// activity (up to 10/s in a game) or show/hide; see overlayWindowStepFor.
		updateState := func(windowTick bool) {
			defer func() {
				syncShortcut(windowTick)
				syncButton()
			}()
			now := time.Now()
			_, isLive, err := store.GetLiveMatchID(ctx)
			// Check drafts even if an old match is still marked live. Send the
			// committed state directly so completed picks clear stale badges
			// without waiting for polling or card-name enrichment over HTTP.
			draft, draftErr := store.GetLiveDraft(ctx, now)
			if err == nil {
				err = draftErr
			}
			if err != nil {
				if !hadReadError {
					log.Printf("overlay live-state check failed: %v", err)
					hadReadError = true
				}
				return
			}
			hadReadError = false
			if !reflect.DeepEqual(previousDraft, draft) {
				a.overlayWindow.ExecJS(overlayDraftScript(draft))
				previousDraft = draft
				// A new pack renders under a still cursor; hit-test it now.
				pointerFeed.reset()
			}
			matchLive = isLive
			isLive = isLive || draft != nil
			a.mu.RLock()
			hidden := a.overlayHidden
			a.mu.RUnlock()

			// Showing or hiding changes the window, so it counts as a tick.
			checkWindow := windowTick || hidden != wasHidden
			wasHidden = hidden
			switch overlayWindowStepFor(isLive, hidden && !overlayHidesInPlace, attached, checkWindow) {
			case overlayWindowDetach:
				detach()
				return
			case overlayWindowKeep:
				return
			}
			// Detaching whenever Arena is gone keeps the accessory activation
			// policy (and the missing Dock icon) scoped to an actual game.
			if !overlayTargetRunning(mtgaBundleID) {
				detach()
				return
			}
			if attached {
				setVisible(syncOverlayWindow(a.overlayWindow))
				return
			}

			// Hidden webviews may suspend timers. Navigate explicitly: Reload
			// can cancel the first pending navigation before any URL commits.
			a.overlayWindow.SetIgnoreMouseEvents(true)
			a.overlayWindow.SetURL(overlayPageURL())
			configured, level, behavior := attachOverlayWindow(a.overlayWindow, mtgaBundleID)
			if !configured {
				log.Printf("overlay window did not accept the required overlay configuration (level=%d behavior=%#x)", level, behavior)
				setVisible(false)
				return
			}
			attached = true
			log.Printf("overlay window attached to %s (level=%d behavior=%#x)", mtgaBundleID, level, behavior)
			setVisible(syncOverlayWindow(a.overlayWindow))
		}
		updatePointer := func() {
			if !visible {
				return
			}
			x, y, supported := overlayPointerPosition(a.overlayWindow)
			script := overlayPointerScript(x, y, supported)
			if pointerFeed.shouldSend(script, time.Now()) {
				a.overlayWindow.ExecJS(script)
			}
		}

		updateState(true)
		for {
			select {
			case <-ctx.Done():
				return
			case <-a.overlayWake:
				updateState(false)
			case <-stateTicker.C:
				updateState(true)
			case <-pointerTicker.C:
				updatePointer()
			}
		}
	}()
}

func desktopDatabasePath(supportDir string) string {
	if explicit := strings.TrimSpace(os.Getenv(desktopDBEnvVar)); explicit != "" {
		return filepath.Clean(explicit)
	}
	return filepath.Join(supportDir, "ponder.db")
}

func (a *App) shutdown() {
	a.mu.Lock()
	if a.shuttingDown {
		a.mu.Unlock()
		return
	}
	a.shuttingDown = true
	trayCancel, cancel := a.trayCancel, a.cancel
	runtimeService, database := a.runtimeService, a.database
	a.database = nil
	a.mu.Unlock()

	if trayCancel != nil {
		trayCancel()
	}
	if cancel != nil {
		cancel()
	}
	if runtimeService != nil {
		runtimeService.ShutdownLive()
	}
	if database != nil {
		_ = database.Close()
	}
}
