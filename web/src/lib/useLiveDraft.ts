import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { LiveDraft } from "./types";

const queryKey = ["live-draft"];

/**
 * The draft pick on screen. With `enabled` false nothing is requested, but
 * native events still keep the result current.
 */
export function useLiveDraft(enabled = true) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => api.liveDraft(signal),
    enabled,
    // Fallback for browser development and events missed while hidden.
    refetchInterval: (query) => (query.state.data?.draft ? 1000 : 5000),
    refetchIntervalInBackground: true,
  });

  useEffect(() => {
    const onDraftChanged = (event: Event) => {
      const draft = (event as CustomEvent<LiveDraft | null>).detail;
      // Cancel first, including the initial fetch: an older response must not
      // restore a picked pack. The native snapshot deliberately has no display
      // metadata, keeping badges hidden until the current pack is enriched. The
      // deck view rarely changes, so keep it to hold the panel's width steady.
      void client.cancelQueries({ queryKey });
      client.setQueryData<{ draft: LiveDraft | null }>(queryKey, (previous) => ({
        draft: draft && { deckView: previous?.draft?.deckView, ...draft },
      }));
      void client.invalidateQueries({ queryKey });
    };
    window.addEventListener("ponder:draft-changed", onDraftChanged);
    return () => window.removeEventListener("ponder:draft-changed", onDraftChanged);
  }, [client]);

  return query;
}
