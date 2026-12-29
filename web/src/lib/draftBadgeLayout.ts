import type { LiveDraft } from "./types";

type DeckView = NonNullable<LiveDraft["deckView"]>;

/**
 * Arena's desktop draft grids, from the layout data in its draft prefab. Arena
 * uses the same grid for every window shape: it centers it in the window and
 * scales it by height. Units are 1/1080 of the window height, and `left` and
 * `up` place the first card's center from the window's center.
 */
const PACK_GRIDS: Record<DeckView, { columns: number; left: number; up: number; stepX: number; stepY: number; cardWidth: number; cardHeight: number }> = {
  column: { columns: 8, left: 564, up: 270, stepX: 160, stepY: 200, cardWidth: 137, cardHeight: 191 },
  list: { columns: 5, left: 594, up: 232, stepX: 196, stepY: 268, cardWidth: 184, cardHeight: 256 },
};

/** Arena units as a share of the overlay's height, which matches Arena's window. */
const vh = (units: number) => `${+(units / 10.8).toFixed(3)}vh`;

const packGrid = (view: LiveDraft["deckView"]) => PACK_GRIDS[view ?? "column"];

/** Center of the rating on the card at this place in the pack. */
export function draftBadgePosition(index: number, view?: LiveDraft["deckView"]) {
  const grid = packGrid(view);
  const x = (index % grid.columns) * grid.stepX - grid.left;
  // Low on the card, clear of its name and art.
  const y = Math.floor(index / grid.columns) * grid.stepY - grid.up + grid.cardHeight * 0.38;
  return { left: `calc(50% + ${vh(x)})`, top: `calc(50% + ${vh(y)})`, maxWidth: vh(grid.cardWidth) };
}

/** Left edge of the first card, which the ratings panel stays clear of. */
export function draftPackLeft(view?: LiveDraft["deckView"]) {
  const grid = packGrid(view);
  return `calc(50vw - ${vh(grid.left + grid.cardWidth / 2)})`;
}
