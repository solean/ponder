import type { ReactNode } from "react";
import type { CardPreview } from "../lib/cardPreviews";
import { CardPreviewName } from "./CardPreviewName";
import { ManaSymbol } from "./ManaSymbol";

export function OverlayEye() {
  return (
    <svg className="overlay-eye" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M2 12q10-16 20 0-10 16-20 0Z" />
      <circle cx="12" cy="12" r="3.3" />
    </svg>
  );
}

export function OverlayMenuLabel({ title, total, remaining }: {
  title: "Lands" | "Sideboard"; total: number; remaining?: number;
}) {
  return (
    <>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={title === "Lands" ? "m2 19 8-14 5 9 3-5 5 10zM7 11l3 1 3-1" : "m3 7 9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4"} />
      </svg>
      {title}
      <span className="overlay-submenu-count">
        {title === "Lands" ? <>{remaining ?? "—"}<small>/{total}</small></> : total}
      </span>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
    </>
  );
}

export function OverlayCopies({ quantity, remaining }: { quantity: number; remaining?: number }) {
  // Large stacks (especially basic lands) and unknown counts need an explicit denominator.
  const markers = remaining != null && remaining <= quantity && quantity > 0 && quantity <= 4;
  return (
    <span className="overlay-card-count" aria-label={`${remaining ?? "Unknown"} of ${quantity} copies left`}>
      {markers && (
        <span className="overlay-copies" aria-hidden="true">
          {Array.from({ length: quantity }, (_, i) => <i key={i} className={i < remaining ? "is-left" : undefined} />)}
        </span>
      )}
      <strong>{remaining ?? "—"}</strong>
      {!markers && <small>/{quantity}</small>}
    </span>
  );
}

type OverlayCardProps = {
  card: { cardId: number; cardName?: string };
  preview?: CardPreview | null;
  cost?: string;
  hovered: boolean;
  children: ReactNode;
};

/** Shared row contents for the live panels, their flyouts and the settings sample. */
export function OverlayCard({ card, preview, cost = preview?.manaCost, hovered, children }: OverlayCardProps) {
  const image = preview?.artCropUrl || preview?.imageUrl;
  const name = card.cardName?.trim() || preview?.name || `Card ${card.cardId}`;
  return (
    <>
      <span className="overlay-card-art" aria-hidden="true">
        {image && (
          <img key={image} src={image} alt="" decoding="async"
            className={preview?.artCropUrl ? undefined : "is-full-card"}
            onError={event => { event.currentTarget.hidden = true; }} />
        )}
      </span>
      <div className="overlay-card-name">
        <CardPreviewName cardId={card.cardId} cardName={card.cardName} label={<span>{name}</span>} passiveHover={hovered} />
      </div>
      <span className="overlay-mana-cost" aria-label={cost ? `Mana cost ${cost}` : undefined}>
        {cost?.split(/(\{[^}]+\})/).filter(Boolean).map((part, index) =>
          part.startsWith("{") ? <ManaSymbol key={index} token={part.slice(1, -1)} /> : <span key={index}>{part}</span>,
        )}
      </span>
      {children}
    </>
  );
}
