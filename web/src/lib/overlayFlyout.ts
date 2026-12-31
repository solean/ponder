type Bounds = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

/** Place one uncompressed column first. Only the right-hand layout may need shorter rows. */
export function overlayFlyoutPosition(
  deck: Bounds, trigger: Bounds, size: Pick<DOMRect, "width" | "height">,
  mana: Bounds | undefined, viewportHeight: number,
) {
  const limit = (left: number) => mana && left < mana.right && left + size.width > mana.left
    ? mana.top : viewportHeight;
  // Keep the current trigger over the flyout even for a multi-column deck.
  const left = Math.max(deck.left, Math.min(deck.right - size.width, (trigger.left + trigger.right - size.width) / 2));
  const below = limit(left) - deck.bottom;
  if (size.height <= below) {
    return { side: "below", left, top: deck.bottom, maxHeight: below };
  }

  const bottom = limit(deck.right);
  const top = Math.max(0, Math.min(trigger.top, bottom - size.height));
  return { side: "right", left: deck.right, top, maxHeight: bottom - top };
}
