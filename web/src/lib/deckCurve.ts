/** Mana values 0–5 get their own column; 6 collects everything at 6 or more. */
export const CURVE_TOP_BUCKET = 6;

export type CurveCard = {
  cardId: number;
  name: string;
  copies: number;
  manaValue: number | null;
  typeLine?: string;
  colors?: string[];
};

export type CurveEntry = CurveCard & {
  manaValue: number;
  creature: boolean;
};

export type CurveBucket = {
  /** 0–6, where 6 means 6 or more. */
  bucket: number;
  count: number;
  creatureCount: number;
  /** Creatures first, then by name. */
  cards: CurveEntry[];
};

export type DeckCurve = {
  buckets: CurveBucket[];
  /** Nonland copies with a known mana value. */
  total: number;
  creatureCount: number;
  averageManaValue: number | null;
  /** Nonland copies still missing a mana value (metadata not loaded). */
  unknownCount: number;
  /** Nonland copies of each color in WUBRG order; a multicolor card counts toward each of its colors. */
  colorCounts: { color: string; count: number }[];
};

const COLOR_ORDER = ["W", "U", "B", "R", "G"];
const COLOR_KEYS = new Set(COLOR_ORDER);
// Checked in order, so an "Artifact Creature" reads as a creature.
const PRIMARY_TYPES = ["Creature", "Planeswalker", "Battle", "Instant", "Sorcery", "Enchantment", "Artifact"];

export function isLandType(typeLine?: string): boolean {
  return typeLine?.toLowerCase().includes("land") ?? false;
}

export function primaryCardType(typeLine?: string): string {
  const front = (typeLine ?? "").split("//")[0].split("—")[0];
  const words = front.trim().split(/\s+/).filter(Boolean);
  const match = PRIMARY_TYPES.find((type) => words.includes(type));
  return match ?? words[words.length - 1] ?? "Card";
}

export function curveBucketLabel(bucket: number): string {
  return bucket >= CURVE_TOP_BUCKET ? `${CURVE_TOP_BUCKET}+` : String(bucket);
}

/** The nonland part of a deck as a mana curve: copies per mana value, with the cards in each. */
export function deckCurve(cards: CurveCard[]): DeckCurve {
  const buckets: CurveBucket[] = Array.from({ length: CURVE_TOP_BUCKET + 1 }, (_, bucket) => ({
    bucket,
    count: 0,
    creatureCount: 0,
    cards: [],
  }));
  let total = 0;
  let manaValueSum = 0;
  let creatureCount = 0;
  let unknownCount = 0;
  const colorTotals = new Map<string, number>();

  for (const card of cards) {
    if (card.copies <= 0 || isLandType(card.typeLine)) continue;
    for (const color of new Set(card.colors ?? [])) {
      if (COLOR_KEYS.has(color)) colorTotals.set(color, (colorTotals.get(color) ?? 0) + card.copies);
    }
    if (card.manaValue == null || !Number.isFinite(card.manaValue)) {
      unknownCount += card.copies;
      continue;
    }
    const creature = primaryCardType(card.typeLine) === "Creature";
    const bucket = buckets[Math.min(CURVE_TOP_BUCKET, Math.max(0, Math.floor(card.manaValue)))];
    bucket.cards.push({ ...card, manaValue: card.manaValue, creature });
    bucket.count += card.copies;
    total += card.copies;
    manaValueSum += card.manaValue * card.copies;
    if (creature) {
      bucket.creatureCount += card.copies;
      creatureCount += card.copies;
    }
  }

  for (const bucket of buckets) {
    bucket.cards.sort((left, right) => Number(right.creature) - Number(left.creature) || left.name.localeCompare(right.name));
  }

  return {
    buckets,
    total,
    creatureCount,
    averageManaValue: total > 0 ? manaValueSum / total : null,
    unknownCount,
    colorCounts: COLOR_ORDER.filter((color) => colorTotals.has(color)).map((color) => ({
      color,
      count: colorTotals.get(color)!,
    })),
  };
}
