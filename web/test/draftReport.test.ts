import { describe, expect, test } from "bun:test";

import {
  draftAlternativeCards,
  draftPickLogPacks,
  draftReplayCoverage,
  draftSessionDurationSeconds,
  draftSessionRecord,
  draftSessionStatus,
  draftSessionStatusLabel,
  draftSessionType,
  draftPickVerdict,
  summarizeDraftPickVerdicts,
  type DraftPickLogPick,
  type DraftPickRating,
} from "../src/lib/draftReport";
import type { DraftPick, DraftSession } from "../src/lib/types";

function makeSession(overrides: Partial<DraftSession> = {}): DraftSession {
  return {
    id: 5,
    eventName: "PremierDraft_TMT_20260303",
    isBotDraft: false,
    startedAt: "2026-04-04T00:33:13Z",
    completedAt: "2026-04-04T00:46:25Z",
    picks: 42,
    wins: 7,
    losses: 2,
    economy: null,
    ...overrides,
  };
}

function makePick(overrides: Partial<DraftPick> = {}): DraftPick {
  return {
    id: 1,
    packNumber: 0,
    pickNumber: 0,
    pickedCardIds: "[101]",
    packCardIds: "[]",
    pickTs: "2026-04-04T00:33:20Z",
    ...overrides,
  };
}

describe("draft session overview", () => {
  test("derives completion status without relying on pick count", () => {
    expect(draftSessionStatus(makeSession({ picks: 0 }))).toBe("complete");
    expect(draftSessionStatusLabel("complete")).toBe("Complete");
  });

  test("distinguishes active, incomplete, and empty recordings", () => {
    expect(draftSessionStatus(makeSession({ completedAt: "" }))).toBe("in-progress");
    expect(draftSessionStatus(makeSession({ startedAt: "", completedAt: "" }))).toBe(
      "recording-incomplete",
    );
    expect(draftSessionStatus(makeSession({ startedAt: "", completedAt: "", picks: 0 }))).toBe(
      "empty",
    );
  });

  test("calculates duration only from a valid forward timestamp range", () => {
    expect(draftSessionDurationSeconds(makeSession())).toBe(792);
    expect(draftSessionDurationSeconds(makeSession({ completedAt: "" }))).toBeNull();
    expect(
      draftSessionDurationSeconds(
        makeSession({
          startedAt: "2026-04-04T00:46:25Z",
          completedAt: "2026-04-04T00:33:13Z",
        }),
      ),
    ).toBeNull();
  });

  test("formats result and derives win rate when both sides are known", () => {
    expect(draftSessionRecord(makeSession())).toEqual({ label: "7–2", winRate: 7 / 9 });
    expect(draftSessionRecord(makeSession({ losses: null }))).toBeNull();
    expect(draftSessionRecord(makeSession({ wins: 0, losses: 0 }))).toEqual({
      label: "0–0",
      winRate: null,
    });
  });

  test("uses parsed event type and falls back to draft source", () => {
    expect(draftSessionType(makeSession())).toBe("Premier Draft");
    expect(draftSessionType(makeSession({ eventName: "CubeDraft_Powered_20261215" }))).toBe("Powered Cube Draft");
    expect(draftSessionType(makeSession({ eventName: "CubeDraft_Power" }))).toBe("Powered Cube Draft");
    expect(draftSessionType(makeSession({ eventName: "CubeDraft_Powered_PickTwo" }))).toBe("Pick Two Powered Cube Draft");
    expect(draftSessionType(makeSession({ eventName: "CubeDraft_Arena" }))).toBe("Cube Draft");
    expect(draftSessionType(makeSession({ eventName: "MysteryDraft" }))).toBe("Other Draft");
    expect(draftSessionType(makeSession({ eventName: "", isBotDraft: true }))).toBe("Bot Draft");
    expect(draftSessionType(makeSession({ eventName: "", isBotDraft: false }))).toBe("Player Draft");
  });
});

describe("draft pick log", () => {
  test("groups and sorts zero-based Arena picks for one-based display", () => {
    const packs = draftPickLogPacks([
      makePick({ id: 3, packNumber: 1, pickNumber: 0, pickedCards: [{ cardId: 301, cardName: "C" }] }),
      makePick({ id: 2, packNumber: 0, pickNumber: 1, pickedCards: [{ cardId: 202, cardName: "B" }] }),
      makePick({ id: 1, packNumber: 0, pickNumber: 0, pickedCards: [{ cardId: 101, cardName: "A" }] }),
    ]);

    expect(packs.map((pack) => pack.displayPack)).toEqual([1, 2]);
    expect(packs[0].picks.map((pick) => pick.displayPick)).toEqual([1, 2]);
    expect(packs[0].picks.map((pick) => pick.pickedCards[0].cardName)).toEqual(["A", "B"]);
  });

  test("keeps one-based values unchanged and parses legacy card ID strings", () => {
    const [pack] = draftPickLogPacks([
      makePick({ packNumber: 1, pickNumber: 1, pickedCardIds: "cards: 901, 902" }),
    ]);

    expect(pack.displayPack).toBe(1);
    expect(pack.picks[0].displayPick).toBe(1);
    expect(pack.picks[0].pickedCards).toEqual([{ cardId: 901 }, { cardId: 902 }]);
  });

  test("keeps pack choices and removes only the selected copies", () => {
    const [pack] = draftPickLogPacks([
      makePick({
        pickedCards: [{ cardId: 101 }],
        packCards: [
          { cardId: 101 },
          { cardId: 101 },
          { cardId: 202 },
        ],
      }),
    ]);

    expect(pack.picks[0].packCards).toHaveLength(3);
    expect(draftAlternativeCards(pack.picks[0]).map((card) => card.cardId)).toEqual([101, 202]);
  });

  test("counts only picks with recorded pack contents as replayable", () => {
    expect(
      draftReplayCoverage([
        makePick({ packCards: [{ cardId: 1 }] }),
        makePick({ id: 2, pickNumber: 1, packCards: [] }),
        makePick({ id: 3, pickNumber: 2 }),
      ]),
    ).toEqual({ covered: 1, total: 3 });
  });
});

