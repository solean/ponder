package api

import (
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log"
	"math"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/solean/ponder/internal/ai"
	"github.com/solean/ponder/internal/appstate"
	"github.com/solean/ponder/internal/db"
	"github.com/solean/ponder/internal/features"
	"github.com/solean/ponder/internal/model"
	"github.com/solean/ponder/internal/version"
)

type Server struct {
	store                 *db.Store
	staticDir             string
	staticAssets          fs.FS
	appState              *appstate.Service
	desktop               Desktop
	arenaLocator          appstate.ArenaLocator
	arenaDeckView         func(account string) appstate.ArenaDeckView
	arenaLauncher         func() error // nil uses appstate.LaunchArena; tests stub it
	httpClient            *http.Client
	scryfallRequestMu     sync.Mutex
	scryfallNextRequest   time.Time
	scryfallCooldownUntil time.Time
	aiEnabled             bool // features.AI; tests turn it off
	aiProvider            *ai.Service
	aiGenBusy             sync.Mutex
	cardStatsMu           sync.Mutex
	cardStats             map[string]*cardStatsEntry
	cardStatsWrites       sync.WaitGroup // background snapshot writes
	cardPreviewMissMu     sync.Mutex
	cardPreviewMisses     map[string]time.Time
	cardColorsFailedAt    time.Time // guarded by cardPreviewMissMu
	cardPrintingsMu       sync.Mutex
	cardPrintings         map[int64]*cardPrintingsEntry
	arenaAccountsMu       sync.Mutex
	arenaAccounts         []model.ArenaAccount
	arenaAccountsAt       time.Time
}

func NewServer(store *db.Store, staticDir string, appState *appstate.Service) *Server {
	if store != nil {
		store.SetCardFaceSource(new(arenaCardFaces).load)
	}
	return &Server{
		store:     store,
		staticDir: staticDir,
		appState:  appState,
		httpClient: &http.Client{
			Timeout: 8 * time.Second,
		},
		aiEnabled:  features.AI,
		aiProvider: ai.NewService(),
	}
}

func (s *Server) doScryfallRequest(req *http.Request) (*http.Response, error) {
	s.scryfallRequestMu.Lock()
	defer s.scryfallRequestMu.Unlock()

	now := time.Now()
	if now.Before(s.scryfallCooldownUntil) {
		return nil, fmt.Errorf("%w until %s", errScryfallCooldown, s.scryfallCooldownUntil.Format(time.RFC3339))
	}

	if wait := time.Until(s.scryfallNextRequest); wait > 0 {
		timer := time.NewTimer(wait)
		defer timer.Stop()
		select {
		case <-req.Context().Done():
			return nil, fmt.Errorf("wait for Scryfall request: %w", req.Context().Err())
		case <-timer.C:
		}
	}

	s.scryfallNextRequest = time.Now().Add(scryfallMinRequestInterval)
	res, err := s.httpClient.Do(req)
	if res != nil && res.StatusCode == http.StatusTooManyRequests {
		receivedAt := time.Now()
		s.scryfallCooldownUntil = receivedAt.Add(scryfallRetryAfter(res.Header.Get("Retry-After"), receivedAt))
	}
	return res, err
}

func scryfallRetryAfter(value string, now time.Time) time.Duration {
	trimmed := strings.TrimSpace(value)
	if seconds, err := strconv.Atoi(trimmed); err == nil && seconds > 0 {
		return time.Duration(seconds) * time.Second
	}
	if retryAt, err := http.ParseTime(trimmed); err == nil && retryAt.After(now) {
		return retryAt.Sub(now)
	}
	return scryfallDefaultCooldown
}

func logScryfallError(format string, err error) {
	if err == nil || errors.Is(err, errScryfallCooldown) {
		return
	}
	logRequestError(format, err)
}

// logRequestError logs a failure met while answering a request, unless the
// page went away or dropped the request: the overlay reloads whenever it
// attaches to Arena, and nothing failed when that cancels its requests.
// Timeouts are context.DeadlineExceeded, so they are still logged.
func logRequestError(format string, err error) {
	if errors.Is(err, context.Canceled) {
		return
	}
	log.Printf(format, err)
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	// Catch-all so unmatched /api/ paths get a 404 instead of falling through
	// to the SPA index.html fallback on "/".
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.HandleFunc("/api/health", s.handleHealth)
	mux.HandleFunc("/api/features", s.handleFeatures)
	mux.HandleFunc("/api/overview", s.handleOverview)
	mux.HandleFunc("/api/activity", s.handleActivity)
	mux.HandleFunc("/api/rank-history", s.handleRankHistory)
	mux.HandleFunc("/api/economy", s.handleEconomy)
	mux.HandleFunc("/api/matches", s.handleMatches)
	mux.HandleFunc("/api/matches/index", s.handleMatchIndex)
	mux.HandleFunc("/api/matches/", s.handleMatchDetail)
	mux.HandleFunc("/api/match-tags", s.handleMatchTagUsage)
	mux.HandleFunc("/api/limited/matchups", s.handleLimitedMatchups)
	mux.HandleFunc("/api/limited/matchups/refs", s.handleLimitedMatchupRefs)
	mux.HandleFunc("/api/decks", s.handleDecks)
	mux.HandleFunc("/api/decks/", s.handleDeckDetail)
	mux.HandleFunc("/api/drafts", s.handleDrafts)
	mux.HandleFunc("/api/drafts/analytics", s.handleDraftAnalytics)
	mux.HandleFunc("/api/drafts/analytics/games", s.handleDraftAnalyticsGames)
	mux.HandleFunc("/api/drafts/", s.handleDraftPicks)
	mux.HandleFunc("/api/sets", s.handleSets)
	mux.HandleFunc("/api/card-stats", s.handleCardStats)
	mux.HandleFunc("/api/cards", s.handleCardIndex)
	mux.HandleFunc("/api/cards/", s.handleCardDetail)
	mux.HandleFunc("/api/cards/previews", s.handleCardPreviews)
	mux.HandleFunc("/api/ai/status", s.handleAIStatus)
	mux.HandleFunc("/api/live", s.handleLive)
	mux.HandleFunc("/api/live/draft", s.handleLiveDraft)
	mux.HandleFunc("/api/client-error", s.handleClientError)
	mux.HandleFunc("/api/arena-accounts", s.handleArenaAccounts)
	if s.appState != nil {
		mux.HandleFunc("/api/overlay/settings", s.handleOverlaySettings)
		mux.HandleFunc("/api/runtime/status", s.handleRuntimeStatus)
		mux.HandleFunc("/api/runtime/config", s.handleRuntimeConfig)
		mux.HandleFunc("/api/runtime/config-reset/dismiss", s.handleRuntimeConfigResetDismiss)
		mux.HandleFunc("/api/runtime/import", s.handleRuntimeImport)
		mux.HandleFunc("/api/runtime/live/start", s.handleRuntimeLiveStart)
		mux.HandleFunc("/api/runtime/live/stop", s.handleRuntimeLiveStop)
		mux.HandleFunc("/api/runtime/autostart", s.handleRuntimeAutostart)
		mux.HandleFunc("/api/runtime/update-check", s.handleRuntimeUpdateCheck)
		mux.HandleFunc("/api/runtime/pick-log", s.handleRuntimePickLog)
		mux.HandleFunc("/api/runtime/reveal", s.handleRuntimeReveal)
		mux.HandleFunc("/api/runtime/open-url", s.handleRuntimeOpenURL)
		mux.HandleFunc("/api/runtime/arena", s.handleRuntimeArena)
		mux.HandleFunc("/api/runtime/arena/launch", s.handleRuntimeArenaLaunch)
		mux.HandleFunc("/api/runtime/data/backup", s.handleRuntimeDataBackup)
		mux.HandleFunc("/api/runtime/data/restore", s.handleRuntimeDataRestore)
		mux.HandleFunc("/api/runtime/data/delete", s.handleRuntimeDataDelete)
		mux.HandleFunc("/api/runtime/data/export", s.handleRuntimeDataExport)
	}

	staticAssets := s.staticAssets
	if staticAssets == nil && s.staticDir != "" {
		// web/dist always exists, but holds only a placeholder until it's built.
		if _, err := os.Stat(filepath.Join(s.staticDir, "index.html")); err == nil {
			staticAssets = os.DirFS(s.staticDir)
		}
	}
	if staticAssets != nil {
		mux.Handle("/", SPAFileServer(staticAssets))
	} else if s.staticDir != "" {
		mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("ponder API is running. Frontend build not found."))
		})
	}

	return withGzip(s.withArenaAccount(mux))
}

