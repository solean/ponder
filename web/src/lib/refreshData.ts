import type { QueryClient } from "@tanstack/react-query";

/** Refetches everything an import can change. */
export async function refreshDataQueries(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ["runtime-status"] }),
    queryClient.invalidateQueries({ queryKey: ["arena-accounts"] }),
    queryClient.invalidateQueries({ queryKey: ["overview"] }),
    queryClient.invalidateQueries({ queryKey: ["rank-history"] }),
    queryClient.invalidateQueries({ queryKey: ["matches"] }),
    queryClient.invalidateQueries({ queryKey: ["match-detail"] }),
    queryClient.invalidateQueries({ queryKey: ["match-timeline"] }),
    queryClient.invalidateQueries({ queryKey: ["match-replay"] }),
    queryClient.invalidateQueries({ queryKey: ["match-replay-status"] }),
    queryClient.invalidateQueries({ queryKey: ["decks"] }),
    queryClient.invalidateQueries({ queryKey: ["deck"] }),
    queryClient.invalidateQueries({ queryKey: ["card-index"] }),
    queryClient.invalidateQueries({ queryKey: ["card-detail"] }),
    queryClient.invalidateQueries({ queryKey: ["drafts"] }),
    queryClient.invalidateQueries({ queryKey: ["draft-analytics"] }),
    queryClient.invalidateQueries({ queryKey: ["analytics-games"] }),
  ]);
}
