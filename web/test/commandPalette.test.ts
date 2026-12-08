import { expect, test } from "bun:test";

import {
  PAGE_ITEMS,
  actionItems,
  cardItems,
  deckItems,
  draftItems,
  isPaletteShortcut,
  matchItems,
  matchRanges,
  nextPaletteScope,
  rankPaletteItems,
  scorePaletteItem,
  searchPalette,
  type PaletteItem,
} from "../src/lib/commandPalette";
import type { CardIndexEntry, DeckSummary, DraftSession, Match, RuntimeStatus } from "../src/lib/types";

const noSets = () => undefined;

function deck(overrides: Partial<DeckSummary>): DeckSummary {
  return {
    deckId: 1,
    deckName: "Mono Red",
    format: "Standard",
    eventName: "Ladder",
    matches: 8,
    wins: 5,
    losses: 3,
    winRate: 0.625,
    lastPlayedAt: "2026-11-20T10:00:00Z",
    ...overrides,
  };
}

function match(overrides: Partial<Match>): Match {
  return {
    id: 1,
    arenaMatchId: "m1",
    eventName: "Ladder",
    format: "Standard",
    opponent: "Lyra",
    startedAt: "2026-11-20T10:00:00Z",
    endedAt: "2026-11-20T10:20:00Z",
    result: "win",
    winReason: "",
    ...overrides,
  };
}

function draft(overrides: Partial<DraftSession>): DraftSession {
  return {
    id: 1,
    eventName: "PremierDraft_EOE_20260801",
    isBotDraft: false,
    startedAt: "2026-11-10T10:00:00Z",
    completedAt: "2026-11-10T11:00:00Z",
    picks: 42,
    wins: 6,
    losses: 3,
    economy: null,
    ...overrides,
  };
}

const ids = (sections: ReturnType<typeof rankPaletteItems>) => sections.map((section) => [section.id, section.items.map((item) => item.id)]);

test("an empty query lists pages and actions only", () => {
  const items = [...PAGE_ITEMS, ...deckItems([deck({})]), ...actionItems({ mode: "dark" })];
  const sections = rankPaletteItems(items, "  ");
  expect(sections.map((section) => section.id)).toEqual(["pages", "actions"]);
  expect(sections[0].items).toHaveLength(PAGE_ITEMS.length);
});

test("every query token must match somewhere", () => {
  const item: PaletteItem = { id: "x", group: "decks", label: "Mono Red Aggro", detail: "Standard" };
  expect(scorePaletteItem(item, "red standard")).not.toBeNull();
  expect(scorePaletteItem(item, "red pioneer")).toBeNull();
});

test("label prefix outranks word start, substring and detail matches", () => {
  const items: PaletteItem[] = [
    { id: "detail", group: "decks", label: "Azorius Control", detail: "Garden opponent" },
    { id: "substring", group: "decks", label: "Golgari" },
    { id: "word", group: "decks", label: "Big Gary" },
    { id: "prefix", group: "decks", label: "Garruk Ramp" },
  ];
  expect(ids(rankPaletteItems(items, "gar", "decks"))).toEqual([["decks", ["prefix", "word", "substring", "detail"]]]);
});

test("acronyms match label word initials, not scattered letters", () => {
  const item: PaletteItem = { id: "d", group: "drafts", label: "Premier Draft · The Lord of the Rings: Tales of Middle-earth" };
  expect(scorePaletteItem(item, "lotr")).not.toBeNull();
  expect(scorePaletteItem(item, "mono")).toBeNull();
  expect(scorePaletteItem({ id: "s", group: "pages", label: "Settings" }, "stg")).toBeNull();
  expect(scorePaletteItem({ id: "x", group: "pages", label: "Other", detail: "The Lord of the Rings" }, "lotr")).toBeNull();
});

test("matching ignores case and accents", () => {
  const item: PaletteItem = { id: "m", group: "matches", label: "vs Jacé" };
  expect(scorePaletteItem(item, "JACE")).not.toBeNull();
});