// SetStaticAssets serves the frontend from the given filesystem (typically
// the binary's embedded web/dist) instead of staticDir.
func (s *Server) SetStaticAssets(assets fs.FS) {
	s.staticAssets = assets
}

// SPAFileServer serves the built frontend. The React app uses client-side
// routing (BrowserRouter), so paths that don't match a real file — deep links
// like /matches/675 — fall back to index.html.
func SPAFileServer(assets fs.FS) http.Handler {
	fileServer := http.FileServer(http.FS(assets))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name != "" && name != "." {
			if f, err := assets.Open(name); err == nil {
				_ = f.Close()
				fileServer.ServeHTTP(w, r)
				return
			}
		}
		r.URL.Path = "/"
		fileServer.ServeHTTP(w, r)
	})
}

// Handler exposes the full route handler so the desktop shell can mount the
// API on the Wails asset server (same-origin, no listening port).
func (s *Server) Handler() http.Handler {
	return requestPolicy{desktop: s.desktop != nil}.wrap(s.routes())
}

type gzipResponseWriter struct {
	http.ResponseWriter
	gz *gzip.Writer
}

func (g *gzipResponseWriter) Write(b []byte) (int, error) {
	return g.gz.Write(b)
}

// withGzip compresses API responses. Replay payloads in particular are large
// and highly repetitive, so this is a big win for the desktop webview.
// Static assets are left alone because http.FileServer sets Content-Length.
func withGzip(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasPrefix(r.URL.Path, "/api/") ||
			!strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") ||
			// SSE responses must reach the client incrementally; the gzip
			// writer buffers, so streaming endpoints opt out via Accept.
			strings.Contains(r.Header.Get("Accept"), "text/event-stream") {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Content-Encoding", "gzip")
		w.Header().Add("Vary", "Accept-Encoding")
		gz := gzip.NewWriter(w)
		defer gz.Close()
		next.ServeHTTP(&gzipResponseWriter{ResponseWriter: w, gz: gz}, r)
	})
}

func (s *Server) Run(ctx context.Context, addr string) error {
	httpServer := &http.Server{
		Addr:              addr,
		Handler:           listenerPolicy(addr).wrap(s.routes()),
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("HTTP server listening on %s", addr)
		err := httpServer.ListenAndServe()
		if err != nil && err != http.ErrServerClosed {
			errCh <- err
			return
		}
		errCh <- nil
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(shutdownCtx)
		return nil
	case err := <-errCh:
		return err
	}
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeError(w http.ResponseWriter, status int, message string) {
	if status >= http.StatusInternalServerError {
		log.Printf("http %d: %s", status, message)
	}
	writeJSON(w, status, map[string]any{
		"error": message,
	})
}

// writeInternalError reports an unexpected failure. Users see a short message
// built from action, such as "Couldn't load this deck." for "load this deck".
// The underlying error can carry SQL and file details, so it only goes to the
// log.
func writeInternalError(w http.ResponseWriter, action string, err error) {
	logRequestError("http 500: %v", fmt.Errorf("%s: %w", action, err))
	writeJSON(w, http.StatusInternalServerError, map[string]any{
		"error": internalErrorMessage(action),
	})
}

// writeBadGateway reports that an outside service could not answer. As with
// writeInternalError, users see message and err only goes to the log.
func writeBadGateway(w http.ResponseWriter, message string, err error) {
	logRequestError("http 502: %v", fmt.Errorf("%s: %w", message, err))
	writeJSON(w, http.StatusBadGateway, map[string]any{"error": message})
}

func internalErrorMessage(action string) string {
	return "Couldn't " + action + "."
}

func decodeJSONBody(r *http.Request, dst any) error {
	if err := requireJSONContentType(r); err != nil {
		return err
	}
	if r.Body == nil {
		return nil
	}
	defer r.Body.Close()

	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("read request body: %w", err)
	}
	if strings.TrimSpace(string(body)) == "" {
		return nil
	}
	if err := json.Unmarshal(body, dst); err != nil {
		return fmt.Errorf("decode request body: %w", err)
	}
	return nil
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// featuresResponse tells the web app which build-time features this binary
// includes, so it can hide what isn't there.
type featuresResponse struct {
	AI bool `json:"ai"`
}

func (s *Server) handleFeatures(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, featuresResponse{AI: s.aiEnabled})
}

