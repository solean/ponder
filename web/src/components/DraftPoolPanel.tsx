import { useId, useMemo } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";

import { LoadingMessage } from "./LoadingMessage";
import { ContextualLink } from "./Breadcrumbs";
import { DeckCurve, DeckCurveStats, DeckCurveViewToggle, useDeckCurveView } from "./DeckCurve";
import { StatusMessage } from "./StatusMessage";
import { api } from "../lib/api";
import { deckCurve, type CurveCard } from "../lib/deckCurve";
import { fetchCardPreview, type CardPreview } from "../lib/cardPreviews";
import type { DraftPick } from "../lib/types";
import { QueryErrorState } from "./ErrorState";
import { useQueryError } from "../lib/useQueryError";

function poolCounts(picks: DraftPick[]): Map<number, { copies: number; name?: string }> {
  const out = new Map<number, { copies: number; name?: string }>();
  for (const pick of picks) {
    for (const card of pick.pickedCards ?? []) {
      const entry = out.get(card.cardId) ?? { copies: 0, name: card.cardName };
      entry.copies += 1;
      if (!entry.name && card.cardName) {
        entry.name = card.cardName;
      }
      out.set(card.cardId, entry);
    }
  }
  return out;
}

/** The deck built from this draft. The server links it, so the draft list opens the same one. */
export function DraftPoolPanel({ deckId, picks }: { deckId: number | null; picks: DraftPick[] }) {
  const headingID = useId();
  const [view, chooseView] = useDeckCurveView();
  const deckQuery = useQuery({
    queryKey: ["deck", deckId],
    queryFn: () => api.deckDetail(deckId!),
    enabled: deckId != null,
  });
  const deckError = useQueryError(deckQuery);
  const deck = deckId != null ? deckQuery.data : undefined;

  const pool = useMemo(() => poolCounts(picks), [picks]);
  const poolCardIDs = useMemo(() => [...pool.keys()].sort((a, b) => a - b), [pool]);

  const previewQueries = useQueries({
    queries: poolCardIDs.map((cardId) => ({
      queryKey: ["card-preview", cardId, pool.get(cardId)?.name ?? `Card ${cardId}`],
      queryFn: () => fetchCardPreview(cardId, pool.get(cardId)?.name),
      staleTime: 1000 * 60 * 60 * 24,
      gcTime: 1000 * 60 * 60 * 24,
      retry: 1,
    })),
  });
  const previewByCardID = useMemo(() => {
    const out = new Map<number, CardPreview>();
    poolCardIDs.forEach((cardId, index) => {
      const preview = previewQueries[index]?.data;
      if (preview) {
        out.set(cardId, preview);
      }
    });
    return out;
  }, [poolCardIDs, previewQueries]);

  const deckCards = useMemo(() => deck?.cards ?? [], [deck]);
  // The submitted main deck's cards that came from this pool, for the curve.
  const curveCards = useMemo<CurveCard[]>(() => {
    const mainByCard = new Map<number, number>();
    for (const card of deckCards) {
      if (card.section === "main") {
        mainByCard.set(card.cardId, (mainByCard.get(card.cardId) ?? 0) + card.quantity);
      }
    }
    return poolCardIDs.map((cardId) => {
      const entry = pool.get(cardId)!;
      const preview = previewByCardID.get(cardId);
      const mainCopies = mainByCard.get(cardId) ?? 0;
      return {
        cardId,
        name: entry.name?.trim() || preview?.name?.trim() || `Card ${cardId}`,
        copies: mainCopies,
        manaValue: typeof preview?.manaValue === "number" ? preview.manaValue : null,
        typeLine: preview?.typeLine,
        colors: preview?.colors,
      };
    });
  }, [deckCards, pool, poolCardIDs, previewByCardID]);

  const curve = useMemo(() => deckCurve(curveCards), [curveCards]);

  const isMetadataLoading = previewQueries.some((query) => query.isPending);

  if (picks.length === 0) {
    return null;
  }

  const showCurve = !deckError.error && curve.total > 0;

  return (
    <section className="panel draft-pool-panel" aria-labelledby={headingID}>
      <div className="draft-deck-head">
        <h3 id={headingID}>Draft deck</h3>
        {showCurve ? <DeckCurveStats curve={curve} view={view} /> : null}
        <div className="draft-deck-actions">
          {showCurve ? <DeckCurveViewToggle view={view} onChange={chooseView} /> : null}
          {deckId != null ? (
            <ContextualLink
              className="draft-deck-cta"
              to={`/decks/${deckId}`}
              title={`View ${deck?.name || `Deck ${deckId}`}`}
            >
              <span>View deck</span>
              <span aria-hidden="true">→</span>
            </ContextualLink>
          ) : null}
        </div>
      </div>

      {deckId == null ? (
        <StatusMessage>No submitted deck found for this draft yet.</StatusMessage>
      ) : deckError.error ? (
        <QueryErrorState view={deckError} title="Couldn't load the submitted deck." />
      ) : !deck ? (
        <LoadingMessage>Loading submitted deck…</LoadingMessage>
      ) : (
        <>
          {showCurve ? <DeckCurve curve={curve} view={view} /> : null}
          {isMetadataLoading ? (
            <LoadingMessage>Loading card metadata…</LoadingMessage>
          ) : curve.unknownCount > 0 ? (
            <p className="mana-curve-missing">
              {curve.unknownCount} {curve.unknownCount === 1 ? "card isn't" : "cards aren't"} shown because the mana value is
              unknown.
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
