import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { LoadingMessage } from "../components/LoadingMessage";
import { DateRangePicker } from "../components/DateRangePicker";
import { ManaSymbol } from "../components/ManaSymbol";
import { MatchTable, matchDeckLabel } from "../components/MatchTable";
import { Select, withAllOption, type SelectOption } from "../components/Select";
import { StarIcon } from "../components/SaveMatchButton";
import { QueryErrorState } from "../components/ErrorState";
import { PageHeader } from "../components/PageHeader";
import { api } from "../lib/api";
import { countByDay } from "../lib/dateRange";
import { useQueryError } from "../lib/useQueryError";
import { eventCategory } from "../lib/events";
import {
  EMPTY_MATCH_FILTERS,
  MATCH_FILTER_COLORS,
  hasActiveMatchFilters,
  matchFilterParams,
  parseMatchFilters,
  type MatchFilters,
} from "../lib/matchFilters";
import { matchListSummary, tallyRecord } from "../lib/matchListSummary";
import type { Match } from "../lib/types";
import { useEventSets } from "../lib/useEventSets";

const RESULT_OPTIONS: SelectOption[] = [
  { value: "", label: "All results" },
  { value: "win", label: "Win", dividerBefore: true },
  { value: "loss", label: "Loss" },
  { value: "unknown", label: "Unknown" },
];

function normalizedDeckColors(match: Match): string[] {
  if (!match.deckColorsKnown || !match.deckColors) return [];
  return match.deckColors.map((color) => color.trim().toUpperCase());
}

function matchStartedTime(match: Match): number {
  const time = Date.parse(match.startedAt);
  return Number.isFinite(time) ? time : 0;
}

function applyFilters(matches: Match[], filters: MatchFilters): Match[] {
  const opponentQuery = filters.opponent.trim().toLowerCase();
  const fromTime = filters.dateFrom ? Date.parse(`${filters.dateFrom}T00:00:00`) : Number.NEGATIVE_INFINITY;
  const toTime = filters.dateTo ? Date.parse(`${filters.dateTo}T23:59:59.999`) : Number.POSITIVE_INFINITY;

  return matches.filter((match) => {
    if (filters.savedOnly && !match.saved) return false;
    if (filters.tags.length > 0) {
      const matchTags = match.tags ?? [];
      if (!filters.tags.every((tag) => matchTags.includes(tag))) return false;
    }
    if (opponentQuery && !match.opponent.toLowerCase().includes(opponentQuery)) return false;
    if (filters.event && eventCategory(match.eventName) !== filters.event) return false;
    if (filters.deck && matchDeckLabel(match) !== filters.deck) return false;
    if (filters.result && match.result !== filters.result) return false;
    if (filters.colors.length > 0) {
      const deckColors = normalizedDeckColors(match);
      if (!filters.colors.every((color) => deckColors.includes(color))) return false;
    }
    const startedTime = matchStartedTime(match);
    if (startedTime < fromTime || startedTime > toTime) return false;
    return true;
  });
}

// Mirrors the server's matchListMaxLimit: the page filters, groups, and tallies
// the whole corpus client-side, so it asks for all of it. The server clamps.
const MATCH_FETCH_LIMIT = 20000;