// requireAI answers 404, like any unknown route, when AI is not built in.
func (s *Server) requireAI(w http.ResponseWriter) bool {
	if !s.aiEnabled {
		writeError(w, http.StatusNotFound, "not found")
		return false
	}
	return true
}

func (s *Server) handleRuntimeStatus(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, s.appState.Status())
}

func (s *Server) handleRuntimeConfig(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	var input appstate.Config
	if err := decodeJSONBody(r, &input); err != nil {
		writeJSONBodyError(w, err)
		return
	}

	status, err := s.appState.UpdateConfig(input)
	if errors.Is(err, appstate.ErrInvalidAppIcon) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if errors.Is(err, appstate.ErrLiveRestartFailed) {
		// The settings were saved, so report success. The status shows live
		// tracking stopped, with the reason in lastError.
		if !isLogSetupError(err) {
			log.Printf("save settings: %v", err)
		}
		writeJSON(w, http.StatusOK, status)
		return
	}
	if err != nil {
		writeInternalError(w, "save settings", err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleRuntimeImport(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	payload := struct {
		Resume *bool `json:"resume"`
	}{}
	if err := decodeJSONBody(r, &payload); err != nil {
		writeJSONBodyError(w, err)
		return
	}
	resume := true
	if payload.Resume != nil {
		resume = *payload.Resume
	}

	result, err := s.appState.ParseNow(r.Context(), resume)
	if isLogSetupError(err) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeInternalError(w, "import the logs", err)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

// isLogSetupError reports whether an import or live-tracking error is one users
// can fix, by stopping live tracking or changing the log path.
func isLogSetupError(err error) bool {
	for _, target := range []error{
		appstate.ErrLiveTrackingRunning,
		appstate.ErrNoDefaultLogs,
		appstate.ErrNoLogPath,
		appstate.ErrLogNotFound,
		appstate.ErrLogPathIsDirectory,
	} {
		if errors.Is(err, target) {
			return true
		}
	}
	return false
}

func (s *Server) handleRuntimeLiveStart(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	status, err := s.appState.StartLive()
	if isLogSetupError(err) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeInternalError(w, "start live tracking", err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleRuntimeLiveStop(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	status, err := s.appState.StopLive()
	if err != nil {
		writeInternalError(w, "stop live tracking", err)
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleRuntimeConfigResetDismiss(w http.ResponseWriter, r *http.Request) {
	if s.appState == nil {
		writeError(w, http.StatusNotFound, "runtime controls unavailable")
		return
	}
	if r.Method != http.MethodPost {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, s.appState.DismissConfigReset())
}

func (s *Server) handleRuntimeAutostart(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		writeJSON(w, http.StatusOK, appstate.GetAutostartStatus())
	case http.MethodPost:
		payload := struct {
			Enabled bool `json:"enabled"`
		}{}
		if err := decodeJSONBody(r, &payload); err != nil {
			writeJSONBodyError(w, err)
			return
		}
		status, err := appstate.SetAutostart(payload.Enabled)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, status)
	default:
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
	}
}

const updateCheckRepo = "solean/ponder"

// runUpdateCheck queries GitHub for the latest release. Failures are reported
// in the result's Note rather than as errors so callers can always store and
// display the outcome.
func (s *Server) runUpdateCheck(ctx context.Context) appstate.UpdateCheck {
	out := appstate.UpdateCheck{
		CurrentVersion: version.Version,
		CheckedAt:      time.Now().UTC().Format(time.RFC3339),
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		"https://api.github.com/repos/"+updateCheckRepo+"/releases/latest", nil)
	if err != nil {
		out.Note = fmt.Sprintf("update check failed: %v", err)
		return out
	}
	req.Header.Set("Accept", "application/vnd.github+json")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		out.Note = fmt.Sprintf("update check failed: %v", err)
		return out
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusNotFound {
		out.Note = "no releases published yet"
		return out
	}
	if resp.StatusCode != http.StatusOK {
		out.Note = fmt.Sprintf("update check failed: GitHub returned %d", resp.StatusCode)
		return out
	}

	release := struct {
		TagName string `json:"tag_name"`
		HTMLURL string `json:"html_url"`
	}{}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&release); err != nil {
		out.Note = fmt.Sprintf("update check failed: %v", err)
		return out
	}

	out.LatestVersion = strings.TrimPrefix(strings.TrimSpace(release.TagName), "v")
	out.ReleaseURL = release.HTMLURL
	out.UpdateAvailable = isNewerVersion(out.LatestVersion, strings.TrimPrefix(out.CurrentVersion, "v"))
	return out
}

func (s *Server) handleRuntimeUpdateCheck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	result := s.runUpdateCheck(r.Context())
	if s.appState != nil {
		s.appState.SetUpdateCheck(result)
	}
	writeJSON(w, http.StatusOK, result)
}

// StartUpdateChecker checks for updates at launch and then daily, whenever the
// saved config enables it. The config is re-read every cycle so toggling the
// setting takes effect without a restart.
func (s *Server) StartUpdateChecker(ctx context.Context) {
	if s.appState == nil {
		return
	}
	go func() {
		ticker := time.NewTicker(24 * time.Hour)
		defer ticker.Stop()
		for {
			if s.appState.Status().Config.AutoCheckUpdates {
				result := s.runUpdateCheck(ctx)
				s.appState.SetUpdateCheck(result)
				if result.UpdateAvailable {
					log.Printf("update available: %s (current %s)", result.LatestVersion, result.CurrentVersion)
				}
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
}

// isNewerVersion compares dotted numeric versions; non-numeric segments fall
// back to string comparison.
func isNewerVersion(latest, current string) bool {
	if latest == "" || current == "" || latest == current {
		return false
	}
	latestParts := strings.Split(latest, ".")
	currentParts := strings.Split(currentBaseVersion(current), ".")
	for i := 0; i < len(latestParts) || i < len(currentParts); i++ {
		var l, c string
		if i < len(latestParts) {
			l = latestParts[i]
		}
		if i < len(currentParts) {
			c = currentParts[i]
		}
		ln, lerr := strconv.ParseInt(l, 10, 64)
		cn, cerr := strconv.ParseInt(c, 10, 64)
		if lerr != nil || cerr != nil {
			if l != c {
				return l > c
			}
			continue
		}
		if ln != cn {
			return ln > cn
		}
	}
	return false
}

// currentBaseVersion strips pre-release/build suffixes ("0.1.0-dev" -> "0.1.0").
func currentBaseVersion(v string) string {
	if i := strings.IndexAny(v, "-+"); i >= 0 {
		return v[:i]
	}
	return v
}

func (s *Server) handleOverview(w http.ResponseWriter, r *http.Request) {
	limit := int64(20)
	if raw := strings.TrimSpace(r.URL.Query().Get("recent")); raw != "" {
		if v, err := strconv.ParseInt(raw, 10, 64); err == nil {
			limit = v
		}
	}
	out, err := s.store.Overview(r.Context(), limit)
	if err != nil {
		writeInternalError(w, "load the overview", err)
		return
	}
	s.enrichMatchDeckColors(r.Context(), out.Recent)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleRankHistory(w http.ResponseWriter, r *http.Request) {
	rows, err := s.store.ListRankHistory(r.Context())
	if err != nil {
		writeInternalError(w, "load rank history", err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) handleEconomy(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	history, err := s.store.ListEconomyHistory(r.Context())
	if err != nil {
		writeInternalError(w, "load economy history", err)
		return
	}
	transactions, err := s.store.ListEconomyLedger(r.Context())
	if err != nil {
		writeInternalError(w, "load economy history", err)
		return
	}
	eventRuns, err := s.store.ListEventRunEconomies(r.Context())
	if err != nil {
		writeInternalError(w, "load economy history", err)
		return
	}
	for index := range eventRuns {
		eventRuns[index].SetCode = model.LimitedSetCode(eventRuns[index].EventName)
	}
	out := model.EconomyHistory{History: history, Transactions: transactions, EventRuns: eventRuns}
	if len(history) > 0 {
		out.Latest = &history[len(history)-1]
	}
	writeJSON(w, http.StatusOK, out)
}

const (
	matchListDefaultLimit = 200
	// matchListMaxLimit caps one page at roughly a 10 MB JSON payload. Older
	// matches follow in further pages; see the before parameter.
	matchListMaxLimit = 20000
)

// parseMatchListLimit keeps a caller-supplied page size inside a range the
// store can preallocate for and the browser can still render.
func parseMatchListLimit(raw string) int64 {
	v, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || v < 1 {
		return matchListDefaultLimit
	}
	return min(v, matchListMaxLimit)
}

func (s *Server) handleMatches(w http.ResponseWriter, r *http.Request) {
	limit := parseMatchListLimit(r.URL.Query().Get("limit"))
	event := strings.TrimSpace(r.URL.Query().Get("event"))
	result := strings.TrimSpace(r.URL.Query().Get("result"))
	// The last match of the previous page.
	var before int64
	if raw := r.URL.Query().Get("before"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id < 1 {
			writeError(w, http.StatusBadRequest, "invalid before match id")
			return
		}
		before = id
	}

	rows, err := s.store.ListMatchesBefore(r.Context(), before, limit, event, result)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "match not found")
		return
	}
	if err != nil {
		writeInternalError(w, "load matches", err)
		return
	}
	total, err := s.store.CountMatches(r.Context(), event, result)
	if err != nil {
		writeInternalError(w, "load matches", err)
		return
	}
	s.enrichMatchDeckColors(r.Context(), rows)
	writeJSON(w, http.StatusOK, model.MatchListResponse{Matches: rows, Total: total})
}

func (s *Server) handleMatchIndex(w http.ResponseWriter, r *http.Request) {
	entries, err := s.store.ListMatchIndex(r.Context())
	if err != nil {
		writeInternalError(w, "load match index", err)
		return
	}
	writeJSON(w, http.StatusOK, entries)
}

func inAccountScope(w http.ResponseWriter, kind string, err error) bool {
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, kind+" not found")
		return false
	}
	if err != nil {
		writeInternalError(w, "check "+kind+" account", err)
		return false
	}
	return true
}

func (s *Server) handleMatchDetail(w http.ResponseWriter, r *http.Request) {
	prefix := "/api/matches/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	rawPath := strings.TrimSpace(strings.Trim(strings.TrimPrefix(r.URL.Path, prefix), "/"))
	if rawPath == "" {
		writeError(w, http.StatusBadRequest, "missing match id")
		return
	}
	parts := strings.Split(rawPath, "/")
	if len(parts) > 2 {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusBadRequest, "invalid match id")
		return
	}
	if !inAccountScope(w, "match", s.store.CheckMatchScope(r.Context(), id)) {
		return
	}
	if len(parts) == 2 {
		switch parts[1] {
		case "opponent-archetype":
			s.handleMatchOpponentArchetype(w, r, id)
			return
		case "bookmark":
			s.handleMatchBookmark(w, r, id)
			return
		case "tags":
			s.handleMatchTags(w, r, id)
			return
		case "timeline":
			rows, err := s.store.ListMatchCardPlays(r.Context(), id)
			if err != nil {
				writeInternalError(w, "load the match timeline", err)
				return
			}
			s.enrichMatchCardPlayNames(r.Context(), rows)
			writeJSON(w, http.StatusOK, rows)
			return
		case "review":
			if !s.requireAI(w) {
				return
			}
			s.handleGameReview(w, r, id)
			return
		case "replay-status":
			status, err := s.store.GetMatchReplayStatus(r.Context(), id)
			if errors.Is(err, sql.ErrNoRows) {
				writeError(w, http.StatusNotFound, "match not found")
				return
			}
			if err != nil {
				writeInternalError(w, "load the replay status", err)
				return
			}
			writeJSON(w, http.StatusOK, status)
			return
		case "replay":
			frames, err := s.store.ListMatchReplayFrames(r.Context(), id)
			if err != nil {
				writeInternalError(w, "load the replay", err)
				return
			}
			s.enrichMatchReplayNames(r.Context(), frames)
			writeJSON(w, http.StatusOK, model.NewCompactReplay(frames))
			return
		default:
			writeError(w, http.StatusNotFound, "not found")
			return
		}
	}

	// Turn-stat land classification depends on cached type lines; resolving
	// them first (with a freshness check on card_types in EnsureMatchAnalytics)
	// lets the first derivation already judge lands in hand.
	if cardIDs, err := s.store.ListMatchAnalyticsCardIDs(r.Context(), id); err == nil {
		s.ensureCardTypeLines(r.Context(), cardIDs)
	}
	// The rest of the deck only feeds the expected land count, so it can't hold
	// up the page: saving new type lines waits while startup maintenance writes.
	if cardIDs, err := s.store.ListMatchDeckCardIDs(r.Context(), id); err == nil {
		ctx, cancel := context.WithTimeout(r.Context(), deckTypeLookupLimit)
		s.ensureCardTypeLines(ctx, cardIDs)
		cancel()
	}
	if err := s.store.EnsureMatchAnalytics(r.Context(), id); err != nil {
		writeInternalError(w, "load this match", err)
		return
	}
	out, err := s.store.GetMatchDetail(r.Context(), id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "match not found")
		return
	}
	if err != nil {
		writeInternalError(w, "load this match", err)
		return
	}

	s.enrichOpponentObservedCardNames(r.Context(), out.OpponentObservedCards)
	s.enrichMatchCardPlayNames(r.Context(), out.CardPlays)
	s.enrichGameCardNames(r.Context(), out.Games)
	matchRows := []model.MatchRow{out.Match}
	s.enrichMatchDeckColors(r.Context(), matchRows)
	out.Match = matchRows[0]
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleDecks(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/decks" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	scope := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("scope")))
	switch scope {
	case "", "constructed", "draft", "all":
	default:
		writeError(w, http.StatusBadRequest, "invalid scope (use constructed, draft, or all)")
		return
	}

	rows, err := s.store.ListDecksByScope(r.Context(), scope)
	if err != nil {
		writeInternalError(w, "load decks", err)
		return
	}
	s.enrichDeckSummaryColors(r.Context(), rows)
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) handleDeckDetail(w http.ResponseWriter, r *http.Request) {
	prefix := "/api/decks/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	parts := strings.Split(strings.Trim(strings.TrimPrefix(r.URL.Path, prefix), "/"), "/")
	if len(parts) == 0 || parts[0] == "" {
		writeError(w, http.StatusBadRequest, "missing deck id")
		return
	}
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid deck id")
		return
	}
	if !inAccountScope(w, "deck", s.store.CheckDeckScope(r.Context(), id)) {
		return
	}
	if len(parts) == 2 && parts[1] == "primer" {
		if !s.requireAI(w) {
			return
		}
		s.handleDeckPrimer(w, r, id)
		return
	}
	if len(parts) >= 2 && parts[1] == "notes" {
		s.handleDeckNotes(w, r, id, parts[2:])
		return
	}
	if len(parts) == 2 && parts[1] == "analytics" {
		s.handleDeckAnalytics(w, r, id)
		return
	}
	if len(parts) == 2 && parts[1] == "matchups" {
		s.handleDeckMatchups(w, r, id)
		return
	}
	if len(parts) == 3 && parts[1] == "matchups" && parts[2] == "refs" {
		s.handleDeckMatchupRefs(w, r, id)
		return
	}
	if len(parts) == 3 && parts[1] == "analytics" && parts[2] == "games" {
		s.handleDeckAnalyticsGames(w, r, id)
		return
	}
	if len(parts) != 1 {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	// The page lists every match and tallies the deck's record from them.
	out, err := s.store.GetDeckDetail(r.Context(), id, math.MaxInt64)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "deck not found")
		return
	}
	if err != nil {
		writeInternalError(w, "load this deck", err)
		return
	}
	s.enrichDeckCardNames(r.Context(), out.Cards)
	for index := range out.Versions {
		s.enrichDeckCardNames(r.Context(), out.Versions[index].Cards)
	}
	s.enrichMatchDeckColors(r.Context(), out.Matches)
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleDrafts(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/api/drafts" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	rows, err := s.store.ListDraftSessions(r.Context())
	if err != nil {
		writeInternalError(w, "load drafts", err)
		return
	}
	writeJSON(w, http.StatusOK, rows)
}

func (s *Server) handleDraftPicks(w http.ResponseWriter, r *http.Request) {
	prefix := "/api/drafts/"
	if !strings.HasPrefix(r.URL.Path, prefix) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, prefix), "/")
	if len(parts) != 2 || parts[1] != "picks" {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	id, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid draft id")
		return
	}
	rows, err := s.store.ListDraftPicks(r.Context(), id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "draft not found")
		return
	}
	if err != nil {
		writeInternalError(w, "load draft picks", err)
		return
	}
	s.enrichDraftPickCardNames(r.Context(), rows)
	writeJSON(w, http.StatusOK, rows)
}

func DefaultStaticDir(repoRoot string) string {
	if repoRoot == "" {
		return ""
	}
	return filepath.Join(repoRoot, "web", "dist")
}

func ParseAddr(raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", fmt.Errorf("address is empty")
	}
	return raw, nil
}

