import type { DeckNote, DeckNoteInput, DeckNoteKind } from "./types";

export const DECK_NOTE_KINDS: readonly DeckNoteKind[] = ["primer", "sideboard", "general"];

export const DECK_NOTE_KIND_LABELS: Record<DeckNoteKind, string> = {
  primer: "Primer",
  sideboard: "Sideboard guide",
  general: "Note",
};

/** The title the server gives a note saved without one. */
export const DECK_NOTE_DEFAULT_TITLES: Record<DeckNoteKind, string> = {
  primer: "Primer",
  sideboard: "Sideboard guide",
  general: "Notes",
};

export const DECK_NOTE_KIND_DESCRIPTIONS: Record<DeckNoteKind, string> = {
  primer: "Game plan, key cards, mulligans and play tips.",
  sideboard: "What comes in and out for each matchup.",
  general: "Anything else worth remembering.",
};

export const MAX_DECK_NOTE_TITLE_LENGTH = 80;

type TemplateCard = { section: string; cardName?: string; quantity: number };

function sideboardLine(cards: readonly TemplateCard[]): string | null {
  const sideboard = cards
    .filter((card) => card.section === "sideboard" && card.cardName?.trim())
    .map((card) => `${card.quantity} ${card.cardName?.trim()}`);
  return sideboard.length > 0 ? `Sideboard: ${sideboard.join(", ")}` : null;
}

/** A new note's starting text. A sideboard guide lists the deck's sideboard. */
export function deckNoteTemplate(kind: DeckNoteKind, cards: readonly TemplateCard[]): DeckNoteInput {
  switch (kind) {
    case "primer":
      return {
        kind,
        title: DECK_NOTE_DEFAULT_TITLES.primer,
        content: [
          "## Game plan",
          "",
          "",
          "## Key cards",
          "",
          "- ",
          "",
          "## Mulligans",
          "",
          "",
          "## Play tips",
          "",
          "- ",
        ].join("\n"),
      };
    case "sideboard": {
      const reference = sideboardLine(cards);
      return {
        kind,
        title: DECK_NOTE_DEFAULT_TITLES.sideboard,
        content: [
          ...(reference ? [reference, ""] : []),
          "## vs Aggro",
          "",
          "- **In:** ",
          "- **Out:** ",
          "",
          "",
          "## vs Control",
          "",
          "- **In:** ",
          "- **Out:** ",
          "",
        ].join("\n"),
      };
    }
    case "general":
      return { kind, title: "", content: "" };
  }
}

/** True when the note was last edited for an older list than the deck's newest. */
export function isDeckNoteBehind(note: Pick<DeckNote, "deckVersion">, currentVersion: number | undefined): boolean {
  return note.deckVersion > 0 && currentVersion != null && note.deckVersion < currentVersion;
}

export function sameDeckNoteInput(a: DeckNoteInput, b: DeckNoteInput): boolean {
  return a.kind === b.kind && a.title === b.title && a.content === b.content;
}

/** What a note will be called once saved: the server fills in a blank title. */
export function deckNoteInputTitle(input: DeckNoteInput): string {
  return input.title.trim() || DECK_NOTE_DEFAULT_TITLES[input.kind];
}