test("records are capped per group under all and ties stay newest first", () => {
  const matches = Array.from({ length: 20 }, (_, index) =>
    match({ id: index + 1, opponent: `Player${index + 1}`, startedAt: `2026-11-${String(index + 1).padStart(2, "0")}T10:00:00Z` }),
  );
  const [section] = rankPaletteItems(matchItems(matches, noSets), "player");
  expect(section.id).toBe("matches");
  expect(section.items).toHaveLength(4);
  expect(section.total).toBe(20);
  expect(section.items[0].id).toBe("match:20");
});

test("a group's own scope lists all its matches and only that group", () => {
  const matches = Array.from({ length: 20 }, (_, index) => match({ id: index + 1, opponent: `Player${index + 1}` }));
  const items = [...deckItems([deck({ deckName: "Player Deck" })]), ...matchItems(matches, noSets)];
  const { sections, counts } = searchPalette(items, "player", "matches");
  expect(sections.map((section) => section.id)).toEqual(["matches"]);
  expect(sections[0].items).toHaveLength(20);
  expect(counts).toMatchObject({ decks: 1, matches: 20, cards: 0 });
});

test("a scope lists its group before anything is typed", () => {
  const items = [...PAGE_ITEMS, ...deckItems([deck({ deckId: 1 }), deck({ deckId: 2, deckName: "Izzet" })])];
  expect(ids(rankPaletteItems(items, "", "decks"))).toEqual([["decks", ["deck:1", "deck:2"]]]);
});

test("Tab skips scopes with no matches and wraps around", () => {
  const available = (scope: string) => scope === "decks" || scope === "matches";
  expect(nextPaletteScope("all", 1, available)).toBe("decks");
  expect(nextPaletteScope("decks", 1, available)).toBe("matches");
  expect(nextPaletteScope("matches", 1, available)).toBe("all");
  expect(nextPaletteScope("all", -1, available)).toBe("matches");
  expect(nextPaletteScope("all", 1, () => false)).toBe("all");
});

test("match ranges mark each token's best occurrence in the original text", () => {
  expect(matchRanges("Esper Midrange", "esper")).toEqual([[0, 5]]);
  expect(matchRanges("Raffine, Scheming Seer", "seer")).toEqual([[18, 22]]);
  expect(matchRanges("Mono Red Aggro", "agg red")).toEqual([[5, 8], [9, 12]]);
  expect(matchRanges("vs Jacé", "jace")).toEqual([[3, 7]]);
  expect(matchRanges("Golgari", "gar")).toEqual([[3, 6]]);
  expect(matchRanges("Azorius", "xyz")).toEqual([]);
  expect(matchRanges("Azorius", "  ")).toEqual([]);
});

test("match items search opponent, deck and tags", () => {
  const items = matchItems([match({ deckName: "Boros Energy", tags: ["tilted"], result: "loss" })], noSets);
  expect(items[0]).toMatchObject({ label: "vs Lyra", hint: "Loss", tone: "loss", to: "/matches/1" });
  expect(scorePaletteItem(items[0], "boros")).not.toBeNull();
  expect(scorePaletteItem(items[0], "tilted")).not.toBeNull();
});

test("draft items name the event and set and link to the draft", () => {
  const [item] = draftItems([draft({})], (code) =>
    code ? ({ code, name: "Edge of Eternities", iconSvgUri: "https://svgs.example/eoe.svg" } as never) : undefined,
  );
  expect(item).toMatchObject({
    label: "Premier Draft · Edge of Eternities",
    hint: "6–3",
    to: "/drafts/1",
    setIcon: { uri: "https://svgs.example/eoe.svg", name: "Edge of Eternities" },
  });
  expect(draftItems([draft({})], noSets)[0].setIcon).toBeUndefined();
  expect(scorePaletteItem(item, "eoe")).not.toBeNull();
});

