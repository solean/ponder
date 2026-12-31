import { ApiError, BACKEND_UNREACHABLE_MESSAGE, apiErrorFromResponse, requestJSON } from "./apiError";
import { MATCH_PAGE_SIZE, fetchMatchHistory } from "./matchHistory";
import type { OverlaySettings } from "./overlaySettings";
import { expandCompactReplay, type CompactReplay } from "./replay/compact";
import { waitForBackend, type StartupTarget } from "./startup";
import type {
  AiStatus,
  Features,
  ActivityDayBoundary,
  ArenaAccounts,
  ArenaStatus,
  AutostartStatus,
  CardDetail,
  CardIndexEntry,
  CardPrintings,
  CardStatsResponse,
  DeckAnalytics,
  DeckAnalyticsGameRef,
  DeckAnalyticsGamesParams,
  DeckDetail,
  DeckNote,
  DeckNoteInput,
  DeckPrimer,
  DeckSummary,
  DraftAnalyticsResponse,
  DraftAnalyticsGamesParams,
  DraftPick,
  DraftSession,
  DailyActivityTotals,
  DataExportDataset,
  DataExportFormat,
  DataFileResult,
  EconomyHistory,
  GameReview,
  MatchCardPlay,
  MatchDetail,
  MatchIndexEntry,
  MatchList,
  MatchReplayFrame,
  MatchReplayStatus,
  MatchTagUsage,
  MatchupMatchRef,
  DeckMatchupsResponse,
  LimitedMatchupsResponse,
  Overview,
  RankHistoryPoint,
  RuntimeConfig,
  RuntimeOperation,
  LiveMatch,
  LiveDraft,
  RuntimeStatus,
  SetInfo,
  UpdateCheck,
} from "./types";

const API_BASE = import.meta.env.VITE_API_BASE ?? "";

function getJSON<T>(path: string, signal?: AbortSignal): Promise<T> {
  return requestJSON<T>(`${API_BASE}${path}`, { signal });
}

