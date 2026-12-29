import { useLayoutEffect, type RefObject } from "react";
import { overlayFlyoutPosition } from "./overlayFlyout";

/** Shortest legible row: the smallest type token (--text-2xs) at a 1.3 line height. */
const MIN_ROW_REM = 0.8125;

export type OverlayListFit = { columns: number; rowsPerColumn: number; rowHeight: number };

/**
 * How to show every row of a list in `room` pixels. The overlay is
 * click-through, so nothing can scroll: rows shrink first, and only wrap into
 * more columns once they would be too short to read. Null means the list
 * already fits as it is.
 */
export function overlayListFit({ rows, naturalHeight, room, minRowHeight, maxColumns }: {
  rows: number; naturalHeight: number; room: number; minRowHeight: number; maxColumns: number;
}): OverlayListFit | null {
  if (rows <= 0 || room <= 0 || naturalHeight <= room) return null;
  let columns = 1;
  while (columns < maxColumns && room / Math.ceil(rows / columns) < minRowHeight) columns++;
  const rowsPerColumn = Math.ceil(rows / columns);
  // Round down so the rows never add up to more than the room.
  const rowHeight = Math.min(naturalHeight / rows, Math.floor((room / rowsPerColumn) * 10) / 10);
  return { columns, rowsPerColumn, rowHeight };
}

function positionFlyout(panel: HTMLElement, menus: HTMLElement) {
  const trigger = menus.querySelector<HTMLElement>('button[aria-expanded="true"]');
  const deck = menus.closest(".overlay-panel-deck");
  if (!trigger || !deck) return;
  const mana = deck.parentElement?.querySelector(".overlay-panel-mana");
  // Discard the last size constraint so a previously fitted list cannot
  // incorrectly appear to fit below the deck after a resize or deck change.
  panel.style.maxHeight = "none";
  const { side, left, top, maxHeight } = overlayFlyoutPosition(
    deck.getBoundingClientRect(), trigger.getBoundingClientRect(), panel.getBoundingClientRect(),
    mana?.getBoundingClientRect(), window.innerHeight,
  );
  menus.dataset.flyout = side;
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
  panel.style.maxHeight = `${maxHeight}px`;
}

function fitPanel(panel: HTMLElement, menus?: HTMLElement | null) {
  const list = panel.querySelector<HTMLElement>(".overlay-card-list");
  // Measure the uncompressed list, then apply the result before paint.
  list?.classList.remove("is-fitted");
  panel.style.removeProperty("--overlay-columns");
  if (!list) return;
  if (menus) positionFlyout(panel, menus);

  const bounds = panel.getBoundingClientRect();
  const naturalHeight = list.getBoundingClientRect().height;
  // A flyout can use the space to its right; a side panel leaves room for the
  // one opposite.
  const width = panel.classList.contains("overlay-submenu-flyout")
    ? window.innerWidth - bounds.left
    : window.innerWidth - bounds.width;
  const fit = overlayListFit({
    rows: list.children.length,
    naturalHeight,
    room: panel.clientHeight - (panel.scrollHeight - naturalHeight),
    minRowHeight: MIN_ROW_REM * parseFloat(getComputedStyle(document.documentElement).fontSize),
    maxColumns: Math.max(1, Math.floor(width / bounds.width)),
  });
  if (!fit) return;
  list.classList.add("is-fitted");
  panel.style.setProperty("--overlay-columns", String(fit.columns));
  list.style.setProperty("--overlay-fit-rows", String(fit.rowsPerColumn));
  list.style.setProperty("--overlay-fit-row-height", `${fit.rowHeight}px`);
}

/** Keeps every row of a panel's card list on screen. */
export function useOverlayListFit(ref: RefObject<HTMLElement>, active = true, menus?: RefObject<HTMLElement>) {
  // Any render can change the rows, the panel's height limit or its header.
  useLayoutEffect(() => {
    if (ref.current) fitPanel(ref.current, menus?.current);
  });

  useLayoutEffect(() => {
    const panel = ref.current;
    if (!active || !panel) return;
    const fit = () => fitPanel(panel, menus?.current);
    const observer = new ResizeObserver(fit);
    observer.observe(panel);
    const deck = menus?.current?.closest(".overlay-panel-deck");
    const mana = deck?.parentElement?.querySelector(".overlay-panel-mana");
    if (deck) observer.observe(deck);
    if (mana) observer.observe(mana);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, [ref, active, menus]);
}
