import type { CardPrinting } from "./types";

export type PrintingSort = "newest" | "oldest" | "price-desc" | "price-asc";

export const PRINTING_SORTS: Array<{ value: PrintingSort; label: string }> = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  { value: "price-desc", label: "Price: high to low" },
  { value: "price-asc", label: "Price: low to high" },
];

export function isPrintingSort(value: string | null): value is PrintingSort {
  return PRINTING_SORTS.some((sort) => sort.value === value);
}

function parsePrice(value?: string): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function usdPrices(printing: CardPrinting): number[] {
  const { usd, usdFoil, usdEtched } = printing.prices;
  return [usd, usdFoil, usdEtched].map(parsePrice).filter((price): price is number => price != null);
}

/** The cheapest US dollar price across finishes, or null when there is none. */
export function lowestUSD(printing: CardPrinting): number | null {
  const prices = usdPrices(printing);
  return prices.length ? Math.min(...prices) : null;
}

/** The priciest US dollar price across finishes, or null when there is none. */
export function highestUSD(printing: CardPrinting): number | null {
  const prices = usdPrices(printing);
  return prices.length ? Math.max(...prices) : null;
}

/**
 * Orders printings for display. Price sorts use the cheapest finish going up
 * and the priciest going down; printings with no dollar price go last, and
 * ties stay newest first.
 */
export function sortPrintings(printings: CardPrinting[], sort: PrintingSort): CardPrinting[] {
  const byDate = (a: CardPrinting, b: CardPrinting) => b.releasedAt.localeCompare(a.releasedAt);
  const list = [...printings];
  switch (sort) {
    case "oldest":
      return list.sort((a, b) => -byDate(a, b));
    case "price-asc":
    case "price-desc": {
      const price = sort === "price-asc" ? lowestUSD : highestUSD;
      const direction = sort === "price-asc" ? 1 : -1;
      return list.sort((a, b) => {
        const pa = price(a);
        const pb = price(b);
        if (pa == null || pb == null) return pa == null && pb == null ? byDate(a, b) : pa == null ? 1 : -1;
        return (pa - pb) * direction || byDate(a, b);
      });
    }
    default:
      return list.sort(byDate);
  }
}

export type PriceExtreme = { price: number; printing: CardPrinting };

export type PrintingsSummary = {
  printings: number;
  sets: number;
  onArena: number;
  cheapest: PriceExtreme | null;
  priciest: PriceExtreme | null;
};

export function summarizePrintings(printings: CardPrinting[]): PrintingsSummary {
  let cheapest: PriceExtreme | null = null;
  let priciest: PriceExtreme | null = null;
  for (const printing of printings) {
    const low = lowestUSD(printing);
    const high = highestUSD(printing);
    if (low != null && (cheapest == null || low < cheapest.price)) cheapest = { price: low, printing };
    if (high != null && (priciest == null || high > priciest.price)) priciest = { price: high, printing };
  }
  return {
    printings: printings.length,
    sets: new Set(printings.map((printing) => printing.setCode)).size,
    onArena: printings.filter((printing) => printing.games.includes("arena")).length,
    cheapest,
    priciest,
  };
}

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const eur = new Intl.NumberFormat("en-US", { style: "currency", currency: "EUR" });

export function formatUSD(price: number): string {
  return usd.format(price);
}

export type PriceLine = { label: string; value: string };

/** One line per price Scryfall has for the printing, dollars first. */
export function printingPriceLines(printing: CardPrinting): PriceLine[] {
  const { prices } = printing;
  const lines: Array<[string, string | undefined, (n: number) => string]> = [
    ["Normal", prices.usd, (n) => usd.format(n)],
    ["Foil", prices.usdFoil, (n) => usd.format(n)],
    ["Etched", prices.usdEtched, (n) => usd.format(n)],
    ["EUR", prices.eur, (n) => eur.format(n)],
    ["EUR foil", prices.eurFoil, (n) => eur.format(n)],
    ["MTGO", prices.tix, (n) => `${n.toFixed(2)} tix`],
  ];
  return lines.flatMap(([label, raw, format]) => {
    const price = parsePrice(raw);
    return price == null ? [] : [{ label, value: format(price) }];
  });
}

const FRAME_EFFECT_LABELS: Record<string, string> = {
  showcase: "Showcase",
  extendedart: "Extended art",
  etched: "Etched",
  inverted: "Inverted",
};

/** Short tags for what makes a printing special, such as "Borderless". */
export function printingTags(printing: CardPrinting): string[] {
  const tags: string[] = [];
  if (!printing.games.includes("paper")) tags.push("Digital only");
  if (printing.borderColor === "borderless") tags.push("Borderless");
  for (const effect of printing.frameEffects) {
    const label = FRAME_EFFECT_LABELS[effect];
    if (label && !tags.includes(label)) tags.push(label);
  }
  if (printing.fullArt) tags.push("Full art");
  if (printing.promo) tags.push("Promo");
  if (printing.lang && printing.lang !== "en") tags.push(printing.lang.toUpperCase());
  return tags;
}
