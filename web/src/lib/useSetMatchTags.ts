import { useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "./api";
import { invalidateCachedMatch, patchCachedMatch } from "./matchCache";

type Variables = { matchId: number; tags: string[] };

/** Replaces a match's tags, updating the cached matches optimistically. */
export function useSetMatchTags() {
  const queryClient = useQueryClient();

  return useMutation<{ tags: string[] }, Error, Variables, () => void>({
    mutationFn: ({ matchId, tags }) => api.setMatchTags(matchId, tags),
    onMutate: ({ matchId, tags }) => patchCachedMatch(queryClient, matchId, { tags }),
    onError: (_error, _variables, rollBack) => rollBack?.(),
    onSettled: (_data, _error, { matchId }) => {
      invalidateCachedMatch(queryClient, matchId);
      void queryClient.invalidateQueries({ queryKey: ["match-tags"] });
    },
  });
}
