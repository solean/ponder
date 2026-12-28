import { eventDisplayName, parseEventName } from "./events";
import { formatGameFormat, formatRelativeTime, formatShortDateTime } from "./format";
import type { SetLookup } from "./useEventSets";
import type { ArenaStatus, CardIndexEntry, DeckSummary, DraftSession, Match, RuntimeStatus } from "./types";
import type { ThemeMode } from "./theme";

export type PaletteGroupId = "pages" | "decks" | "cards" | "drafts" | "matches" | "actions";

export type PaletteActionId = "live-start" | "live-stop" | "import" | "launch-arena" | "theme";

export type PaletteItem = {
  id: string;
  group: PaletteGroupId;
  label: string;
  /** Secondary text under or beside the label. */
  detail?: string;
  /** Short trailing value, such as a record or a result. */
  hint?: string;
  tone?: "win" | "loss";
  /** Extra words that match but are never shown. */
  keywords?: string[];
  /** Route to open; items without one run `action`. */
  to?: string;
  action?: PaletteActionId;
  /** Card rows show this card's art. */
  cardId?: number;
  /** Deck rows show these mana colors, in WUBRG order; empty means colorless. */
  colors?: string[];
  /** Draft rows show this set's symbol. */
  setIcon?: { uri: string; name: string };
};

/** "all" or one group the results are narrowed to. */
export type PaletteScope = "all" | PaletteGroupId;

export type PaletteSection = {
  id: PaletteGroupId;
  label: string;
  /** The rows to show, best first. */
  items: PaletteItem[];
  /** Every item in the group that matched, shown or not. */
  total: number;
};

export type PaletteSearch = {
  sections: PaletteSection[];
  /** Matches per group, whatever the scope, for the scope chips. */
  counts: Record<PaletteGroupId, number>;
};

const GROUP_LABELS: Record<PaletteGroupId, string> = {
  pages: "Pages",
  decks: "Decks",
  cards: "Cards",
  drafts: "Drafts",
  matches: "Recent matches",
  actions: "Actions",
};

/** Chip labels, where the section heading is longer. */
const SCOPE_LABELS: Record<PaletteGroupId, string> = { ...GROUP_LABELS, matches: "Matches" };

// Pages and actions are a short fixed list, so ahead of records they never
// crowd results out, and "dark" reaches the theme action before an opponent
// named Darkblade.
export const GROUP_ORDER: PaletteGroupId[] = ["pages", "actions", "decks", "cards", "drafts", "matches"];

/** Scopes in chip and Tab order. */
export const PALETTE_SCOPES: { id: PaletteScope; label: string }[] = [
  { id: "all", label: "All" },
  ...GROUP_ORDER.map((id) => ({ id, label: SCOPE_LABELS[id] })),
];

/**
 * Under "all", records are capped per group so one long list can't bury the
 * others; the rest are a "show more" away in the group's own scope.
 */
const ALL_SCOPE_LIMITS: Record<PaletteGroupId, number> = {
  pages: 8,
  actions: 8,
  decks: 3,
  cards: 3,
  drafts: 3,
  matches: 4,
};

/** Rows rendered in a single group's scope; more than this is a cue to type. */
export const SCOPED_LIMIT = 50;

const COLOR_ORDER = ["W", "U", "B", "R", "G"];

export const PAGE_ITEMS: PaletteItem[] = [
  { id: "page:/", group: "pages", label: "Overview", to: "/", keywords: ["home", "dashboard", "summary"] },
  { id: "page:/matches", group: "pages", label: "Matches", to: "/matches", keywords: ["games", "history"] },
  { id: "page:/decks", group: "pages", label: "Decks", to: "/decks", keywords: ["constructed", "lists"] },
  { id: "page:/drafts", group: "pages", label: "Drafts", to: "/drafts", keywords: ["limited", "picks", "sealed"] },
  { id: "page:/seasons", group: "pages", label: "Seasons", to: "/seasons", keywords: ["rank", "ladder", "mythic"] },
  { id: "page:/economy", group: "pages", label: "Economy", to: "/economy", keywords: ["gold", "gems", "wildcards", "rewards"] },
  { id: "page:/settings", group: "pages", label: "Settings", to: "/settings", keywords: ["preferences", "config", "log", "overlay"] },
];

function record(wins?: number | null, losses?: number | null): string | undefined {
  if (wins == null || losses == null) return undefined;
  return `${wins}–${losses}`;
}

export function deckItems(decks: DeckSummary[]): PaletteItem[] {
  return [...decks]
    .sort((a, b) => (b.lastPlayedAt ?? "").localeCompare(a.lastPlayedAt ?? ""))
    .map((deck) => ({
      id: `deck:${deck.deckId}`,
      group: "decks",
      label: deck.deckName || `Deck ${deck.deckId}`,
      detail: [
        deck.format ? formatGameFormat(deck.format) : null,
        deck.lastPlayedAt ? `played ${formatRelativeTime(deck.lastPlayedAt)}` : null,
      ].filter(Boolean).join(" · ") || undefined,
      hint: deck.matches > 0 ? record(deck.wins, deck.losses) : undefined,
      colors: deck.colorsKnown ? deckColors(deck.colors) : undefined,
      keywords: [deck.format, deck.eventName, ...(deck.colors ?? [])].filter(Boolean) as string[],
      to: `/decks/${deck.deckId}`,
    }));
}