const (
	scryfallSearchURL      = "https://api.scryfall.com/cards/search"
	scryfallSearchBatchMax = 40
	// Scryfall allows 2 searches or collection lookups a second per IP. Half
	// that leaves room for a second Ponder process (a dev build beside the
	// app) sharing the address.
	scryfallMinRequestInterval = time.Second
	scryfallDefaultCooldown    = 60 * time.Second
	cardNameMissRetryInterval  = 24 * time.Hour
	mtgaRawCardDBEnvVar        = "MTGA_RAW_CARD_DB"
)

var errScryfallCooldown = errors.New("Scryfall request cooldown active")

func parseDraftCardIDs(raw string) []int64 {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "[]" {
		return nil
	}

	var ids []int64
	if err := json.Unmarshal([]byte(raw), &ids); err == nil {
		out := make([]int64, 0, len(ids))
		for _, id := range ids {
			if id > 0 {
				out = append(out, id)
			}
		}
		return out
	}

	var stringIDs []string
	if err := json.Unmarshal([]byte(raw), &stringIDs); err == nil {
		out := make([]int64, 0, len(stringIDs))
		for _, rawID := range stringIDs {
			id, err := strconv.ParseInt(strings.TrimSpace(rawID), 10, 64)
			if err == nil && id > 0 {
				out = append(out, id)
			}
		}
		return out
	}

	return nil
}

