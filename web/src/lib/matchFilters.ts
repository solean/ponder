// The Matches page's filters. They live in the URL, so they survive opening a
// match and going back, and other pages can link to a filtered list.

export const MATCH_FILTER_COLORS = ["W", "U", "B", "R", "G"] as const;

const RESULTS = ["win", "loss", "unknown"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export type MatchFilters = {
  opponent: string;
  event: string;
  deck: string;
  result: string;
  colors: string[];
  dateFrom: string;
  dateTo: string;
  savedOnly: boolean;
  tags: string[];
};

export const EMPTY_MATCH_FILTERS: MatchFilters = {
  opponent: "",
  event: "",
  deck: "",
  result: "",
  colors: [],
  dateFrom: "",
  dateTo: "",
  savedOnly: false,
  tags: [],
};

export function parseMatchFilters(params: URLSearchParams): MatchFilters {
  const date = (key: string) => {
    const value = params.get(key) ?? "";
    return DATE_PATTERN.test(value) ? value : "";
  };
  const result = params.get("result") ?? "";
  const colors = (params.get("colors") ?? "").toUpperCase();

  return {
    opponent: params.get("opponent") ?? "",
    event: params.get("event") ?? "",
    deck: params.get("deck") ?? "",
    result: RESULTS.includes(result) ? result : "",
    colors: MATCH_FILTER_COLORS.filter((color) => colors.includes(color)),
    dateFrom: date("from"),
    dateTo: date("to"),
    savedOnly: params.get("saved") === "1",
    // One param per tag, because a tag can contain any separator.
    tags: [...new Set(params.getAll("tag").filter(Boolean))],
  };
}

/** Serializes the filters, omitting unset ones so an untouched view has a bare URL. */
export function matchFilterParams(filters: MatchFilters): URLSearchParams {
  const params = new URLSearchParams();
  if (filters.opponent) params.set("opponent", filters.opponent);
  if (filters.event) params.set("event", filters.event);
  if (filters.deck) params.set("deck", filters.deck);
  if (filters.result) params.set("result", filters.result);
  if (filters.colors.length > 0) {
    params.set("colors", MATCH_FILTER_COLORS.filter((color) => filters.colors.includes(color)).join(""));
  }
  if (filters.savedOnly) params.set("saved", "1");
  for (const tag of filters.tags) params.append("tag", tag);
  if (filters.dateFrom) params.set("from", filters.dateFrom);
  if (filters.dateTo) params.set("to", filters.dateTo);
  return params;
}

export function hasActiveMatchFilters(filters: MatchFilters): boolean {
  return (
    filters.opponent.trim() !== "" ||
    filters.event !== "" ||
    filters.deck !== "" ||
    filters.result !== "" ||
    filters.colors.length > 0 ||
    filters.dateFrom !== "" ||
    filters.dateTo !== "" ||
    filters.savedOnly ||
    filters.tags.length > 0
  );
}
