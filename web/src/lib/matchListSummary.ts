import type { Match } from "./types";

/**
 * The one-line count/record header above the match table. The page loads the
 * whole history, so `total` is every match and the record covers all shown.
 */

export type MatchRecord = {
  wins: number;
  losses: number;
  unknown: number;
};

export function tallyRecord(matches: Match[]): MatchRecord {
  const record: MatchRecord = { wins: 0, losses: 0, unknown: 0 };
  for (const match of matches) {
    if (match.result === "win") record.wins += 1;
    else if (match.result === "loss") record.losses += 1;
    else record.unknown += 1;
  }
  return record;
}

export function formatRecord(record: MatchRecord): string {
  return `${record.wins}-${record.losses}`;
}

export function formatWinRate(record: MatchRecord): string {
  const decided = record.wins + record.losses;
  if (decided === 0) return "-";
  return `${Math.round((record.wins / decided) * 100)}%`;
}

export function matchListSummary({
  shown,
  total,
  filtersActive,
  record,
}: {
  shown: number;
  total: number;
  filtersActive: boolean;
  record: MatchRecord;
}): string {
  // Agrees with the number right before it.
  const noun = total === 1 ? "match" : "matches";
  const count = total.toLocaleString();
  const scope = filtersActive ? `${shown.toLocaleString()} of ${count} ${noun}` : `${count} ${noun}`;
  return `${scope} • ${formatRecord(record)} (${formatWinRate(record)})`;
}
