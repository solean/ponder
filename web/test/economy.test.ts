import { describe, expect, test } from "bun:test";

import { eventEntryLabel, eventRewardLabel, groupEventRuns, netGemsSummary } from "../src/lib/economy";
import type { EventRunEconomy } from "../src/lib/types";

function makeRun(overrides: Partial<EventRunEconomy> = {}): EventRunEconomy {
  return {
    id: 12,
    eventName: "PremierDraft_HOB_20260811",
    eventType: "premier_draft",
    setCode: "HOB",
    status: "claimed",
    startedAt: "2026-08-26T21:55:23Z",
    endedAt: "2026-08-26T23:18:57Z",
    wins: 6,
    losses: 3,
    entryCurrencyType: "Gem",
    entryCurrencyPaid: 1500,
    entryGold: 0,
    entryGems: -1500,
    rewardGold: 0,
    rewardGems: 1800,
    rewardBoosters: [{ setCode: "HOB", count: 5 }],
    rewardCards: 0,
    rewardVaultProgress: 0,
    netGold: 0,
    netGems: 300,
    linkConfidence: "inferred",
    ...overrides,
  };
}

describe("event economy labels", () => {
  test("formats draft gem cost and winnings", () => {
    const run = makeRun();
    expect(eventEntryLabel(run)).toBe("−1,500 gems");
    expect(eventRewardLabel(run)).toBe("+1,800 gems · 5 packs");
  });

  test("formats gold entries and mixed currency winnings", () => {
    const run = makeRun({
      entryCurrencyType: "Gold",
      entryCurrencyPaid: 10000,
      entryGold: -10000,
      entryGems: 0,
      rewardGold: 500,
      rewardGems: 250,
      rewardBoosters: [],
    });
    expect(eventEntryLabel(run)).toBe("−10,000 gold");
    expect(eventRewardLabel(run)).toBe("+500 gold · +250 gems");
  });

  test("distinguishes token entries from missing rewards", () => {
    const run = makeRun({
      entryCurrencyType: "DraftToken",
      entryCurrencyPaid: 1,
      entryGems: 0,
      rewardGems: 0,
      rewardBoosters: [],
      linkConfidence: "none",
    });
    expect(eventEntryLabel(run)).toBe("Draft Token");
    expect(eventRewardLabel(run)).toBe("not captured");
  });
});

describe("net gems summary", () => {
  test("signs and explains a captured net", () => {
    expect(netGemsSummary(makeRun())).toEqual({
      value: "+300",
      tone: "positive",
      detail: ["1,500 gems entry", "1,800 gems · 5 packs won"],
    });
    expect(netGemsSummary(makeRun({ rewardGems: 850, netGems: -650, rewardBoosters: [] }))).toMatchObject({
      value: "−650",
      tone: "negative",
    });
    expect(netGemsSummary(makeRun({ rewardGems: 1500, netGems: 0, rewardBoosters: [] })).value).toBe("±0");
  });

  test("leaves the net unknown when winnings were not captured", () => {
    expect(
      netGemsSummary(makeRun({ linkConfidence: "none", rewardGems: 0, rewardBoosters: [], netGems: -1500 })),
    ).toEqual({ value: "—", tone: "unknown", detail: ["1,500 gems entry", "winnings not captured"] });
  });

  test("handles runs without economy data or rewards", () => {
    expect(netGemsSummary(null)).toEqual({ value: "—", tone: "unknown", detail: ["No economy data"] });
    expect(
      netGemsSummary(makeRun({ rewardGems: 0, rewardBoosters: [], netGems: -1500 })).detail,
    ).toEqual(["1,500 gems entry", "no rewards"]);
  });
});

describe("event value groups", () => {
  test("separates legacy Cube formats and unrelated setless events while combining equivalent names", () => {
    const run = (eventName: string, overrides: Partial<EventRunEconomy>) =>
      makeRun({ eventName, eventType: "other", setCode: "", rewardBoosters: [], ...overrides });
    const groups = groupEventRuns([
      run("CubeDraft_Powered_20261215", { wins: 3, losses: 2, netGold: -10000, netGems: 0, linkConfidence: "none" }),
      run("CubeDraft_PowerTraditional", { wins: 3, losses: 0, netGems: 500 }),
      run("CubeDraft_Powered_PickTwo", { wins: 1, losses: 2, netGems: -250 }),
      run("MysteryDraft", { wins: 0, losses: 1, netGems: -100 }),
      run("CubeDraft_Power", { wins: 7, losses: 1, netGems: 300, rewardBoosters: [{ setCode: "FRA", count: 2 }] }),
    ]);
    expect(groups).toHaveLength(4);
    expect(groups[0]).toMatchObject({
      label: "Powered Cube Draft", runs: 2, totalWins: 10, totalLosses: 3,
      netGold: -10000, netGems: 300, packs: 2, runsWithRewardData: 1, runsCoveredEntry: 1,
    });
    expect(groups.slice(1).map((g) => [g.label, g.runs, g.totalWins, g.totalLosses, g.netGems])).toEqual([
      ["Traditional Powered Cube Draft", 1, 3, 0, 500],
      ["Pick Two Powered Cube Draft", 1, 1, 2, -250],
      ["Other Draft", 1, 0, 1, -100],
    ]);
  });

  test("keeps expansion drafts grouped by type and set", () => {
    const groups = groupEventRuns([
      makeRun(), makeRun({ eventName: "PremierDraft_HOB_20261215" }),
      makeRun({ eventName: "PremierDraft_FRA_20260929", setCode: "FRA" }),
      makeRun({ eventName: "QuickDraft_HOB_20260820", eventType: "quick_draft" }),
    ]);
    expect(groups.map((g) => [g.label, g.runs])).toEqual([
      ["HOB Premier Draft", 2], ["FRA Premier Draft", 1], ["HOB Quick Draft", 1],
    ]);
  });
});
