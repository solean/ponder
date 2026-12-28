import { expect, test } from "bun:test";
import { lastSeenLife, summarizeDraws, summarizeTurns } from "../src/lib/gameSummary";
import type { GameAnalytics, GameLandTurn, GameTurnStat } from "../src/lib/types";

const stat = (turnNumber: number, values: Partial<GameTurnStat> = {}): GameTurnStat =>
  ({ turnNumber, isPlayerTurn: turnNumber % 2 === 1, landsPlayed: 0, spellsCast: 0, ...values });
const land = (turnNumber: number, values: Partial<GameLandTurn> = {}): GameLandTurn =>
  ({ turnNumber, isPlayerTurn: turnNumber % 2 === 1, landsDrawn: 0, spellsDrawn: 0, unknownDrawn: 0, landsPlayed: 0, landDropStatus: turnNumber % 2 === 1 ? "unobserved" : "opponent_turn", ...values });
const game = (values: Partial<GameAnalytics>) =>
  ({ gameNumber: 1, turnStats: [], flags: [], openingHands: [], ...values }) as unknown as GameAnalytics;

test("both players' halves merge into one turn", () => {
  const [turn] = summarizeTurns(game({
    turnStats: [stat(1, { selfLife: 20, opponentLife: 18, landsPlayed: 1, spellsCast: 1 }), stat(2, { selfLife: 17, spellsCast: 1 })],
    landAnalytics: { turns: [land(1, { landsDrawn: 1, landDropStatus: "land_played" }), land(2, { spellsDrawn: 2 })] },
  }));
  expect(turn).toEqual({
    turn: 1, arenaTurn: 1, ownArenaTurn: 1, landDrop: "played", landsPlayed: 1, spellsCast: 2,
    draws: { lands: 1, spells: 2, unknown: 0 }, selfLife: 17, opponentLife: 18,
  });
});

test("your half is found when you are on the draw", () => {
  const [turn] = summarizeTurns(game({
    turnStats: [stat(1, { isPlayerTurn: false }), stat(2, { isPlayerTurn: true, landsPlayed: 1 })],
  }));
  expect(turn).toMatchObject({ arenaTurn: 1, ownArenaTurn: 2, landDrop: "played" });
});

test("land drops separate no land, a held land and not knowing", () => {
  const turns = summarizeTurns(game({
    turnStats: [stat(1), stat(3), stat(5), stat(7), stat(9, { landsPlayed: 1 })],
    flags: [3, 5].map((turnNumber) => ({ flag: "missed_land_drop", turnNumber, confidence: "heuristic" })),
    landAnalytics: { turns: [
      land(1, { landDropStatus: "no_land_available" }), land(3, { landDropStatus: "incomplete" }),
      land(5, { landDropStatus: "land_played" }), land(7, { landDropStatus: "incomplete" }), land(9),
    ] },
  }));
  expect(turns.map((turn) => turn.landDrop)).toEqual(["none", "held", "played", "unknown", "played"]);
});

test("draws and life that were never recorded stay missing, not zero", () => {
  const input = game({ turnStats: [stat(1, { selfLife: 20 }), stat(3)] });
  const turns = summarizeTurns(input);
  expect(turns[1]!.draws).toBeUndefined();
  expect(turns[1]!.selfLife).toBeUndefined();
  expect(lastSeenLife(turns, "selfLife")).toBe(20);
  expect(lastSeenLife(turns, "opponentLife")).toBeUndefined();
  expect(summarizeDraws(input, turns)).toBeNull();
});

test("expected lands come from the cards left after the opening hand", () => {
  const input = game({
    openingLibrary: { cards: 33, lands: 11 },
    landAnalytics: { turns: [land(3, { landsDrawn: 2, spellsDrawn: 3, unknownDrawn: 1 })] },
  });
  const turns = summarizeTurns(input);
  expect(summarizeDraws(input, turns)).toEqual({ lands: 2, unknown: 1, total: 6, expectedLands: 2 });
  expect(summarizeDraws({ ...input, openingLibrary: undefined }, turns)?.expectedLands).toBeUndefined();
});
