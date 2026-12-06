import { expect, test } from "bun:test";

import {
  highestUSD,
  isPrintingSort,
  lowestUSD,
  printingPriceLines,
  printingTags,
  sortPrintings,
  summarizePrintings,
} from "../src/lib/cardPrintings";
import type { CardPrinting } from "../src/lib/types";

function printing(overrides: Partial<CardPrinting>): CardPrinting {
  return {
    scryfallId: "x",
    name: "Llanowar Elves",
    setCode: "fdn",
    setName: "Foundations",
    collectorNumber: "227",
    releasedAt: "2024-11-15",
    rarity: "common",
    lang: "en",
    games: ["paper", "arena"],
    finishes: ["nonfoil", "foil"],
    promo: false,
    fullArt: false,
    borderColor: "black",
    frameEffects: [],
    imageUrl: "",
    scryfallUrl: "",
    prices: {},
    ...overrides,
  };
}

const ids = (list: CardPrinting[]) => list.map((p) => p.scryfallId);

const old = printing({ scryfallId: "old", releasedAt: "1993-08-05", setCode: "lea", prices: { usd: "400.00" } });
const mid = printing({ scryfallId: "mid", releasedAt: "2010-07-16", setCode: "m11", prices: { usd: "0.30", usdFoil: "4.00" } });
const fresh = printing({ scryfallId: "new", releasedAt: "2024-11-15", prices: { usd: "0.10" } });
const digital = printing({ scryfallId: "digital", releasedAt: "2025-01-01", setCode: "y25", games: ["arena"], prices: {} });

test("sorts by release date and by price, with unpriced printings last", () => {
  const all = [mid, digital, old, fresh];
  expect(ids(sortPrintings(all, "newest"))).toEqual(["digital", "new", "mid", "old"]);
  expect(ids(sortPrintings(all, "oldest"))).toEqual(["old", "mid", "new", "digital"]);
  expect(ids(sortPrintings(all, "price-desc"))).toEqual(["old", "mid", "new", "digital"]);
  expect(ids(sortPrintings(all, "price-asc"))).toEqual(["new", "mid", "old", "digital"]);
});

test("price sorts use the cheapest finish going up and the priciest going down", () => {
  const foilOnly = printing({ scryfallId: "foil", prices: { usdFoil: "2.00" } });
  expect(lowestUSD(mid)).toBe(0.3);
  expect(highestUSD(mid)).toBe(4);
  expect(ids(sortPrintings([mid, foilOnly], "price-desc"))).toEqual(["mid", "foil"]);
  expect(ids(sortPrintings([mid, foilOnly], "price-asc"))).toEqual(["mid", "foil"]);
});

test("summaries find the cheapest and priciest printings and count Arena ones", () => {
  const summary = summarizePrintings([mid, digital, old, fresh]);
  expect(summary.printings).toBe(4);
  expect(summary.sets).toBe(4);
  expect(summary.onArena).toBe(4);
  expect(summary.cheapest?.printing.scryfallId).toBe("new");
  expect(summary.priciest).toMatchObject({ price: 400 });
  expect(summarizePrintings([digital]).cheapest).toBeNull();
});

test("price lines list each finish and currency Scryfall has", () => {
  expect(printingPriceLines(printing({ prices: { usd: "0.3", usdFoil: "4", eur: "0.25", tix: "0.02" } }))).toEqual([
    { label: "Normal", value: "$0.30" },
    { label: "Foil", value: "$4.00" },
    { label: "EUR", value: "€0.25" },
    { label: "MTGO", value: "0.02 tix" },
  ]);
  expect(printingPriceLines(printing({ prices: { usd: "not a price" } }))).toEqual([]);
});

test("tags call out what makes a printing special", () => {
  expect(printingTags(printing({ borderColor: "borderless", frameEffects: ["showcase", "legendary"], promo: true }))).toEqual([
    "Borderless",
    "Showcase",
    "Promo",
  ]);
  expect(printingTags(digital)).toEqual(["Digital only"]);
  expect(printingTags(printing({ lang: "ja", fullArt: true }))).toEqual(["Full art", "JA"]);
});

test("only known sorts are accepted from the URL", () => {
  expect(isPrintingSort("price-desc")).toBe(true);
  expect(isPrintingSort("cheapest")).toBe(false);
  expect(isPrintingSort(null)).toBe(false);
});
