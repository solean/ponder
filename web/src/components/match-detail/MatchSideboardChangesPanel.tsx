import { sideboardChangeCardTotal } from "../../lib/replay";
import type { GameSideboardChanges, SideboardChangeCard } from "../../lib/types";
import { CardPreviewName } from "./CardPreviews";

/** One line above the board: what came in and went out before this game. */
export function MatchSideboardChangesPanel({
  gameNumber,
  changes,
}: {
  gameNumber: number;
  changes?: GameSideboardChanges;
}) {
  if (gameNumber <= 1) return null;

  const cardsIn = changes ? sideboardChangeCardTotal(changes.cardsIn) : 0;
  const cardsOut = changes ? sideboardChangeCardTotal(changes.cardsOut) : 0;
  const hasChanges = cardsIn > 0 || cardsOut > 0;

  const renderCards = (direction: "in" | "out", cards: SideboardChangeCard[]) =>
    cards.map((card) => (
      <li key={`${direction}-${card.cardId}`} className={`is-${direction}`}>
        <span className="match-sideboard-change-quantity">
          {direction === "in" ? "+" : "−"}
          {card.quantity}
        </span>
        <CardPreviewName card={card} />
      </li>
    ));

  return (
    <section
      className={`match-sideboard-changes ${changes ? "is-captured" : "is-unavailable"}`}
      aria-label={`Your sideboard changes for game ${gameNumber}`}
    >
      <p className="match-sideboard-changes-label">
        Sideboard · G{gameNumber - 1} → G{gameNumber}
      </p>
      {!changes ? (
        <p className="match-sideboard-changes-empty">
          Sideboard data was not captured for this game.
        </p>
      ) : !hasChanges ? (
        <p className="match-sideboard-changes-empty is-no-change">
          No sideboard changes were made.
        </p>
      ) : (
        <ul
          className="match-sideboard-change-list"
          aria-label={`${cardsIn} card${cardsIn === 1 ? "" : "s"} in, ${cardsOut} card${cardsOut === 1 ? "" : "s"} out`}
        >
          {renderCards("in", changes.cardsIn)}
          {renderCards("out", changes.cardsOut)}
        </ul>
      )}
    </section>
  );
}