func uniqueCardIDs(cardIDs []int64) []int64 {
	if len(cardIDs) == 0 {
		return nil
	}

	out := make([]int64, 0, len(cardIDs))
	seen := make(map[int64]struct{}, len(cardIDs))
	for _, cardID := range cardIDs {
		if cardID <= 0 {
			continue
		}
		if _, ok := seen[cardID]; ok {
			continue
		}
		seen[cardID] = struct{}{}
		out = append(out, cardID)
	}
	return out
}

func (s *Server) resolveCardNames(ctx context.Context, cardIDs []int64) map[int64]string {
	cardIDs = uniqueCardIDs(cardIDs)
	if len(cardIDs) == 0 {
		return map[int64]string{}
	}

	resolvedNames, err := s.store.LookupCardNames(ctx, cardIDs)
	if err != nil {
		logRequestError("card name lookup failed: %v", err)
		resolvedNames = map[int64]string{}
	}

	for cardID, name := range s.fetchUncachedCardNames(ctx, unresolvedCardIDs(cardIDs, resolvedNames)) {
		resolvedNames[cardID] = name
	}

	return resolvedNames
}

func (s *Server) enrichDraftPickCardNames(ctx context.Context, picks []model.DraftPickRow) {
	if len(picks) == 0 {
		return
	}

	allCardIDs := make([]int64, 0, len(picks)*10)
	for i := range picks {
		pickedIDs := parseDraftCardIDs(picks[i].PickedCardIDs)
		packIDs := parseDraftCardIDs(picks[i].PackCardIDs)

		picks[i].PickedCards = make([]model.DraftPickCard, 0, len(pickedIDs))
		for _, cardID := range pickedIDs {
			picks[i].PickedCards = append(picks[i].PickedCards, model.DraftPickCard{CardID: cardID})
			allCardIDs = append(allCardIDs, cardID)
		}

		picks[i].PackCards = make([]model.DraftPickCard, 0, len(packIDs))
		for _, cardID := range packIDs {
			picks[i].PackCards = append(picks[i].PackCards, model.DraftPickCard{CardID: cardID})
			allCardIDs = append(allCardIDs, cardID)
		}
	}

	resolvedNames := s.resolveCardNames(ctx, allCardIDs)
	if len(resolvedNames) == 0 {
		return
	}

	for i := range picks {
		for j := range picks[i].PickedCards {
			cardID := picks[i].PickedCards[j].CardID
			if name, ok := resolvedNames[cardID]; ok {
				picks[i].PickedCards[j].CardName = name
			}
		}

		for j := range picks[i].PackCards {
			cardID := picks[i].PackCards[j].CardID
			if name, ok := resolvedNames[cardID]; ok {
				picks[i].PackCards[j].CardName = name
			}
		}
	}
}

