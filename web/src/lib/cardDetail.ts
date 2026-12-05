import type { CardDeckUsage } from "./types";

export type CardRecord = {
  decks: number;
  matches: number;
  wins: number;
  losses: number;
  /** Null until a match with the card has a result. */
  rate: number | null;
};

export type CardUsageSummary = {
  constructed: CardRecord;
  draft: CardRecord;
  /** Decks that only ever had the card in the sideboard. */
  sideboardOnly: number;
};

function emptyRecord(): CardRecord {
  return { decks: 0, matches: 0, wins: 0, losses: 0, rate: null };
}

/**
 * Totals the record of every deck that ran the card in the mainboard, kept
 * apart for constructed decks and drafts. Sideboard-only decks are counted but
 * stay out of the record: their matches mostly never saw the card.
 */
export function summarizeCardUsage(decks: CardDeckUsage[]): CardUsageSummary {
  const summary: CardUsageSummary = { constructed: emptyRecord(), draft: emptyRecord(), sideboardOnly: 0 };
  for (const deck of decks) {
    if (!deck.inMainboard) {
      summary.sideboardOnly += 1;
      continue;
    }
    const record = deck.isDraft ? summary.draft : summary.constructed;
    record.decks += 1;
    record.matches += deck.matches;
    record.wins += deck.wins;
    record.losses += deck.losses;
  }
  for (const record of [summary.constructed, summary.draft]) {
    const decided = record.wins + record.losses;
    record.rate = decided > 0 ? record.wins / decided : null;
  }
  return summary;
}

export type CardCopies = {
  /** Short cell text, such as "4", "4 + 1 SB", "SB 2" or "Cut". */
  label: string;
  /** Muted second line, such as "was 4". */
  sub?: string;
  title: string;
  cut: boolean;
};

function copies(count: number): string {
  return `${count} ${count === 1 ? "copy" : "copies"}`;
}

/** Describes how many copies the deck runs now, or that it cut the card. */
export function cardCopies(deck: CardDeckUsage): CardCopies {
  const { mainQuantity: main, sideboardQuantity: side, peakMainQuantity: peak } = deck;
  if (main > 0) {
    const peakNote = peak > main ? `; earlier versions ran up to ${peak}` : "";
    return side > 0
      ? { label: `${main} + ${side} SB`, title: `${copies(main)} in the mainboard and ${side} in the sideboard${peakNote}`, cut: false }
      : { label: `${main}`, title: `${copies(main)} in the mainboard${peakNote}`, cut: false };
  }
  if (side > 0) {
    return {
      label: `SB ${side}`,
      sub: peak > 0 ? `was ${peak} main` : undefined,
      title: `${copies(side)} in the sideboard${peak > 0 ? `; earlier versions ran ${peak} in the mainboard` : ""}`,
      cut: false,
    };
  }
  return {
    label: "Cut",
    sub: peak > 0 ? `was ${peak}` : "was SB",
    title: peak > 0
      ? `Not in the current list; earlier versions ran up to ${copies(peak)} in the mainboard`
      : "Not in the current list; earlier versions had it in the sideboard",
    cut: true,
  };
}