function postJSON<T>(path: string, body?: unknown): Promise<T> {
  return requestJSON<T>(`${API_BASE}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
}

/**
 * Writes a frontend crash to the app log file, which the crash screen points
 * users to. Best effort: a failure here must not mask the original error.
 */
export function reportClientError(report: {
  scope: string;
  message: string;
  stack?: string;
  componentStack?: string;
}): void {
  void fetch(`${API_BASE}/api/client-error`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(report),
  }).catch(() => {});
}

/** Like getJSON, but resolves to null when the resource doesn't exist yet. */
async function getJSONOrNull<T>(path: string): Promise<T | null> {
  try {
    return await getJSON<T>(path);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

function analyticsGamesSearch(params: DeckAnalyticsGamesParams): URLSearchParams {
  const search = new URLSearchParams();
  if (params.version) search.set("version", String(params.version));
  if (params.card) search.set("card", String(params.card));
  if (params.facet) search.set("facet", params.facet);
  if (params.keptSize != null) search.set("keptSize", String(params.keptSize));
  if (params.mulligans != null) search.set("mulligans", String(params.mulligans));
  if (params.turns != null) search.set("turns", String(params.turns));
  if (params.minTurns != null) search.set("minTurns", String(params.minTurns));
  if (params.game) search.set("game", params.game);
  if (params.playDraw) search.set("playDraw", params.playDraw);
  return search;
}

export const api = {
  waitForStartup: (signal: AbortSignal) => waitForBackend(`${API_BASE}/api/health`, signal),
  // These three exist only while startup has failed.
  retryStartup: () => postJSON<{ status: string }>("/api/startup/retry"),
  quitFromStartup: () => postJSON<{ status: string }>("/api/startup/quit"),
  openFromStartup: (target: StartupTarget) => postJSON<{ ok: boolean }>("/api/startup/open", { target }),
  overview: () => getJSON<Overview>("/api/overview"),
  dailyActivity: (days: ActivityDayBoundary[]) =>
    postJSON<DailyActivityTotals[]>("/api/activity", { days }),
  rankHistory: () => getJSON<RankHistoryPoint[]>("/api/rank-history"),
  economy: () => getJSON<EconomyHistory>("/api/economy"),
  recentMatches: (limit: number) => getJSON<MatchList>(`/api/matches?limit=${limit}`),
  allMatches: () =>
    fetchMatchHistory((before) => getJSON<MatchList>(`/api/matches?limit=${MATCH_PAGE_SIZE}${before ? `&before=${before}` : ""}`)),
  matchIndex: () => getJSON<MatchIndexEntry[]>("/api/matches/index"),
  matchDetail: (matchId: number) => getJSON<MatchDetail>(`/api/matches/${matchId}`),
  matchTimeline: (matchId: number) => getJSON<MatchCardPlay[]>(`/api/matches/${matchId}/timeline`),
  matchReplay: async (matchId: number, signal?: AbortSignal): Promise<MatchReplayFrame[]> =>
    expandCompactReplay(await getJSON<CompactReplay>(`/api/matches/${matchId}/replay`, signal)),
  matchReplayStatus: (matchId: number, signal?: AbortSignal) =>
    getJSON<MatchReplayStatus>(`/api/matches/${matchId}/replay-status`, signal),
  gameReview: (matchId: number, gameNumber: number) =>
    getJSONOrNull<GameReview>(`/api/matches/${matchId}/review?game=${gameNumber}`),
  decks: (scope: "constructed" | "draft" | "all" = "constructed") =>
    getJSON<DeckSummary[]>(scope === "constructed" ? "/api/decks" : `/api/decks?scope=${scope}`),
  deckDetail: (deckId: number) => getJSON<DeckDetail>(`/api/decks/${deckId}`),
  deckAnalytics: (deckId: number, versionId?: number) =>
    getJSON<DeckAnalytics>(
      versionId ? `/api/decks/${deckId}/analytics?version=${versionId}` : `/api/decks/${deckId}/analytics`,
    ),
  deckAnalyticsGames: (deckId: number, params: DeckAnalyticsGamesParams) => {
    const query = analyticsGamesSearch(params).toString();
    return getJSON<DeckAnalyticsGameRef[]>(
      query ? `/api/decks/${deckId}/analytics/games?${query}` : `/api/decks/${deckId}/analytics/games`,
    );
  },
  deckMatchups: (deckId: number) => getJSON<DeckMatchupsResponse>(`/api/decks/${deckId}/matchups`),
  deckMatchupRefs: (deckId: number, colorsKey: string, archetype: string) =>
    getJSON<MatchupMatchRef[]>(
      `/api/decks/${deckId}/matchups/refs?colors=${encodeURIComponent(colorsKey)}&archetype=${encodeURIComponent(archetype)}`,
    ),
  /** `format` is an event category such as "Premier Draft"; null means every format. */
  limitedMatchups: (format: string | null = null) => {
    const search = new URLSearchParams();
    if (format) search.set("format", format);
    return getJSON<LimitedMatchupsResponse>(`/api/limited/matchups?${search.toString()}`);
  },
  limitedMatchupRefs: (poolKey: string, colorsKey: string, group: string | null, format: string | null = null) => {
    const search = new URLSearchParams({ set: poolKey, colors: colorsKey });
    // Absent group = the set-level rows; an empty group is the unknown-own-colors bucket.
    if (group != null) search.set("group", group);
    if (format) search.set("format", format);
    return getJSON<MatchupMatchRef[]>(`/api/limited/matchups/refs?${search.toString()}`);
  },
  setOpponentArchetype: (matchId: number, archetype: string) =>
    postJSON<{ status: string; archetype: string }>(`/api/matches/${matchId}/opponent-archetype`, { archetype }),
  setMatchSaved: (matchId: number, saved: boolean) =>
    postJSON<{ saved: boolean }>(`/api/matches/${matchId}/bookmark`, { saved }),
  setMatchTags: (matchId: number, tags: string[]) =>
    postJSON<{ tags: string[] }>(`/api/matches/${matchId}/tags`, { tags }),
  matchTagUsage: () => getJSON<MatchTagUsage[]>("/api/match-tags"),
  drafts: () => getJSON<DraftSession[]>("/api/drafts"),
  draftAnalytics: (set?: string, format?: string) => {
    const search = new URLSearchParams();
    if (set !== undefined) search.set("set", set);
    if (format) search.set("format", format);
    return getJSON<DraftAnalyticsResponse>(`/api/drafts/analytics?${search.toString()}`);
  },
  draftAnalyticsGames: (set: string | undefined, format: string | undefined, params: DraftAnalyticsGamesParams) => {
    const search = analyticsGamesSearch(params);
    if (set !== undefined) search.set("set", set);
    if (format) search.set("format", format);
    return getJSON<DeckAnalyticsGameRef[]>(`/api/drafts/analytics/games?${search.toString()}`);
  },
  draftPicks: (draftId: number) => getJSON<DraftPick[]>(`/api/drafts/${draftId}/picks`),
  sets: (codes: string[]) =>
    getJSON<Record<string, SetInfo>>(`/api/sets?codes=${encodeURIComponent(codes.join(","))}`),
  cardIndex: () => getJSON<CardIndexEntry[]>("/api/cards"),
  cardDetail: (cardId: number) => getJSON<CardDetail>(`/api/cards/${cardId}`),
  cardPrintings: (cardId: number) => getJSON<CardPrintings>(`/api/cards/${cardId}/printings`),
  cardStats: (eventName: string) =>
    getJSON<CardStatsResponse>(`/api/card-stats?event=${encodeURIComponent(eventName)}`),
  live: () => getJSON<{ live: LiveMatch | null }>("/api/live"),
  titlebarLive: () => getJSON<{ live: LiveMatch | null; historyRevision?: number }>("/api/live?view=titlebar"),
  liveDraft: (signal?: AbortSignal) => getJSON<{ draft: LiveDraft | null }>("/api/live/draft", signal),
  overlaySettings: () => getJSON<OverlaySettings>("/api/overlay/settings"),
  saveOverlaySettings: (settings: OverlaySettings) => postJSON<OverlaySettings>("/api/overlay/settings", settings),
  arenaAccounts: () => getJSON<ArenaAccounts>("/api/arena-accounts"),
  runtimeStatus: () => getJSON<RuntimeStatus>("/api/runtime/status"),
  saveRuntimeConfig: (config: RuntimeConfig) => postJSON<RuntimeStatus>("/api/runtime/config", config),
  dismissConfigReset: () => postJSON<RuntimeStatus>("/api/runtime/config-reset/dismiss"),
  runImport: (resume = true) => postJSON<RuntimeOperation>("/api/runtime/import", { resume }),
  startLive: () => postJSON<RuntimeStatus>("/api/runtime/live/start"),
  stopLive: () => postJSON<RuntimeStatus>("/api/runtime/live/stop"),
  arenaStatus: () => getJSON<ArenaStatus>("/api/runtime/arena"),
  launchArena: () => postJSON<ArenaStatus>("/api/runtime/arena/launch"),
  autostartStatus: () => getJSON<AutostartStatus>("/api/runtime/autostart"),
  setAutostart: (enabled: boolean) => postJSON<AutostartStatus>("/api/runtime/autostart", { enabled }),
  checkForUpdate: () => getJSON<UpdateCheck>("/api/runtime/update-check"),
  pickLogFile: () => postJSON<{ path: string }>("/api/runtime/pick-log"),
  revealPath: (path: string) => postJSON<{ status: string }>("/api/runtime/reveal", { path }),
  openExternalURL: (url: string) => postJSON<{ status: string }>("/api/runtime/open-url", { url }),
  backupData: () => postJSON<DataFileResult>("/api/runtime/data/backup"),
  restoreData: () => postJSON<DataFileResult>("/api/runtime/data/restore"),
  deleteAllData: () => postJSON<DataFileResult>("/api/runtime/data/delete", { confirm: "delete all data" }),
  exportData: (dataset: DataExportDataset, format: DataExportFormat) =>
    postJSON<DataFileResult>("/api/runtime/data/export", { dataset, format }),
  /** A plain download link, for browsers without the desktop app's save dialog. */
  exportDataURL: (dataset: DataExportDataset, format: DataExportFormat) =>
    `${API_BASE}/api/runtime/data/export?${new URLSearchParams({ dataset, format })}`,
  features: () => getJSON<Features>("/api/features"),
  aiStatus: () => getJSON<AiStatus>("/api/ai/status"),
  deckPrimer: (deckId: number) => getJSONOrNull<DeckPrimer>(`/api/decks/${deckId}/primer`),
  deckNotes: (deckId: number) => getJSON<DeckNote[]>(`/api/decks/${deckId}/notes`),
  createDeckNote: (deckId: number, note: DeckNoteInput) => postJSON<DeckNote>(`/api/decks/${deckId}/notes`, note),
  updateDeckNote: (deckId: number, noteId: number, note: DeckNoteInput) =>
    postJSON<DeckNote>(`/api/decks/${deckId}/notes/${noteId}`, note),
  deleteDeckNote: (deckId: number, noteId: number) =>
    postJSON<{ deleted: boolean }>(`/api/decks/${deckId}/notes/${noteId}/delete`),
};

export type AIStreamHandlers<T> = {
  onDelta: (text: string) => void;
  onDone: (result: T) => void;
  onError: (message: string) => void;
};

export type PrimerStreamHandlers = AIStreamHandlers<DeckPrimer>;
export type GameReviewStreamHandlers = AIStreamHandlers<GameReview>;

/**
 * Generates AI content, streaming progress via Server-Sent Events over a POST
 * fetch (EventSource only supports GET).
 */
async function generateAIContent<T>(
  path: string,
  handlers: AIStreamHandlers<T>,
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { Accept: "text/event-stream" },
      signal,
    });
  } catch {
    if (signal?.aborted) return;
    handlers.onError(BACKEND_UNREACHABLE_MESSAGE);
    return;
  }

  if (!res.ok || !res.body) {
    handlers.onError((await apiErrorFromResponse(res)).message);
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const dispatch = (rawEvent: string) => {
    let eventName = "message";
    const dataLines: string[] = [];
    for (const line of rawEvent.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;
    const data = dataLines.join("\n");
    if (eventName === "delta") {
      handlers.onDelta(JSON.parse(data) as string);
    } else if (eventName === "done") {
      finished = true;
      handlers.onDone(JSON.parse(data) as T);
    } else if (eventName === "error") {
      finished = true;
      const parsed: unknown = JSON.parse(data);
      if (parsed && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string") {
        handlers.onError(parsed.error);
      } else {
        handlers.onError("AI generation failed.");
      }
    }
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep: number;
      while ((sep = buffer.indexOf("\n\n")) !== -1) {
        const rawEvent = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        dispatch(rawEvent);
      }
    }
    if (!finished) {
      handlers.onError("Generation stream ended unexpectedly.");
    }
  } catch (err) {
    if (signal?.aborted) return;
    if (!finished) {
      handlers.onError(err instanceof Error ? err.message : String(err));
    }
  }
}

export function generateDeckPrimer(
  deckId: number,
  handlers: PrimerStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  return generateAIContent(`/api/decks/${deckId}/primer`, handlers, signal);
}

export function generateGameReview(
  matchId: number,
  gameNumber: number,
  handlers: GameReviewStreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  return generateAIContent(`/api/matches/${matchId}/review?game=${gameNumber}`, handlers, signal);
}
