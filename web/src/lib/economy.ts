import { parseEventName } from "./events";
import type { EventRunEconomy } from "./types";

const integerFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

export function formatEconomyDelta(value: number): string {
  if (value === 0) return "—";
  return `${value > 0 ? "+" : "−"}${integerFormatter.format(Math.abs(value))}`;
}

export function humanizeInventoryKey(value: string): string {
  const known: Record<string, string> = {
    PlayInToken: "Play-In token",
    Token_JumpIn: "Jump In token",
  };
  if (known[value]) return known[value];
  const battlePassOrb = value.match(/^BattlePass_([^_]+)_Orb$/i);
  if (battlePassOrb) return `${battlePassOrb[1].toUpperCase()} mastery orb`;
  return value
    .replace(/^Token_/, "")
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function eventEntryLabel(run: EventRunEconomy): string {
  if (run.entryGold < 0) return `${formatEconomyDelta(run.entryGold)} gold`;
  if (run.entryGems < 0) return `${formatEconomyDelta(run.entryGems)} gems`;
  const type = run.entryCurrencyType;
  if (!type || type === "None") return "Free";
  if (run.entryCurrencyPaid != null && run.entryCurrencyPaid > 1) {
    return `${integerFormatter.format(run.entryCurrencyPaid)} × ${humanizeInventoryKey(type)}`;
  }
  return humanizeInventoryKey(type);
}

export type NetGemsSummary = {
  /** "+300", "−650", "±0", or "—" when the net is unknown. */
  value: string;
  tone: "positive" | "negative" | "neutral" | "unknown";
  /** What the net is made of, e.g. "1,500 gems entry · winnings not captured". */
  detail: string;
};

/**
 * Net gems for one event run. Without captured rewards the net is unknown,
 * not the negative entry cost: showing −1,500 there would read as a loss.
 */
export function netGemsSummary(run: EventRunEconomy | null | undefined): NetGemsSummary {
  if (!run) return { value: "—", tone: "unknown", detail: "No economy data" };
  const entry = `${eventEntryLabel(run).replace(/^[−+]/, "")} entry`;
  if (run.linkConfidence === "none") {
    return { value: "—", tone: "unknown", detail: `${entry} · winnings not captured` };
  }
  const reward = eventRewardLabel(run);
  const won = reward === "—" ? "no rewards" : `${reward.replace(/\+/g, "")} won`;
  const net = run.netGems;
  return {
    value: net === 0 ? "±0" : formatEconomyDelta(net),
    tone: net > 0 ? "positive" : net < 0 ? "negative" : "neutral",
    detail: `${entry} · ${won}`,
  };
}

export function eventRewardLabel(run: EventRunEconomy): string {
  const parts: string[] = [];
  if (run.rewardGold !== 0) parts.push(`${formatEconomyDelta(run.rewardGold)} gold`);
  if (run.rewardGems !== 0) parts.push(`${formatEconomyDelta(run.rewardGems)} gems`);
  const packCount = run.rewardBoosters.reduce((sum, booster) => sum + booster.count, 0);
  if (packCount > 0) parts.push(`${integerFormatter.format(packCount)} pack${packCount === 1 ? "" : "s"}`);
  if (run.rewardCards > 0) parts.push(`${integerFormatter.format(run.rewardCards)} cards`);
  if (parts.length === 0) return run.linkConfidence === "none" ? "not captured" : "—";
  return parts.join(" · ");
}

type EventValueGroup = {
  key: string;
  label: string;
  runs: number;
  totalWins: number;
  totalLosses: number;
  netGold: number;
  netGems: number;
  packs: number;
  runsWithRewardData: number;
  runsCoveredEntry: number;
};

export function groupEventRuns(runs: EventRunEconomy[]): EventValueGroup[] {
  const groups = new Map<string, EventValueGroup>();
  for (const run of runs) {
    const parsed = parseEventName(run.eventName);
    // Historical Cube runs all have event type "other" and no expansion.
    // Group by the same category as Drafts, including both Arena aliases.
    const key = parsed.category.endsWith("Cube Draft")
      ? `cube:${parsed.category}`
      : `${run.eventType}:${run.setCode}`;
    let group = groups.get(key);
    if (!group) {
      const kind = parsed.kindLabel === "Unknown event" ? "Event" : parsed.kindLabel;
      group = {
        key,
        label: parsed.setCode ? `${parsed.setCode} ${kind}` : kind,
        runs: 0,
        totalWins: 0,
        totalLosses: 0,
        netGold: 0,
        netGems: 0,
        packs: 0,
        runsWithRewardData: 0,
        runsCoveredEntry: 0,
      };
      groups.set(key, group);
    }
    group.runs += 1;
    group.totalWins += run.wins;
    group.totalLosses += run.losses;
    group.netGold += run.netGold;
    group.netGems += run.netGems;
    group.packs += run.rewardBoosters.reduce((sum, booster) => sum + booster.count, 0);
    if (run.linkConfidence !== "none") {
      group.runsWithRewardData += 1;
      if (run.netGold >= 0 && run.netGems >= 0) group.runsCoveredEntry += 1;
    }
  }
  return [...groups.values()].sort((left, right) => right.runs - left.runs);
}