func (s *Server) enrichDeckCardNames(ctx context.Context, cards []model.DeckCardRow) {
	if len(cards) == 0 {
		return
	}

	unique := make(map[int64]struct{}, len(cards))
	missingCardIDs := make([]int64, 0, len(cards))
	for _, card := range cards {
		if strings.TrimSpace(card.CardName) != "" {
			continue
		}
		if _, seen := unique[card.CardID]; seen {
			continue
		}
		unique[card.CardID] = struct{}{}
		missingCardIDs = append(missingCardIDs, card.CardID)
	}
	if len(missingCardIDs) == 0 {
		return
	}

	resolvedNames := s.resolveCardNames(ctx, missingCardIDs)

	for i := range cards {
		if strings.TrimSpace(cards[i].CardName) != "" {
			continue
		}
		if name, ok := resolvedNames[cards[i].CardID]; ok {
			cards[i].CardName = name
		}
	}
}

func (s *Server) enrichGameCardNames(ctx context.Context, games []model.GameRow) {
	cardIDs := make([]int64, 0)
	for _, game := range games {
		for _, hand := range game.OpeningHands {
			for _, card := range hand.Cards {
				if strings.TrimSpace(card.CardName) == "" {
					cardIDs = append(cardIDs, card.CardID)
				}
			}
		}
		if game.SideboardChanges != nil {
			for _, card := range game.SideboardChanges.CardsIn {
				if strings.TrimSpace(card.CardName) == "" {
					cardIDs = append(cardIDs, card.CardID)
				}
			}
			for _, card := range game.SideboardChanges.CardsOut {
				if strings.TrimSpace(card.CardName) == "" {
					cardIDs = append(cardIDs, card.CardID)
				}
			}
		}
	}
	resolved := s.resolveCardNames(ctx, cardIDs)
	for gameIndex := range games {
		for handIndex := range games[gameIndex].OpeningHands {
			cards := games[gameIndex].OpeningHands[handIndex].Cards
			for cardIndex := range cards {
				if strings.TrimSpace(cards[cardIndex].CardName) == "" {
					cards[cardIndex].CardName = resolved[cards[cardIndex].CardID]
				}
			}
		}
		changes := games[gameIndex].SideboardChanges
		if changes == nil {
			continue
		}
		for cardIndex := range changes.CardsIn {
			if strings.TrimSpace(changes.CardsIn[cardIndex].CardName) == "" {
				changes.CardsIn[cardIndex].CardName = resolved[changes.CardsIn[cardIndex].CardID]
			}
		}
		for cardIndex := range changes.CardsOut {
			if strings.TrimSpace(changes.CardsOut[cardIndex].CardName) == "" {
				changes.CardsOut[cardIndex].CardName = resolved[changes.CardsOut[cardIndex].CardID]
			}
		}
	}
}

func (s *Server) enrichOpponentObservedCardNames(ctx context.Context, cards []model.OpponentObservedCardRow) {
	if len(cards) == 0 {
		return
	}

	unique := make(map[int64]struct{}, len(cards))
	missingCardIDs := make([]int64, 0, len(cards))
	for _, card := range cards {
		if strings.TrimSpace(card.CardName) != "" {
			continue
		}
		if _, seen := unique[card.CardID]; seen {
			continue
		}
		unique[card.CardID] = struct{}{}
		missingCardIDs = append(missingCardIDs, card.CardID)
	}
	if len(missingCardIDs) == 0 {
		return
	}

	resolvedNames := s.resolveCardNames(ctx, missingCardIDs)

	for i := range cards {
		if strings.TrimSpace(cards[i].CardName) != "" {
			continue
		}
		if name, ok := resolvedNames[cards[i].CardID]; ok {
			cards[i].CardName = name
		}
	}
}