function deckColors(colors?: string[] | null): string[] {
  const seen = new Set((colors ?? []).map((color) => color.trim().toUpperCase()));
  return COLOR_ORDER.filter((color) => seen.has(color));
}

function count(value: number, noun: string): string {
  return `${value} ${noun}${value === 1 ? "" : "s"}`;
}

/**
 * Cards from the player's decks, most-used first so equally good name matches
 * favor the cards they actually play.
 */
export function cardItems(cards: CardIndexEntry[]): PaletteItem[] {
  const decks = (card: CardIndexEntry) => card.constructedDecks + card.draftDecks;
  return [...cards]
    .sort((a, b) => decks(b) - decks(a) || b.sideboardDecks - a.sideboardDecks || a.cardName.localeCompare(b.cardName))
    .map((card) => ({
      id: `card:${card.cardId}`,
      group: "cards",
      label: card.cardName,
      cardId: card.cardId,
      detail: [
        card.constructedDecks > 0 ? count(card.constructedDecks, "deck") : null,
        card.draftDecks > 0 ? count(card.draftDecks, "draft") : null,
        card.sideboardDecks > 0 ? `${card.sideboardDecks} sideboard${card.sideboardDecks === 1 ? "" : "s"} only` : null,
      ].filter(Boolean).join(" · ") || undefined,
      to: `/cards/${card.cardId}`,
    }));
}

export function draftItems(drafts: DraftSession[], lookup: SetLookup): PaletteItem[] {
  return [...drafts]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((draft) => {
      const parsed = parseEventName(draft.eventName);
      const set = lookup(parsed.setCode);
      return {
        id: `draft:${draft.id}`,
        group: "drafts",
        label: eventDisplayName(parsed, set),
        setIcon: set?.iconSvgUri ? { uri: set.iconSvgUri, name: set.name } : undefined,
        detail: draft.startedAt ? formatShortDateTime(draft.startedAt) : undefined,
        hint: record(draft.wins, draft.losses),
        keywords: [parsed.setCode, draft.eventName, draft.isBotDraft ? "bot" : null].filter(Boolean) as string[],
        to: `/drafts/${draft.id}`,
      };
    });
}

export function matchItems(matches: Match[], lookup: SetLookup): PaletteItem[] {
  return [...matches]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .map((match) => {
      const parsed = parseEventName(match.eventName);
      return {
        id: `match:${match.id}`,
        group: "matches",
        label: `vs ${match.opponent || "Unknown"}`,
        detail: [
          match.deckName,
          eventDisplayName(parsed, lookup(parsed.setCode)),
          match.startedAt ? formatRelativeTime(match.startedAt) : null,
        ].filter(Boolean).join(" · "),
        hint: match.result === "win" ? "Win" : match.result === "loss" ? "Loss" : undefined,
        tone: match.result === "win" ? "win" : match.result === "loss" ? "loss" : undefined,
        keywords: [parsed.setCode, match.format, match.eventName, ...(match.tags ?? [])].filter(Boolean) as string[],
        to: `/matches/${match.id}`,
      };
    });
}

export function actionItems({
  status,
  arena,
  mode,
}: {
  status?: RuntimeStatus;
  arena?: ArenaStatus;
  mode: ThemeMode;
}): PaletteItem[] {
  const items: PaletteItem[] = [];
  if (status) {
    items.push(
      status.liveRunning
        ? { id: "action:live-stop", group: "actions", label: "Stop live tracking", action: "live-stop", keywords: ["pause", "tracker"] }
        : { id: "action:live-start", group: "actions", label: "Start live tracking", action: "live-start", keywords: ["resume", "tracker"] },
    );
  }
  items.push({
    id: "action:import",
    group: "actions",
    label: "Import new log data",
    action: "import",
    keywords: ["refresh", "sync", "reimport", "player.log"],
  });
  if (arena?.canLaunch && arena.running !== true) {
    items.push({ id: "action:launch-arena", group: "actions", label: "Open MTG Arena", action: "launch-arena", keywords: ["launch", "start", "game"] });
  }
  items.push({
    id: "action:theme",
    group: "actions",
    label: mode === "dark" ? "Switch to light mode" : "Switch to dark mode",
    action: "theme",
    keywords: ["theme", "appearance", "colors"],
  });
  return items;
}

