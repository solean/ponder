import { describe, expect, test } from "bun:test";

import { deckNoteTemplate, isDeckNoteBehind, sameDeckNoteInput } from "../src/lib/deckNotes";

describe("deckNoteTemplate", () => {
  const cards = [
    { section: "main", cardName: "Lightning Strike", quantity: 4 },
    { section: "sideboard", cardName: "Duress", quantity: 2 },
    { section: "sideboard", cardName: "Negate", quantity: 1 },
    { section: "sideboard", cardName: "  ", quantity: 1 },
  ];

  test("a sideboard guide starts with the deck's named sideboard cards", () => {
    const note = deckNoteTemplate("sideboard", cards);
    expect(note.kind).toBe("sideboard");
    expect(note.content.split("\n")[0]).toBe("Sideboard: 2 Duress, 1 Negate");
    expect(note.content).toContain("- **In:** ");
  });

  test("a sideboard guide without a sideboard skips the reference line", () => {
    const note = deckNoteTemplate("sideboard", cards.slice(0, 1));
    expect(note.content.startsWith("## vs Aggro")).toBe(true);
  });

  test("a general note starts blank so the server names it", () => {
    expect(deckNoteTemplate("general", cards)).toEqual({ kind: "general", title: "", content: "" });
  });
});

describe("isDeckNoteBehind", () => {
  test("only notes stamped with an older version are behind", () => {
    expect(isDeckNoteBehind({ deckVersion: 2 }, 3)).toBe(true);
    expect(isDeckNoteBehind({ deckVersion: 3 }, 3)).toBe(false);
    expect(isDeckNoteBehind({ deckVersion: 0 }, 3)).toBe(false);
    expect(isDeckNoteBehind({ deckVersion: 2 }, undefined)).toBe(false);
  });
});

test("sameDeckNoteInput compares every field", () => {
  const note = { kind: "primer" as const, title: "Primer", content: "x" };
  expect(sameDeckNoteInput(note, { ...note })).toBe(true);
  expect(sameDeckNoteInput(note, { ...note, kind: "general" })).toBe(false);
  expect(sameDeckNoteInput(note, { ...note, content: "y" })).toBe(false);
});