func (s *Server) enrichMatchCardPlayNames(ctx context.Context, plays []model.MatchCardPlayRow) {
	if len(plays) == 0 {
		return
	}

	unique := make(map[int64]struct{}, len(plays))
	missingCardIDs := make([]int64, 0, len(plays))
	for _, play := range plays {
		if strings.TrimSpace(play.CardName) != "" {
			continue
		}
		if _, seen := unique[play.CardID]; seen {
			continue
		}
		unique[play.CardID] = struct{}{}
		missingCardIDs = append(missingCardIDs, play.CardID)
	}
	if len(missingCardIDs) == 0 {
		return
	}

	resolvedNames := s.resolveCardNames(ctx, missingCardIDs)

	for i := range plays {
		if strings.TrimSpace(plays[i].CardName) != "" {
			continue
		}
		if name, ok := resolvedNames[plays[i].CardID]; ok {
			plays[i].CardName = name
		}
	}
}

func (s *Server) enrichMatchReplayNames(ctx context.Context, frames []model.MatchReplayFrameRow) {
	if len(frames) == 0 {
		return
	}

	unique := make(map[int64]struct{})
	missingCardIDs := make([]int64, 0)
	for i := range frames {
		for _, obj := range frames[i].Objects {
			if strings.TrimSpace(obj.CardName) != "" {
				continue
			}
			if _, seen := unique[obj.CardID]; seen {
				continue
			}
			unique[obj.CardID] = struct{}{}
			missingCardIDs = append(missingCardIDs, obj.CardID)
		}
		for _, change := range frames[i].Changes {
			if strings.TrimSpace(change.CardName) != "" {
				continue
			}
			if _, seen := unique[change.CardID]; seen {
				continue
			}
			unique[change.CardID] = struct{}{}
			missingCardIDs = append(missingCardIDs, change.CardID)
		}
	}
	if len(missingCardIDs) == 0 {
		return
	}

	resolvedNames := s.resolveCardNames(ctx, missingCardIDs)

	for i := range frames {
		for j := range frames[i].Objects {
			if strings.TrimSpace(frames[i].Objects[j].CardName) != "" {
				continue
			}
			if name, ok := resolvedNames[frames[i].Objects[j].CardID]; ok {
				frames[i].Objects[j].CardName = name
			}
		}
		for j := range frames[i].Changes {
			if strings.TrimSpace(frames[i].Changes[j].CardName) != "" {
				continue
			}
			if name, ok := resolvedNames[frames[i].Changes[j].CardID]; ok {
				frames[i].Changes[j].CardName = name
			}
		}
	}
}

func unresolvedCardIDs[V any](cardIDs []int64, resolved map[int64]V) []int64 {
	unresolved := make([]int64, 0, len(cardIDs))
	for _, cardID := range cardIDs {
		if _, ok := resolved[cardID]; !ok {
			unresolved = append(unresolved, cardID)
		}
	}
	return unresolved
}

// fetchUncachedCardNames asks the MTGA raw card database, then Scryfall, for
// card IDs the local catalog cannot name, and caches what they return. IDs that
// neither source knows are remembered, and are not asked about again until
// cardNameMissRetryInterval has passed.
func (s *Server) fetchUncachedCardNames(ctx context.Context, cardIDs []int64) map[int64]string {
	found := make(map[int64]string, len(cardIDs))
	if len(cardIDs) == 0 {
		return found
	}

	now := time.Now()
	recentMisses, err := s.store.RecentCardNameMisses(ctx, cardIDs, now.Add(-cardNameMissRetryInterval))
	if err != nil {
		logRequestError("card name miss lookup failed: %v", err)
	}
	pending := make([]int64, 0, len(cardIDs))
	for _, cardID := range cardIDs {
		if _, missed := recentMisses[cardID]; !missed {
			pending = append(pending, cardID)
		}
	}
	if len(pending) == 0 {
		return found
	}

	// A miss is only recorded when every source answered; a failed lookup
	// says nothing about whether the card exists.
	sourcesAnswered := true

	localNames, localErr := s.fetchCardNamesFromMTGARaw(ctx, pending)
	if localErr != nil {
		logRequestError("local MTGA card lookup failed: %v", localErr)
		sourcesAnswered = false
	}
	for cardID, name := range localNames {
		if trimmed := strings.TrimSpace(name); trimmed != "" {
			found[cardID] = trimmed
		}
	}

	var unchecked map[int64]struct{}
	if remaining := unresolvedCardIDs(pending, found); len(remaining) > 0 {
		fetchedNames, failedIDs, fetchErr := s.fetchCardNamesFromScryfall(ctx, remaining)
		if fetchErr != nil {
			logScryfallError("scryfall card name lookup failed: %v", fetchErr)
		}
		for cardID, name := range fetchedNames {
			if trimmed := strings.TrimSpace(name); trimmed != "" {
				found[cardID] = trimmed
			}
		}
		unchecked = make(map[int64]struct{}, len(failedIDs))
		for _, cardID := range failedIDs {
			unchecked[cardID] = struct{}{}
		}
	}

	if len(found) > 0 {
		if err := s.store.UpsertCardNames(ctx, found); err != nil {
			logRequestError("card name cache upsert failed: %v", err)
		}
	}

	if sourcesAnswered {
		misses := make([]int64, 0)
		for _, cardID := range unresolvedCardIDs(pending, found) {
			if _, skipped := unchecked[cardID]; !skipped {
				misses = append(misses, cardID)
			}
		}
		if err := s.store.RecordCardNameMisses(ctx, misses, now); err != nil {
			logRequestError("card name miss record failed: %v", err)
		}
	}

	return found
}