test("deck items carry their known colors in WUBRG order", () => {
  expect(deckItems([deck({ colors: ["b", "W", "U"], colorsKnown: true })])[0].colors).toEqual(["W", "U", "B"]);
  expect(deckItems([deck({ colors: [], colorsKnown: true })])[0].colors).toEqual([]);
  expect(deckItems([deck({ colors: ["R"], colorsKnown: false })])[0].colors).toBeUndefined();
});

test("decks with no matches show no record", () => {
  const [item] = deckItems([deck({ matches: 0, wins: 0, losses: 0 })]);
  expect(item.hint).toBeUndefined();
});

test("actions follow live tracking, Arena and theme state", () => {
  const running = { liveRunning: true } as RuntimeStatus;
  const labels = (items: PaletteItem[]) => items.map((item) => item.label);
  expect(labels(actionItems({ status: running, arena: { installed: true, canLaunch: true, running: false }, mode: "dark" }))).toEqual([
    "Stop live tracking",
    "Import new log data",
    "Open MTG Arena",
    "Switch to light mode",
  ]);
  expect(labels(actionItems({ status: { liveRunning: false } as RuntimeStatus, arena: { installed: true, canLaunch: true, running: true }, mode: "light" }))).toEqual([
    "Start live tracking",
    "Import new log data",
    "Switch to dark mode",
  ]);
});

test("the shortcut is ⌘K on macOS and Ctrl+K elsewhere", () => {
  const key = (overrides: Partial<KeyboardEvent>) => ({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...overrides });
  expect(isPaletteShortcut(key({ metaKey: true }), true)).toBe(true);
  expect(isPaletteShortcut(key({ key: "K", metaKey: true }), true)).toBe(true);
  expect(isPaletteShortcut(key({ ctrlKey: true }), true)).toBe(false);
  expect(isPaletteShortcut(key({ ctrlKey: true }), false)).toBe(true);
  expect(isPaletteShortcut(key({ metaKey: true, shiftKey: true }), true)).toBe(false);
  expect(isPaletteShortcut(key({ key: "j", metaKey: true }), true)).toBe(false);
});

test("matching actions come before records", () => {
  const items = [...matchItems([match({ opponent: "Darkblade" })], noSets), ...actionItems({ mode: "light" })];
  const sections = rankPaletteItems(items, "dark");
  expect(sections.map((section) => section.id)).toEqual(["actions", "matches"]);
  expect(sections[0].items[0].label).toBe("Switch to dark mode");
});

function card(overrides: Partial<CardIndexEntry>): CardIndexEntry {
  return {
    cardId: 100,
    cardName: "Llanowar Elves",
    cardIds: [100],
    constructedDecks: 0,
    draftDecks: 0,
    sideboardDecks: 0,
    ...overrides,
  };
}

test("card items link to the card page and say where the card is run", () => {
  const [item] = cardItems([card({ constructedDecks: 2, draftDecks: 1, sideboardDecks: 1 })]);
  expect(item).toMatchObject({ group: "cards", label: "Llanowar Elves", cardId: 100, detail: "2 decks · 1 draft · 1 sideboard only", to: "/cards/100" });
  expect(cardItems([card({ sideboardDecks: 3 })])[0].detail).toBe("3 sideboards only");
});

test("equally good card matches favor the most-played card", () => {
  const items = cardItems([
    card({ cardId: 1, cardName: "Lightning Strike", draftDecks: 1 }),
    card({ cardId: 2, cardName: "Lightning Helix", constructedDecks: 4 }),
  ]);
  expect(ids(rankPaletteItems(items, "lightning"))).toEqual([["cards", ["card:2", "card:1"]]]);
});

test("cards rank after decks and before drafts and matches", () => {
  const items = [
    ...matchItems([match({ opponent: "Elvish Mystic" })], noSets),
    ...cardItems([card({ cardName: "Elvish Visionary" })]),
    ...deckItems([deck({ deckName: "Elves" })]),
  ];
  expect(rankPaletteItems(items, "elv").map((section) => section.id)).toEqual(["decks", "cards", "matches"]);
});
