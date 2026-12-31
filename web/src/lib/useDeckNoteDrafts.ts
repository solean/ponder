import { useSyncExternalStore } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { api } from "./api";
import { DeckNoteDrafts, type DeckNoteDraftsSnapshot } from "./deckNoteDrafts";
import type { DeckNote } from "./types";

export function deckNotesKey(deckId: number) {
  return ["deck-notes", deckId] as const;
}

/** Changes a deck's cached notes, and keeps a list request already under way from undoing it. */
export function updateDeckNotesCache(
  queryClient: QueryClient,
  deckId: number,
  change: (notes: DeckNote[] | undefined) => DeckNote[] | undefined,
) {
  const queryKey = deckNotesKey(deckId);
  const hadNotes = queryClient.getQueryData(queryKey) !== undefined;
  queryClient.setQueryData<DeckNote[]>(queryKey, change);
  if (queryClient.isFetching({ queryKey }) === 0) return;
  const refetch = () => queryClient.invalidateQueries({ queryKey, refetchType: "all" });
  // React Query replaces a running request only once the query has data.
  // Before that the refetch joins the first request, so ask again after it.
  const refetched = refetch();
  if (!hadNotes) void refetched.then(refetch);
}

const stores = new WeakMap<QueryClient, DeckNoteDrafts>();

/** The app's one set of drafts, which outlives the pages that edit them. */
export function useDeckNoteDraftStore(): DeckNoteDrafts {
  const queryClient = useQueryClient();
  let store = stores.get(queryClient);
  if (!store) {
    store = new DeckNoteDrafts(api.updateDeckNote, (saved) =>
      updateDeckNotesCache(queryClient, saved.deckId, (notes) =>
        notes?.map((note) => (note.id === saved.id ? saved : note)),
      ),
    );
    stores.set(queryClient, store);
  }
  return store;
}

export function useDeckNoteDrafts(): DeckNoteDraftsSnapshot {
  const store = useDeckNoteDraftStore();
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
