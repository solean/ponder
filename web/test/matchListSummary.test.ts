import { describe, expect, test } from "bun:test";

import {
  formatRecord,
  formatWinRate,
  matchListSummary,
  tallyRecord,
  type MatchRecord,
} from "../src/lib/matchListSummary";
import type { Match } from "../src/lib/types";

function makeMatch(overrides: Partial<Match>): Match {
  return {
    id: 1,
    arenaMatchId: "m",
    eventName: "Ladder",
    opponent: "Opp",
    startedAt: "2026-07-01T12:00:00Z",
    endedAt: "2026-07-01T12:15:00Z",
    result: "win",
    winReason: "",
    ...overrides,
  };
}

function record(wins: number, losses: number, unknown = 0): MatchRecord {
  return { wins, losses, unknown };
}

describe("tallyRecord", () => {
  test("counts anything that is neither a win nor a loss as unknown", () => {
    const tally = tallyRecord([
      makeMatch({ result: "win" }),
      makeMatch({ result: "loss" }),
      makeMatch({ result: "draw" }),
      makeMatch({ result: "unknown" }),
    ]);
    expect(tally).toEqual({ wins: 1, losses: 1, unknown: 2 });
  });
});

describe("formatWinRate", () => {
  test("excludes undecided matches from the denominator", () => {
    expect(formatWinRate(record(3, 1, 96))).toBe("75%");
  });

  test("renders a dash rather than dividing by zero", () => {
    expect(formatWinRate(record(0, 0, 5))).toBe("-");
  });

  test("formatRecord omits the unknown bucket", () => {
    expect(formatRecord(record(3, 1, 96))).toBe("3-1");
  });
});

describe("matchListSummary", () => {
  test("counts every match and its record", () => {
    expect(matchListSummary({ shown: 20015, total: 20015, filtersActive: false, record: record(11733, 8095, 187) })).toBe(
      "20,015 matches • 11733-8095 (59%)",
    );
  });

  test("uses the singular for one match", () => {
    const one = { shown: 1, total: 1, record: record(1, 0) };
    expect(matchListSummary({ ...one, filtersActive: false })).toBe("1 match • 1-0 (100%)");
    expect(matchListSummary({ ...one, filtersActive: true })).toBe("1 of 1 match • 1-0 (100%)");
    expect(matchListSummary({ total: 0, shown: 0, filtersActive: false, record: record(0, 0) })).toBe("0 matches • 0-0 (-)");
  });

  test("keeps the filtered count relative to every match", () => {
    expect(matchListSummary({ shown: 1012, total: 20015, filtersActive: true, record: record(759, 253) })).toBe(
      "1,012 of 20,015 matches • 759-253 (75%)",
    );
  });
});