describe("draft pick verdicts", () => {
  const ratings = new Map<number, DraftPickRating>([
    [1, { gihWinRate: 0.575, ata: 2.4 }],
    [2, { gihWinRate: 0.595, ata: 4.1 }],
    [3, { gihWinRate: 0.557, ata: 4.0 }],
    [4, { gihWinRate: null, ata: 9.0 }],
  ]);
  const ratingOf = (cardId: number) => ratings.get(cardId);

  function logPick(overrides: Partial<DraftPickLogPick>): DraftPickLogPick {
    return {
      pickNumber: 0,
      displayPick: 1,
      pickedCards: [{ cardId: 1 }],
      packCards: [{ cardId: 1 }, { cardId: 3 }, { cardId: 4 }],
      ...overrides,
    };
  }

  test("ranks the pick against the rated cards it passed", () => {
    const best = draftPickVerdict(logPick({}), ratingOf, 0.56);
    expect(best.rank).toBe(1);
    expect(best.ratedCount).toBe(2);
    expect(best.bestPassed).toBeNull();
    expect(best.delta).toBeCloseTo(0.015, 6);

    const passedBetter = draftPickVerdict(
      logPick({ pickedCards: [{ cardId: 3 }], packCards: [{ cardId: 1 }, { cardId: 2 }, { cardId: 3 }, { cardId: 4 }] }),
      ratingOf,
      0.56,
    );
    expect(passedBetter.rank).toBe(3);
    expect(passedBetter.ratedCount).toBe(3);
    expect(passedBetter.bestPassed?.card.cardId).toBe(2);
    expect(passedBetter.bestPassed?.gihWinRate).toBe(0.595);
  });

  test("counts a duplicate copy left in the pack as a passed card", () => {
    const verdict = draftPickVerdict(
      logPick({ pickedCards: [{ cardId: 3 }], packCards: [{ cardId: 3 }, { cardId: 3 }] }),
      ratingOf,
      null,
    );
    expect(verdict.rank).toBe(1);
    expect(verdict.ratedCount).toBe(2);
    expect(verdict.delta).toBeNull();
  });

  test("flags picks taken well after or before their ATA", () => {
    expect(draftPickVerdict(logPick({ displayPick: 5 }), ratingOf, 0.56).timing).toBe("late");
    expect(draftPickVerdict(logPick({ displayPick: 4 }), ratingOf, 0.56).timing).toBeNull();
    expect(
      draftPickVerdict(logPick({ displayPick: 1, pickedCards: [{ cardId: 4 }] }), ratingOf, 0.56).timing,
    ).toBe("early");
  });

  test("leaves unrated or unrecorded picks unranked", () => {
    const unrated = draftPickVerdict(logPick({ pickedCards: [{ cardId: 4 }] }), ratingOf, 0.56);
    expect(unrated.rank).toBeNull();
    expect(unrated.delta).toBeNull();

    const noPack = draftPickVerdict(logPick({ packCards: [] }), ratingOf, 0.56);
    expect(noPack.rank).toBeNull();
    expect(noPack.gihWinRate).toBe(0.575);
  });

  test("judges a multi-card pick by its best rated card", () => {
    const verdict = draftPickVerdict(
      logPick({ pickedCards: [{ cardId: 4 }, { cardId: 3 }, { cardId: 1 }], packCards: [{ cardId: 1 }, { cardId: 3 }, { cardId: 4 }, { cardId: 2 }] }),
      ratingOf,
      0.56,
    );
    expect(verdict.cardId).toBe(1);
    expect(verdict.rank).toBe(2);
    expect(verdict.bestPassed?.card.cardId).toBe(2);
  });

  test("summarizes deltas, best picks and late picks", () => {
    const verdicts = [
      draftPickVerdict(logPick({}), ratingOf, 0.56),
      draftPickVerdict(logPick({ displayPick: 7, pickedCards: [{ cardId: 3 }], packCards: [{ cardId: 1 }, { cardId: 3 }] }), ratingOf, 0.56),
      draftPickVerdict(logPick({ pickedCards: [{ cardId: 4 }] }), ratingOf, 0.56),
    ];
    const summary = summarizeDraftPickVerdicts(verdicts);
    expect(summary.averageDelta).toBeCloseTo((0.015 - 0.003) / 2, 6);
    expect(summary.bestCount).toBe(1);
    expect(summary.rankedCount).toBe(2);
    expect(summary.lateCount).toBe(1);
    expect(summarizeDraftPickVerdicts([]).averageDelta).toBeNull();
  });
});
