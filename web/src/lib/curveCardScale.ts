/** Card size in the deck curve view, as a percentage of the default size. */
export const CURVE_CARD_SCALE = { min: 60, max: 160, step: 5, fallback: 100 } as const;

const STORAGE_KEY = "ponder.deckCurve.cardScale";

export function parseCurveCardScale(stored: string | null): number {
  const value = Number(stored);
  if (!stored || !Number.isFinite(value)) return CURVE_CARD_SCALE.fallback;
  return Math.min(CURVE_CARD_SCALE.max, Math.max(CURVE_CARD_SCALE.min, value));
}

export function readCurveCardScale(): number {
  try {
    return parseCurveCardScale(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    return CURVE_CARD_SCALE.fallback;
  }
}

export function storeCurveCardScale(scale: number): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(scale));
  } catch {
    // Storage can be blocked; the slider still works for this visit.
  }
}
