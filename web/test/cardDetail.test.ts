import { expect, test } from "bun:test";

import { cardCopies, summarizeCardUsage } from "../src/lib/cardDetail";
import type { CardDeckUsage } from "../src/lib/types";

function usage(overrides: Partial<CardDeckUsage>): CardDeckUsage {
  return {
    deckId: 1,
    deckName: "Elves",
    format: "Standard",
    eventName: "Ladder",
    isDraft: false,
    colors: ["G"],
    colorsKnown: true,
    mainQuantity: 4,
    sideboardQuantity: 0,
    peakMainQuantity: 4,
    inMainboard: true,
    versionsWithCard: 1,
    versionCount: 1,
    matches: 0,
    wins: 0,
    losses: 0,
    deckMatches: 0,
    ...overrides,
  };
}

test("summaries keep constructed and draft records apart and leave sideboard-only decks out", () => {
  const summary = summarizeCardUsage([
    usage({ deckId: 1, matches: 4, wins: 3, losses: 1 }),
    usage({ deckId: 2, matches: 2, wins: 0, losses: 1 }),
    usage({ deckId: 3, isDraft: true, matches: 3, wins: 2, losses: 1 }),
    usage({ deckId: 4, inMainboard: false, mainQuantity: 0, peakMainQuantity: 0, sideboardQuantity: 2, matches: 5, wins: 5 }),
  ]);
  expect(summary.constructed).toEqual({ decks: 2, matches: 6, wins: 3, losses: 2, rate: 0.6 });
  expect(summary.draft).toEqual({ decks: 1, matches: 3, wins: 2, losses: 1, rate: 2 / 3 });
  expect(summary.sideboardOnly).toBe(1);
  expect(summarizeCardUsage([]).constructed.rate).toBeNull();
});

test("copies describe the current list, sideboard, and cuts", () => {
  expect(cardCopies(usage({}))).toMatchObject({ label: "4", cut: false });
  expect(cardCopies(usage({ mainQuantity: 2, sideboardQuantity: 1 })).label).toBe("2 + 1 SB");
  expect(cardCopies(usage({ mainQuantity: 2, peakMainQuantity: 4 })).title).toContain("up to 4");
  expect(cardCopies(usage({ mainQuantity: 0, sideboardQuantity: 2 }))).toMatchObject({ label: "SB 2", sub: "was 4 main" });
  expect(cardCopies(usage({ mainQuantity: 0, peakMainQuantity: 3 }))).toMatchObject({ label: "Cut", sub: "was 3", cut: true });
  expect(cardCopies(usage({ mainQuantity: 0, peakMainQuantity: 0, inMainboard: false }))).toMatchObject({ label: "Cut", sub: "was SB" });
});
