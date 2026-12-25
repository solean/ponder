import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { fetchCardPreview, type CardPreview } from "../../lib/cardPreviews";
import { cardDisplayName, cardFallbackHref } from "../../lib/replay";
import { cardPreviewQueryKey } from "../../lib/replay/cardPreviewQuery";
import type { GameAnalytics, OpeningHand, OpeningHandCard } from "../../lib/types";

export type OpeningHandPreviews = ReadonlyMap<number, CardPreview | null>;

type Disposition = "kept" | "bottomed" | "returned" | "undecided";

/** Loads art for every opening-hand card in the match, once per card. */
export function useOpeningHandPreviews(games: GameAnalytics[]): OpeningHandPreviews {
  const cards = useMemo(() => {
    const unique = new Map<number, OpeningHandCard>();
    for (const card of games.flatMap((game) => game.openingHands.flatMap((hand) => hand.cards))) {
      if (!unique.has(card.cardId)) unique.set(card.cardId, card);
    }
    return [...unique.values()];
  }, [games]);
  const queries = useQueries({
    queries: cards.map((card) => ({
      queryKey: cardPreviewQueryKey(card),
      queryFn: () => fetchCardPreview(card.cardId, card.cardName),
      enabled: card.cardId > 0,
      staleTime: 1000 * 60 * 60 * 24,
      gcTime: 1000 * 60 * 60 * 24,
      retry: 1,
    })),
  });
  return new Map(cards.map((card, index) => [card.cardId, queries[index]?.data ?? null]));
}

function dispositionOf(card: OpeningHandCard, hand: OpeningHand): Disposition {
  if (card.kept) return "kept";
  if (hand.decision === "keep") return "bottomed";
  return hand.decision === "mulligan" ? "returned" : "undecided";
}

function handTitle(hand: OpeningHand, isOnlyHand: boolean): string {
  const size =
    hand.keptHandSize != null && hand.keptHandSize !== hand.offeredHandSize
      ? `${hand.keptHandSize} of ${hand.offeredHandSize}`
      : `${hand.offeredHandSize}`;
  switch (hand.decision) {
    case "keep":
      return isOnlyHand ? `Kept ${size}` : `Hand ${hand.attemptNumber} · Kept ${size}`;
    case "mulligan":
      return `Hand ${hand.attemptNumber} · Mulliganed`;
    default:
      return `Hand ${hand.attemptNumber} · Never decided`;
  }
}

function OpeningHandCardImage({
  card,
  preview,
  disposition,
}: {
  card: OpeningHandCard;
  preview: CardPreview | null;
  disposition: Disposition;
}) {
  const name = preview?.name ?? cardDisplayName(card);
  return (
    <a
      className="opening-hand-card"
      href={preview?.scryfallUrl ?? cardFallbackHref(card)}
      target="_blank"
      rel="noreferrer"
      aria-label={`${name}, ${disposition}. Open on Scryfall`}
      title={`${name} • ${disposition}`}
    >
      {preview ? (
        <img src={preview.imageUrl} alt="" loading="lazy" decoding="async" width={488} height={680} />
      ) : (
        <span className="opening-hand-card-fallback" aria-hidden="true" />
      )}
    </a>
  );
}

export function OpeningHands({
  hands,
  previews,
}: {
  hands: OpeningHand[];
  previews: OpeningHandPreviews;
}) {
  if (hands.length === 0) {
    return <p className="match-game-empty">The opening hand wasn't recorded for this game.</p>;
  }
  return hands.map((hand) => (
    <section className="opening-hand" key={hand.id}>
      <h4>{handTitle(hand, hands.length === 1)}</h4>
      <ul className="opening-hand-cards" aria-label={`Cards in opening hand ${hand.attemptNumber}`}>
        {hand.cards.flatMap((card, cardIndex) => {
          const disposition = dispositionOf(card, hand);
          return Array.from({ length: Math.max(0, Math.floor(card.quantity)) }, (_, copyIndex) => (
            <li className={`is-${disposition}`} key={`${card.cardId}-${cardIndex}-${copyIndex}`}>
              <OpeningHandCardImage
                card={card}
                preview={previews.get(card.cardId) ?? null}
                disposition={disposition}
              />
            </li>
          ));
        })}
      </ul>
    </section>
  ));
}
