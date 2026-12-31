import type { Match, MatchList } from "./types";

/** The most the server returns at once, so nearly every history is one request. */
export const MATCH_PAGE_SIZE = 20000;

/**
 * Loads every match, newest first, a page at a time. The Matches page filters
 * and tallies what this returns, so a missing page would hide matches that
 * exist: if one fails, the whole load does.
 */
export async function fetchMatchHistory(fetchPage: (before?: number) => Promise<MatchList>): Promise<MatchList> {
  const matches: Match[] = [];
  for (;;) {
    const page = await fetchPage(matches[matches.length - 1]?.id);
    // Not push(...page): spreading this many arguments can overflow the stack.
    for (const match of page.matches) matches.push(match);
    // The total can count a match recorded since the first page. It isn't
    // older, so it never arrives here, and an empty page ends the list.
    if (page.matches.length === 0 || matches.length >= page.total) return { matches, total: matches.length };
  }
}
