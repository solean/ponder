import { describe, expect, test } from "bun:test";

import {
  EMPTY_MATCH_FILTERS,
  hasActiveMatchFilters,
  matchFilterParams,
  parseMatchFilters,
  type MatchFilters,
} from "../src/lib/matchFilters";

describe("match filter URL state", () => {
  test("no filters is a bare URL", () => {
    expect(matchFilterParams(EMPTY_MATCH_FILTERS).toString()).toBe("");
    expect(parseMatchFilters(new URLSearchParams())).toEqual(EMPTY_MATCH_FILTERS);
    expect(hasActiveMatchFilters(EMPTY_MATCH_FILTERS)).toBe(false);
  });

  test("every filter survives a round trip", () => {
    const filters: MatchFilters = {
      opponent: "Río & Sons",
      event: "Premier Draft",
      deck: "Mono-Red + friends",
      result: "loss",
      colors: ["U", "G"],
      dateFrom: "2026-11-01",
      dateTo: "2026-11-30",
      savedOnly: true,
      tags: ["mana screwed", "a,b"],
    };
    const url = matchFilterParams(filters).toString();
    expect(parseMatchFilters(new URLSearchParams(url))).toEqual(filters);
    for (const key of Object.keys(filters) as (keyof MatchFilters)[]) {
      expect(hasActiveMatchFilters({ ...EMPTY_MATCH_FILTERS, [key]: filters[key] })).toBe(true);
    }
  });

  test("colours are written in WUBRG order", () => {
    expect(matchFilterParams({ ...EMPTY_MATCH_FILTERS, colors: ["G", "W"] }).toString()).toBe("colors=WG");
  });

  test("ignores values the page can't show", () => {
    const parsed = parseMatchFilters(new URLSearchParams("result=bogus&colors=xgg&from=yesterday&saved=no&tag=&tag=a&tag=a"));
    expect(parsed).toEqual({ ...EMPTY_MATCH_FILTERS, colors: ["G"], tags: ["a"] });
  });
});
