import { useEffect, useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { api } from "../lib/api";
import { liveHistoryRefresh } from "../lib/refreshData";
import { formatRelativeTime } from "../lib/format";
import { parseEventName } from "../lib/events";
import type { RuntimeStatus } from "../lib/types";

function isWaitingForLog(status: RuntimeStatus | undefined) {
  return status?.liveRunning === true && status.activeLogPathExists === false;
}

function needsAttention(status: RuntimeStatus | undefined) {
  return Boolean(status?.lastError);
}

/** `short*` are what the titlebar shows when the window is narrow. */
type TrackerSummary = {
  state: string;
  shortState?: string;
  detail: string;
  shortDetail?: string;
  dotClass: string;
  title?: string;
  attention?: boolean;
};

/**
 * Mirrors trackingMenuBarStatus in menu_bar.go so the titlebar and the menu
 * bar agree; keep the order of the checks in step with it.
 */
export function trackerSummary(status: RuntimeStatus | undefined, isError: boolean): TrackerSummary {
  if (isError) return { state: "live tracker unknown", shortState: "tracker unknown", detail: "", dotClass: "sync-dot is-unknown" };
  if (!status) return { state: "checking status", detail: "", dotClass: "sync-dot" };
  if (status.lastError) {
    return {
      state: "Needs attention",
      detail: status.lastError,
      dotClass: "sync-dot is-error",
      title: `${status.lastError} — open tracking settings`,
      attention: true,
    };
  }
  if (isWaitingForLog(status)) {
    return { state: "Waiting for MTGA log", detail: "", dotClass: "sync-dot is-warning" };
  }

  const lastSyncedAt = [status.lastImport?.completedAt ?? "", status.liveLastTickAt ?? ""]
    .filter(Boolean)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())
    .pop();

  if (status.detailedLogs === "disabled") {
    return { state: "detailed logs off", shortState: "logs off", detail: "setup needed", dotClass: "sync-dot is-warning" };
  }
  const lastSynced = lastSyncedAt ? formatRelativeTime(lastSyncedAt) : "";
  if (status.liveRunning) {
    return {
      state: "live tracker on",
      shortState: "tracker on",
      detail: lastSynced || "waiting for activity",
      shortDetail: lastSynced || "waiting",
      dotClass: "sync-dot is-live",
    };
  }
  return {
    state: "live tracker off",
    shortState: "tracker off",
    detail: lastSynced ? `synced ${lastSynced}` : "never synced",
    shortDetail: lastSynced || "never synced",
    dotClass: "sync-dot",
  };
}

/** Text that swaps to a shorter form in a narrow window, for the eye only. */
function StatusText({ text, short }: { text: string; short?: string }) {
  if (!short || short === text) return <>{text}</>;
  return (
    <>
      <span className="live-status-full">{text}</span>
      <span className="live-status-short" aria-hidden="true">{short}</span>
    </>
  );
}

/**
 * Tracker state in the titlebar. Shows the match in progress and links to it;
 * otherwise shows whether live tracking is running, or what needs attention,
 * and links to Settings.
 */
export function LiveStatus() {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: ["live", "titlebar"],
    queryFn: api.titlebarLive,
    refetchInterval: (query) => (query.state.data?.live ? 2000 : 5000),
    refetchIntervalInBackground: false,
  });
  const statusQuery = useQuery({
    queryKey: ["runtime-status"],
    queryFn: api.runtimeStatus,
    refetchInterval: (query) => isWaitingForLog(query.state.data) ? 2_000 : 30_000,
  });
  const overviewQuery = useQuery({
    queryKey: ["overview"],
    queryFn: api.overview,
  });

  const live = data?.live ?? null;
  const refresh = useMemo(() => liveHistoryRefresh(queryClient), [queryClient]);
  useEffect(() => {
    if (data) void refresh(data.historyRevision ?? 0, data.live?.match.id ?? null);
  }, [data, refresh]);

  // A tracking problem outranks the match in progress, as in the menu bar.
  const statusProblem =
    !statusQuery.isError && (needsAttention(statusQuery.data) || isWaitingForLog(statusQuery.data));
  if (live && !statusProblem) {
    const { match } = live;
    const opponent = match.opponent || "Unknown";
    const game = Math.max(live.gameNumber, 1);
    const turn = Math.max(live.turnNumber, 0);
    const progress = `Game ${game} · Turn ${turn}`;
    const context = [`vs ${opponent}`, progress, parseEventName(match.eventName).kindLabel, match.deckName]
      .filter(Boolean)
      .join(" · ");
    return (
      <Link
        className="live-status is-match"
        to={`/matches/${match.id}`}
        aria-label={`Open live match against ${opponent}`}
        title={context}
      >
        <span className="sync-dot is-live" aria-hidden="true" />
        <strong className="live-status-badge">Live</strong>
        <span className="live-status-main">vs {opponent}</span>
        <span className="live-status-detail">
          <StatusText text={progress} short={`G${game} · T${turn}`} />
        </span>
        {match.deckName ? <span className="live-status-deck">{match.deckName}</span> : null}
      </Link>
    );
  }

  const tracker = trackerSummary(statusQuery.data, statusQuery.isError);
  const playerName = overviewQuery.data?.playerName;
  const summary = [playerName, tracker.state, tracker.detail].filter(Boolean).join(" · ");
  return (
    <Link
      className={`live-status${tracker.attention ? " is-attention" : ""}`}
      to="/settings"
      title={tracker.title ?? `${summary} — open tracking settings`}
    >
      <span className={tracker.dotClass} aria-hidden="true" />
      {playerName ? <span className="live-status-name">{playerName}</span> : null}
      <span className="live-status-main">
        <StatusText text={tracker.state} short={tracker.shortState} />
      </span>
      {tracker.detail ? (
        <span className="live-status-detail">
          <StatusText text={tracker.detail} short={tracker.shortDetail} />
        </span>
      ) : null}
    </Link>
  );
}