export function MatchesPage() {
  const pageQuery = useQuery({
    queryKey: ["matches"],
    queryFn: () => api.matches(MATCH_FETCH_LIMIT),
  });
  const { data, isLoading } = pageQuery;
  const pageError = useQueryError(pageQuery);

  const [searchParams, setSearchParams] = useSearchParams();
  const filters = useMemo(() => parseMatchFilters(searchParams), [searchParams]);
  const [groupByEvent, setGroupByEvent] = useState(true);

  const matches = useMemo(() => data?.matches ?? [], [data]);
  const totalMatches = data?.total ?? matches.length;
  const { lookup: setLookup } = useEventSets(matches.map((match) => match.eventName));

  const eventOptions = useMemo(
    () => [...new Set(matches.map((match) => eventCategory(match.eventName)))].sort(),
    [matches],
  );
  const deckOptions = useMemo(
    () => [...new Set(matches.map(matchDeckLabel))].sort(),
    [matches],
  );

  const tagOptions = useMemo(
    () => [...new Set(matches.flatMap((match) => match.tags ?? []))].sort(),
    [matches],
  );

  const filtered = useMemo(() => applyFilters(matches, filters), [matches, filters]);
  // What each day holds under the other filters, for the date picker's dots
  // and counts.
  const matchesByDay = useMemo(
    () =>
      countByDay(
        applyFilters(matches, { ...filters, dateFrom: "", dateTo: "" }).map((match) => match.startedAt),
      ),
    [matches, filters],
  );
  const filteredRecord = useMemo(() => tallyRecord(filtered), [filtered]);

  // Replace rather than push, so Back skips individual keystrokes.
  function updateFilters(patch: Partial<MatchFilters>) {
    setSearchParams(matchFilterParams({ ...filters, ...patch }), { replace: true });
  }

  function clearFilters() {
    updateFilters(EMPTY_MATCH_FILTERS);
  }

  function addTagFilter(tag: string) {
    if (tag && !filters.tags.includes(tag)) updateFilters({ tags: [...filters.tags, tag] });
  }

  function removeTagFilter(tag: string) {
    updateFilters({ tags: filters.tags.filter((value) => value !== tag) });
  }

  function toggleColor(color: string) {
    updateFilters({
      colors: filters.colors.includes(color)
        ? filters.colors.filter((value) => value !== color)
        : [...filters.colors, color],
    });
  }

  if (pageError.error) {
    return (
      <div className="stack-lg matches-layout">
        <PageHeader title="Matches" />
        <QueryErrorState view={pageError} size="page" />
      </div>
    );
  }
  if (isLoading) return <LoadingMessage page>Loading matches…</LoadingMessage>;

  const filtersActive = hasActiveMatchFilters(filters);
  const summary = matchListSummary({
    shown: filtered.length,
    fetched: matches.length,
    total: totalMatches,
    filtersActive,
    record: filteredRecord,
  });

  return (
    <div className="stack-lg matches-layout">
      <PageHeader
        title="Matches"
        meta={summary}
        actions={
          <>
          <button
            type="button"
            className={`btn${groupByEvent ? " is-active" : ""}`}
            aria-pressed={groupByEvent}
            onClick={() => setGroupByEvent((current) => !current)}
          >
            Group by Event
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={clearFilters}
            disabled={!filtersActive}
          >
            Clear Filters
          </button>
          </>
        }
      />
      <section className="panel matches-page">
      <div className="match-filter-bar" aria-label="Match filters">
        <label className="match-filter-field match-filter-search">
          <span>Opponent</span>
          <input
            className="settings-input"
            type="search"
            value={filters.opponent}
            onChange={(event) => updateFilters({ opponent: event.target.value })}
            placeholder="Search opponent…"
            spellCheck={false}
          />
        </label>

        <div className="match-filter-field">
          <span id="match-filter-event-label">Event</span>
          <Select
            labelledBy="match-filter-event-label"
            value={filters.event}
            options={withAllOption("All events", eventOptions)}
            onChange={(event) => updateFilters({ event })}
          />
        </div>

        <div className="match-filter-field">
          <span id="match-filter-deck-label">Deck</span>
          <Select
            labelledBy="match-filter-deck-label"
            value={filters.deck}
            options={withAllOption("All decks", deckOptions)}
            onChange={(deck) => updateFilters({ deck })}
          />
        </div>

        <div className="match-filter-field">
          <span id="match-filter-result-label">Result</span>
          <Select
            labelledBy="match-filter-result-label"
            value={filters.result}
            options={RESULT_OPTIONS}
            onChange={(result) => updateFilters({ result })}
          />
        </div>

        <div className="match-filter-field">
          <span>Your Colors</span>
          <div className="match-filter-colors" role="group" aria-label="Filter by deck colors">
            {MATCH_FILTER_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                className={`match-filter-color-chip${filters.colors.includes(color) ? " is-active" : ""}`}
                aria-pressed={filters.colors.includes(color)}
                onClick={() => toggleColor(color)}
              >
                <ManaSymbol token={color} />
              </button>
            ))}
          </div>
        </div>

        <div className="match-filter-field">
          <span>Saved</span>
          <button
            type="button"
            className={`match-filter-color-chip match-filter-saved-chip${filters.savedOnly ? " is-active" : ""}`}
            aria-pressed={filters.savedOnly}
            aria-label="Show saved matches only"
            title="Show saved matches only"
            onClick={() => updateFilters({ savedOnly: !filters.savedOnly })}
          >
            <StarIcon filled={filters.savedOnly} />
          </button>
        </div>

        <div className="match-filter-field">
          <span>Tags</span>
          <div className="match-filter-tags">
            <Select
              ariaLabel="Filter by tag"
              value=""
              disabled={tagOptions.length === filters.tags.length}
              options={[
                { value: "", label: tagOptions.length === 0 ? "No tags yet" : "Any tags" },
                ...tagOptions
                  .filter((tag) => !filters.tags.includes(tag))
                  .map((tag, index) => ({ value: tag, label: tag, dividerBefore: index === 0 })),
              ]}
              onChange={addTagFilter}
            />
            {filters.tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="match-tag-chip is-filter"
                aria-label={`Remove tag filter ${tag}`}
                onClick={() => removeTagFilter(tag)}
              >
                {tag}
                <span aria-hidden="true">×</span>
              </button>
            ))}
          </div>
        </div>

        <div className="match-filter-field">
          <span id="match-filter-date-label">Date</span>
          <DateRangePicker
            labelledBy="match-filter-date-label"
            value={{ from: filters.dateFrom, to: filters.dateTo }}
            dayCounts={matchesByDay}
            onChange={({ from, to }) => updateFilters({ dateFrom: from, dateTo: to })}
          />
        </div>

      </div>

      {filtered.length === 0 ? (
        <div className="table-wrap match-table-empty">
          <span className="match-filter-empty">No matches found for the current filters.</span>
        </div>
      ) : (
        <MatchTable matches={filtered} setLookup={setLookup} groupByEvent={groupByEvent} />
      )}
    </section>
    </div>
  );
}