func (s *Server) fetchCardNamesFromMTGARaw(ctx context.Context, cardIDs []int64) (map[int64]string, error) {
	out := make(map[int64]string, len(cardIDs))
	if len(cardIDs) == 0 {
		return out, nil
	}

	rawDBPath := discoverMTGARawCardDBPath()
	if strings.TrimSpace(rawDBPath) == "" {
		return out, nil
	}

	rawDB, err := sql.Open("sqlite", rawDBPath)
	if err != nil {
		return nil, fmt.Errorf("open MTGA raw card db %q: %w", rawDBPath, err)
	}
	defer rawDB.Close()
	rawDB.SetMaxOpenConns(1)
	rawDB.SetMaxIdleConns(1)

	if err := rawDB.PingContext(ctx); err != nil {
		return nil, fmt.Errorf("ping MTGA raw card db %q: %w", rawDBPath, err)
	}

	placeholders := make([]string, 0, len(cardIDs))
	args := make([]any, 0, len(cardIDs))
	for _, id := range cardIDs {
		placeholders = append(placeholders, "?")
		args = append(args, id)
	}

	query := fmt.Sprintf(`
		SELECT
			c.GrpId,
			COALESCE(
				NULLIF(TRIM(l1.Loc), ''),
				NULLIF(TRIM(l2.Loc), ''),
				NULLIF(TRIM(l3.Loc), '')
			) AS name
		FROM Cards c
		LEFT JOIN Localizations_enUS l1 ON l1.LocId = c.TitleId
		LEFT JOIN Localizations_enUS l2 ON l2.LocId = c.AltTitleId
		LEFT JOIN Localizations_enUS l3 ON l3.LocId = c.InterchangeableTitleId
		WHERE c.GrpId IN (%s)
	`, strings.Join(placeholders, ","))

	rows, err := rawDB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("query MTGA raw card db: %w", err)
	}
	defer rows.Close()

	for rows.Next() {
		var cardID int64
		var name string
		if err := rows.Scan(&cardID, &name); err != nil {
			return nil, fmt.Errorf("scan MTGA raw card row: %w", err)
		}
		name = strings.TrimSpace(name)
		if cardID <= 0 || name == "" {
			continue
		}
		out[cardID] = name
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate MTGA raw card rows: %w", err)
	}

	return out, nil
}

func discoverMTGARawCardDBPath() string {
	explicit := strings.TrimSpace(os.Getenv(mtgaRawCardDBEnvVar))
	if explicit != "" {
		if fi, err := os.Stat(explicit); err == nil && !fi.IsDir() {
			return explicit
		}
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}

	patterns := []string{
		filepath.Join(home, "Library", "Application Support", "com.wizards.mtga", "Downloads", "Raw", "Raw_CardDatabase*.mtga"),
		filepath.Join(home, "AppData", "LocalLow", "Wizards Of The Coast", "MTGA", "Downloads", "Raw", "Raw_CardDatabase*.mtga"),
	}

	var newestPath string
	var newestMod time.Time
	for _, pattern := range patterns {
		matches, err := filepath.Glob(pattern)
		if err != nil {
			continue
		}
		for _, match := range matches {
			fi, err := os.Stat(match)
			if err != nil || fi.IsDir() {
				continue
			}
			if newestPath == "" || fi.ModTime().After(newestMod) {
				newestPath = match
				newestMod = fi.ModTime()
			}
		}
	}

	return newestPath
}

// fetchCardNamesFromScryfall looks card IDs up in batches. failed lists the
// IDs whose batch errored, so Scryfall gave no answer for them either way.
func (s *Server) fetchCardNamesFromScryfall(ctx context.Context, cardIDs []int64) (names map[int64]string, failed []int64, err error) {
	names = make(map[int64]string, len(cardIDs))
	for start := 0; start < len(cardIDs); start += scryfallSearchBatchMax {
		end := min(start+scryfallSearchBatchMax, len(cardIDs))
		batch := cardIDs[start:end]
		batchNames, batchErr := s.fetchCardNameBatch(ctx, batch)
		if batchErr != nil {
			if err == nil {
				err = batchErr
			}
			failed = append(failed, batch...)
			continue
		}
		for cardID, name := range batchNames {
			names[cardID] = name
		}
	}
	return names, failed, err
}

func (s *Server) fetchCardNameBatch(ctx context.Context, cardIDs []int64) (map[int64]string, error) {
	type responseCard struct {
		ArenaID int64  `json:"arena_id"`
		Name    string `json:"name"`
	}
	type responsePayload struct {
		Data     []responseCard `json:"data"`
		HasMore  bool           `json:"has_more"`
		NextPage string         `json:"next_page"`
	}

	if len(cardIDs) == 0 {
		return map[int64]string{}, nil
	}

	terms := make([]string, 0, len(cardIDs))
	for _, cardID := range cardIDs {
		terms = append(terms, fmt.Sprintf("arenaid:%d", cardID))
	}

	query := strings.Join(terms, " or ")
	searchURL := fmt.Sprintf("%s?q=%s&unique=cards", scryfallSearchURL, url.QueryEscape(query))
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, searchURL, nil)
	if err != nil {
		return nil, fmt.Errorf("build scryfall request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", version.UserAgent("local tracker"))

	res, err := s.doScryfallRequest(req)
	if err != nil {
		return nil, fmt.Errorf("request scryfall: %w", err)
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusNotFound {
		return map[int64]string{}, nil
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(res.Body, 1024))
		return nil, fmt.Errorf("scryfall status %d: %s", res.StatusCode, strings.TrimSpace(string(body)))
	}

	var decoded responsePayload
	if err := json.NewDecoder(res.Body).Decode(&decoded); err != nil {
		return nil, fmt.Errorf("decode scryfall response: %w", err)
	}

	names := make(map[int64]string, len(decoded.Data))
	addCards := func(cards []responseCard) {
		for _, card := range cards {
			if card.ArenaID <= 0 || strings.TrimSpace(card.Name) == "" {
				continue
			}
			names[card.ArenaID] = card.Name
		}
	}
	addCards(decoded.Data)

	nextPage := decoded.NextPage
	for decoded.HasMore && strings.TrimSpace(nextPage) != "" {
		nextReq, err := http.NewRequestWithContext(ctx, http.MethodGet, nextPage, nil)
		if err != nil {
			return names, fmt.Errorf("build scryfall next page request: %w", err)
		}
		nextReq.Header.Set("Accept", "application/json")
		nextReq.Header.Set("User-Agent", version.UserAgent("local tracker"))

		nextRes, err := s.doScryfallRequest(nextReq)
		if err != nil {
			return names, fmt.Errorf("request scryfall next page: %w", err)
		}

		var nextDecoded responsePayload
		if nextRes.StatusCode >= 200 && nextRes.StatusCode < 300 {
			err = json.NewDecoder(nextRes.Body).Decode(&nextDecoded)
		} else {
			body, _ := io.ReadAll(io.LimitReader(nextRes.Body, 1024))
			err = fmt.Errorf("scryfall next page status %d: %s", nextRes.StatusCode, strings.TrimSpace(string(body)))
		}
		nextRes.Body.Close()
		if err != nil {
			return names, err
		}
		addCards(nextDecoded.Data)
		decoded = nextDecoded
		nextPage = nextDecoded.NextPage
	}
	return names, nil
}
