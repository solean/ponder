import { expect, test } from "bun:test";
import { frontFaceIsLand, landDrawOdds, nextDrawOdds, unseenCopies } from "../src/lib/drawOdds";

const cards = [
  { section: "main", remaining: 2, isLand: true },
  { section: "main", remaining: 3, isLand: false },
  { section: "main", remaining: 0 },
  { section: "sideboard", isLand: true },
];

test("next draw uses current copies and unseen cards, including zero and certainty", () => {
  expect(nextDrawOdds(4, 53)).toBe("7.5%");
  expect(nextDrawOdds(3, 52)).toBe("5.8%");
  expect(nextDrawOdds(0, 10)).toBe("0%");
  expect(nextDrawOdds(1, 1)).toBe("100%");
});

test("missing, empty or inconsistent counts have no percentage", () => {
  expect(nextDrawOdds(undefined, 53)).toBeUndefined();
  expect(nextDrawOdds(1, undefined)).toBeUndefined();
  expect(nextDrawOdds(0, 0)).toBeUndefined();
  expect(nextDrawOdds(3, 2)).toBeUndefined();
});

test("unseen copies are the main deck's remaining cards", () => {
  expect(unseenCopies(cards, 5)).toBe(5);
  expect(unseenCopies(cards, undefined)).toBeUndefined();
  expect(unseenCopies(cards, 0)).toBeUndefined();
  expect(unseenCopies([], 0)).toBeUndefined();
  expect(unseenCopies([...cards, { section: "main" }], 5)).toBeUndefined();
  expect(unseenCopies(cards, 6)).toBeUndefined();
});

test("a card exiled face down could still be any unseen card", () => {
  // Five copies unseen, one of them face down in exile: four left to draw from,
  // but each copy is as likely as any other to be on top.
  const unseen = unseenCopies(cards, 4);
  expect(unseen).toBe(5);
  expect(nextDrawOdds(3, unseen)).toBe("60%");
  expect(landDrawOdds(cards, unseen)).toBe("40%");
  // Dividing by the library would give 125% here.
  expect(nextDrawOdds(5, unseenCopies([{ section: "main", remaining: 5 }], 4))).toBe("100%");
});

test("only a land front face counts toward a land draw", () => {
  expect(frontFaceIsLand("Land // Land")).toBe(true);
  expect(frontFaceIsLand("Sorcery // Land")).toBe(false);
  expect(frontFaceIsLand("Basic Land — Forest")).toBe(true);
  expect(frontFaceIsLand("")).toBeUndefined();
});

test("land odds require types for every unseen card", () => {
  expect(landDrawOdds(cards, 5)).toBe("40%");
  expect(landDrawOdds(cards, undefined)).toBeUndefined();
  expect(landDrawOdds([...cards, { section: "main", remaining: 1 }], 6)).toBeUndefined();
  expect(landDrawOdds([{ section: "main", remaining: 3, isLand: false }], 3)).toBe("0%");
});
