import { CardStatLine, useDraftCardStats } from "./CardStats";
import { draftBadgePosition } from "../lib/draftBadgeLayout";
import type { LiveDraft } from "../lib/types";
import "./DraftCardBadges.css";

/** 17Lands ratings placed over the cards in Arena's draft pack. */
export function DraftCardBadges({ draft }: { draft: LiveDraft }) {
  const stats = useDraftCardStats(draft.eventName);
  // Never fall back to the log order: Arena displays a different order. Missing
  // metadata for even one card could shift every subsequent rating.
  if (draft.waiting || !draft.displayPack?.length || draft.displayPack.length !== draft.pack.length ||
      stats.query.data?.status !== "ok" || stats.query.isError) return null;

  return (
    <div className="draft-card-badges" role="group" aria-label="On-card 17Lands ratings">
      {draft.displayPack.map((card, index) => {
        const stat = stats.byId.get(card.cardId);
        return (
          <div key={`${draft.sessionId}:${draft.packNumber}:${draft.pickNumber}:${index}`} className="draft-card-badge"
            style={draftBadgePosition(index, draft.deckView)}
            aria-label={`${card.cardName || `Card ${card.cardId}`}: ${stat?.gihWinRate == null ? "no GIH win rate available" : `${(stat.gihWinRate * 100).toFixed(1)}% GIH win rate`}`}>
            <span className="draft-card-badge-label">GIH</span>
            {stat ? <CardStatLine cardId={card.cardId} stats={stats} compact /> : <strong>—</strong>}
          </div>
        );
      })}
    </div>
  );
}
