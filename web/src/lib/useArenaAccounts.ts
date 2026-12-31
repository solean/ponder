import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";

import { api } from "./api";

export const arenaAccountsKey = ["arena-accounts"] as const;

// Queries whose answers don't depend on which Arena account is shown.
const accountIndependentKeys = new Set([
  "ai-status",
  arenaAccountsKey[0],
  "arena-status",
  "autostart-status",
  "card-preview",
  "card-printings",
  "card-stats",
  "features",
  "overlay-settings",
  "runtime-status",
  "sets",
  "startup",
]);

/** Drop cached history before refetching. Invalidation alone lets Back show the previous account during a request. */
export function refreshAccountData(queryClient: QueryClient) {
  return queryClient.resetQueries({
    predicate: (query) => !accountIndependentKeys.has(String(query.queryKey[0])),
  });
}

/** The Arena accounts this database holds and which one the app shows. */
export function useArenaAccounts() {
  return useQuery({
    queryKey: arenaAccountsKey,
    queryFn: api.arenaAccounts,
    // The automatic setting follows Arena opening and closing.
    refetchInterval: 15_000,
  });
}

/**
 * Keeps data in step with the active account. Mount once: when the shown
 * account changes (a setting change, or Arena opening with another account),
 * every page's data is refetched.
 */
export function useArenaAccountRefresh() {
  const queryClient = useQueryClient();
  const { data } = useArenaAccounts();
  const active = data ? (data.activeAccount ?? "") : undefined;
  const previous = useRef(active);
  useLayoutEffect(() => {
    if (active === undefined) return;
    if (previous.current !== undefined && previous.current !== active) {
      void refreshAccountData(queryClient);
    }
    previous.current = active;
  }, [active, queryClient]);
  return active ?? "";
}
