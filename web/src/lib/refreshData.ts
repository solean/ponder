import type { QueryClient } from "@tanstack/react-query";

// Prefixes include filtered lists, overview activity, versions and drill-downs.
// Replay status drives payload reloads only when the open match has changed.
const historyKeys = new Set([
  "runtime-status", "arena-accounts", "overview", "rank-history", "economy",
  "matches", "match-index", "match-detail", "match-timeline", "match-replay-status",
  "decks", "deck", "deck-analytics", "deck-matchups", "card-index", "card-detail",
  "drafts", "draft-picks", "draft-analytics", "limited-matchups", "matchup-refs", "analytics-games",
]);

/** Refresh mounted views and mark cached history stale for the next visit. */
export async function refreshDataQueries(queryClient: QueryClient, source: "manual" | "live" = "manual") {
  const affected = (key: unknown) => historyKeys.has(String(key)) || (source === "manual" && key === "match-replay");

  // On first load, invalidation alone joins a pending request. Its snapshot
  // can predate the commit and leave an empty Overview stuck in setup.
  await queryClient.cancelQueries({
    fetchStatus: "fetching",
    predicate: (query) => query.state.data === undefined && affected(query.queryKey[0]),
  });
  await queryClient.invalidateQueries({ predicate: (query) => affected(query.queryKey[0]) });
}

/**
 * One poll can cover many committed batches. Compare even the first poll to
 * zero in case startup catch-up raced the initial page requests. If more
 * commits arrive during a slow refresh, run one more pass after it settles.
 */
export function liveHistoryRefresh(queryClient: QueryClient) {
  let revision = 0;
  let matchId: number | null = null;
  let running = false;
  let pending = false;

  return async (nextRevision: number, nextMatchId: number | null) => {
    if (revision === nextRevision && matchId === nextMatchId) return;
    revision = nextRevision;
    matchId = nextMatchId;
    pending = true;
    if (running) return;
    running = true;
    try {
      while (pending) {
        pending = false;
        await refreshDataQueries(queryClient, "live");
      }
    } finally {
      running = false;
    }
  };
}
