import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import { invalidateCachedMatch, patchCachedMatch } from "./matchCache";

type Variables = { matchId: number; saved: boolean };

/** Saves or unsaves a match, updating the cached matches optimistically. */
export function useSetMatchSaved() {
  const queryClient = useQueryClient();

  return useMutation<{ saved: boolean }, Error, Variables, () => void>({
    mutationFn: ({ matchId, saved }) => api.setMatchSaved(matchId, saved),
    onMutate: ({ matchId, saved }) => patchCachedMatch(queryClient, matchId, { saved }),
    onError: (_error, _variables, rollBack) => rollBack?.(),
    onSettled: (_data, _error, { matchId }) => invalidateCachedMatch(queryClient, matchId),
  });
}