/** Lowercase and strip accents so "Jace" matches "Jacé" and vice versa. */
export function normalizeSearchText(value: string): string {
  return value.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function words(text: string): string[] {
  return text.split(/[^a-z0-9]+/).filter(Boolean);
}

/** Best score for one query token against one field; 0 when it doesn't match. */
function tokenScore(token: string, text: string, weight: number): number {
  if (!text) return 0;
  if (text.startsWith(token)) return 100 * weight;
  const textWords = words(text);
  if (textWords.some((word) => word.startsWith(token))) return 80 * weight;
  if (text.includes(token)) return 60 * weight;
  // Acronyms on the label only ("lotr" → "The Lord of the Rings"). Scattered
  // letters anywhere would match nearly every long set name.
  if (weight === 1 && token.length >= 2 && textWords.map((word) => word[0]).join("").includes(token)) return 40;
  return 0;
}

/**
 * Scores an item against a query. Every whitespace-separated token must match
 * somewhere (label, detail or keywords); the label counts most. Returns null
 * when the item doesn't match.
 */
export function scorePaletteItem(item: PaletteItem, query: string): number | null {
  const tokens = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return 0;
  const label = normalizeSearchText(item.label);
  const detail = normalizeSearchText(item.detail ?? "");
  const keywords = normalizeSearchText((item.keywords ?? []).join(" "));
  let total = 0;
  for (const token of tokens) {
    const best = Math.max(tokenScore(token, label, 1), tokenScore(token, detail, 0.5), tokenScore(token, keywords, 0.4));
    if (best === 0) return null;
    total += best;
  }
  return total;
}

/**
 * Filters and orders items into display sections. Under "all", an empty query
 * lists pages and actions only, and records appear once there's something to
 * search for; a single group's scope lists that group even before typing.
 * Within a group, higher scores come first and ties keep the input order
 * (newest first for records).
 */
export function searchPalette(items: PaletteItem[], query: string, scope: PaletteScope = "all"): PaletteSearch {
  const empty = query.trim() === "";
  const counts = Object.fromEntries(GROUP_ORDER.map((group) => [group, 0])) as Record<PaletteGroupId, number>;
  const byGroup = new Map<PaletteGroupId, { item: PaletteItem; score: number; index: number }[]>();
  items.forEach((item, index) => {
    const score = empty ? 0 : scorePaletteItem(item, query);
    if (score == null) return;
    counts[item.group] += 1;
    if (scope !== "all" && item.group !== scope) return;
    if (scope === "all" && empty && item.group !== "pages" && item.group !== "actions") return;
    const list = byGroup.get(item.group) ?? [];
    list.push({ item, score, index });
    byGroup.set(item.group, list);
  });

  const sections = GROUP_ORDER.flatMap((group) => {
    const list = byGroup.get(group);
    if (!list?.length) return [];
    list.sort((a, b) => b.score - a.score || a.index - b.index);
    const limit = scope === "all" ? ALL_SCOPE_LIMITS[group] : SCOPED_LIMIT;
    return [{ id: group, label: GROUP_LABELS[group], items: list.slice(0, limit).map((entry) => entry.item), total: list.length }];
  });
  return { sections, counts };
}

export function rankPaletteItems(items: PaletteItem[], query: string, scope: PaletteScope = "all"): PaletteSection[] {
  return searchPalette(items, query, scope).sections;
}

/** The scope `step` places away from `current`, skipping scopes with nothing to show. */
export function nextPaletteScope(
  current: PaletteScope,
  step: 1 | -1,
  available: (scope: PaletteScope) => boolean,
): PaletteScope {
  const order = PALETTE_SCOPES.map((scope) => scope.id);
  let index = order.indexOf(current);
  for (let tries = 0; tries < order.length; tries += 1) {
    index = (index + step + order.length) % order.length;
    if (order[index] === "all" || available(order[index])) return order[index];
  }
  return current;
}

/**
 * Where the query's tokens appear in `text`, as merged [start, end) ranges
 * into the original string, for highlighting. Each token marks its best
 * occurrence: the start of the text, then a word start, then anywhere.
 */
export function matchRanges(text: string, query: string): [number, number][] {
  const tokens = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  // Normalize per character so normalized offsets map back to the original.
  let normalized = "";
  const origin: number[] = [];
  let offset = 0;
  for (const char of text) {
    const folded = normalizeSearchText(char);
    for (let i = 0; i < folded.length; i += 1) origin.push(offset);
    normalized += folded;
    offset += char.length;
  }
  origin.push(text.length);

  const ranges: [number, number][] = [];
  for (const token of tokens) {
    let at = normalized.startsWith(token) ? 0 : -1;
    if (at < 0) {
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const wordStart = new RegExp(`(^|[^a-z0-9])${escaped}`).exec(normalized);
      if (wordStart) at = wordStart.index + wordStart[1].length;
    }
    if (at < 0) at = normalized.indexOf(token);
    if (at < 0) continue;
    ranges.push([origin[at], origin[at + token.length]]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
    else merged.push([range[0], range[1]]);
  }
  return merged;
}

/** True for ⌘K on macOS and Ctrl+K elsewhere, without other modifiers. */
export function isPaletteShortcut(
  event: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">,
  mac: boolean,
): boolean {
  if (event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "k") return false;
  return mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
}
