import type { QueryClient } from "@tanstack/react-query";

import type { DeckDetail, Match, MatchDetail, MatchIndexEntry, MatchList } from "./types";

const patchIn = (matches: Match[], matchId: number, patch: Partial<Match>) =>
  matches.map((match) => (match.id === matchId ? { ...match, ...patch } : match));

/** Every cached query that shows this match: the match lists, search, its own page, and deck pages. */
const queryKeysShowing = (matchId: number) => [["matches"], ["match-index"], ["match-detail", matchId], ["deck"]];

/**
 * Applies an edit to every cached copy of a match before the server confirms
 * it. Returns a function that puts the caches back.
 */
export async function patchCachedMatch(
  queryClient: QueryClient,
  matchId: number,
  patch: Partial<Match>,
): Promise<() => void> {
  const queryKeys = queryKeysShowing(matchId);
  await Promise.all(queryKeys.map((queryKey) => queryClient.cancelQueries({ queryKey })));
  const snapshots = queryKeys.flatMap((queryKey) => queryClient.getQueriesData({ queryKey }));

  queryClient.setQueriesData<MatchList>(
    { queryKey: ["matches"] },
    (list) => list && { ...list, matches: patchIn(list.matches, matchId, patch) },
  );
  const { tags } = patch;
  if (tags) {
    queryClient.setQueriesData<MatchIndexEntry[]>({ queryKey: ["match-index"] }, (index) =>
      index?.map((entry) => (entry.id === matchId ? { ...entry, tags } : entry)),
    );
  }
  queryClient.setQueriesData<MatchDetail>(
    { queryKey: ["match-detail", matchId] },
    (detail) => detail && { ...detail, match: { ...detail.match, ...patch } },
  );
  queryClient.setQueriesData<DeckDetail>({ queryKey: ["deck"] }, (deck) =>
    deck?.matches?.some((match) => match.id === matchId)
      ? { ...deck, matches: patchIn(deck.matches, matchId, patch) }
      : deck,
  );

  return () => {
    for (const [queryKey, data] of snapshots) queryClient.setQueryData(queryKey, data);
  };
}

export function invalidateCachedMatch(queryClient: QueryClient, matchId: number) {
  for (const queryKey of queryKeysShowing(matchId)) void queryClient.invalidateQueries({ queryKey });
}
