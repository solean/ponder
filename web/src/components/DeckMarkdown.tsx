import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";

import { CardPreviewName } from "./CardPreviewName";
import { primerCardIdFromHref, remarkPrimerCardNames, type PrimerCard } from "../lib/primerCards";

/**
 * Markdown about a deck. Names of the deck's cards in the text become card
 * preview links, so hovering one shows the card.
 */
export function DeckMarkdown({ content, cards }: { content: string; cards: readonly PrimerCard[] }) {
  const cardsById = useMemo(() => {
    const result = new Map<number, PrimerCard>();
    for (const card of cards) {
      if (card.cardName?.trim() && card.cardId > 0 && !result.has(card.cardId)) {
        result.set(card.cardId, card);
      }
    }
    return result;
  }, [cards]);
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children, node: _node, ...props }) => {
        const cardId = primerCardIdFromHref(href);
        const card = cardId == null ? null : cardsById.get(cardId);
        return card ? (
          <CardPreviewName cardId={card.cardId} cardName={card.cardName} label={children} inline />
        ) : (
          <a href={href} {...props}>
            {children}
          </a>
        );
      },
    }),
    [cardsById],
  );

  return (
    <ReactMarkdown remarkPlugins={[[remarkPrimerCardNames, { cards }]]} components={components}>
      {content}
    </ReactMarkdown>
  );
}
