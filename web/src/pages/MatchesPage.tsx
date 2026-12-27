import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable, type Row } from "@tanstack/react-table";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";

import { LoadingMessage } from "../components/LoadingMessage";
import { ContextualLink } from "../components/Breadcrumbs";
import { DateRangePicker } from "../components/DateRangePicker";
import { EventLabel } from "../components/EventLabel";
import { DeckColorIdentity, MatchDeckColors } from "../components/MatchDeckColors";
import { ManaSymbol } from "../components/ManaSymbol";
import { MatchTagsControl } from "../components/MatchTags";
import { ResultPill } from "../components/ResultPill";
import { Select, withAllOption, type SelectOption } from "../components/Select";
import { SaveMatchButton, StarIcon } from "../components/SaveMatchButton";
import { QueryErrorState } from "../components/ErrorState";
import { PageHeader } from "../components/PageHeader";
import { api } from "../lib/api";
import { countByDay } from "../lib/dateRange";
import { useQueryError } from "../lib/useQueryError";
import { eventCategory, parseEventName } from "../lib/events";
import { formatCompactDateTime, formatDuration, formatGameFormat } from "../lib/format";
import {
  formatRecord,
  matchListSummary,
  tallyRecord,
  type MatchRecord,
} from "../lib/matchListSummary";
import type { Match } from "../lib/types";
import { useEventSets, type SetLookup } from "../lib/useEventSets";

const columnHelper = createColumnHelper<Match>();
const ROW_INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, summary, [role='button'], [role='link']";

const FILTER_COLORS = ["W", "U", "B", "R", "G"] as const;

const NO_DECK_LABEL = "No deck";

type MatchFilters = {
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

const RESULT_OPTIONS: SelectOption[] = [
  { value: "", label: "All results" },
  { value: "win", label: "Win", dividerBefore: true },
  { value: "loss", label: "Loss" },
  { value: "unknown", label: "Unknown" },
];

const EMPTY_FILTERS: MatchFilters = {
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

// The date range lives in the URL (?from=YYYY-MM-DD&to=YYYY-MM-DD) so other
// pages, such as the Overview activity graph, can link to a filtered list.
const DATE_PARAM_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function dateParam(params: URLSearchParams, key: string): string {
  const value = params.get(key) ?? "";
  return DATE_PARAM_PATTERN.test(value) ? value : "";
}

function formatBestOf(value?: Match["bestOf"]): string {
  if (value === "bo3") return "Bo3";
  if (value === "bo1") return "Bo1";
  return "-";
}

function formatPlayDraw(value?: Match["playDraw"]): string {
  if (value === "play") return "Play";
  if (value === "draw") return "Draw";
  return "-";
}

function targetIsInteractive(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const interactiveTarget = target.closest(ROW_INTERACTIVE_SELECTOR);
  return interactiveTarget != null && interactiveTarget !== currentTarget;
}

function matchDeckLabel(match: Match): string {
  return match.deckName || (match.deckId ? `Deck ${match.deckId}` : NO_DECK_LABEL);
}

function isLimitedMatch(match: Match): boolean {
  return /draft|sealed|limited/i.test(`${match.format} ${match.eventName}`);
}

function matchFormatLabel(match: Match, setLookup: SetLookup): string {
  const fallback = formatGameFormat(match.format);
  if (!isLimitedMatch(match)) return fallback;

  const setCode = parseEventName(match.eventName).setCode;
  return setLookup(setCode)?.name ?? setCode ?? fallback;
}

function normalizedDeckColors(match: Match): string[] {
  if (!match.deckColorsKnown || !match.deckColors) return [];
  return match.deckColors.map((color) => color.trim().toUpperCase());
}

function matchStartedTime(match: Match): number {
  const time = Date.parse(match.startedAt);
  return Number.isFinite(time) ? time : 0;
}

function hasActiveFilters(filters: MatchFilters): boolean {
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

// Columns whose value is constant within a group; the group header carries
// them instead, so grouped rows stay one line tall.
const SAVED_COLUMN_SIZE = 36;
const SAVED_COLUMN_WIDTH = "2.6rem";

const GROUPED_HIDDEN_COLUMNS = { eventName: false, format: false, bestOf: false, deckName: false };

// Cap on the win/loss pips in a group header (the most recent results).
const MAX_GROUP_PIPS = 24;

/**
 * Groups rows by consecutive event + deck + best-of (the list is sorted
 * newest-first, so a run reads as one session). Keying on the deck splits
 * back-to-back draft runs of the same event and lets the header name the deck.
 */
function groupRowsByEvent(rows: Row<Match>[]): { eventName: string; rows: Row<Match>[] }[] {
  const groups: { eventName: string; groupKey: string; rows: Row<Match>[] }[] = [];
  for (const row of rows) {
    const eventName = row.original.eventName || "Unknown event";
    const groupKey = [eventName, row.original.deckId ?? matchDeckLabel(row.original), row.original.bestOf ?? ""].join("|");
    const lastGroup = groups[groups.length - 1];
    if (lastGroup && lastGroup.groupKey === groupKey) {
      lastGroup.rows.push(row);
    } else {
      groups.push({ eventName, groupKey, rows: [row] });
    }
  }
  return groups;
}

type VirtualRow =
  | {
      kind: "group";
      key: string;
      eventName: string;
      record: MatchRecord;
      count: number;
      /** Newest match of the run; the header reads the shared deck/format off it. */
      lead: Match;
      /** Results oldest to newest, capped to the most recent MAX_GROUP_PIPS. */
      results: Match["result"][];
    }
  | { kind: "match"; key: string; row: Row<Match> };

/**
 * Flattens the (optionally grouped) table rows into a single list so the whole
 * thing — group headers included — can be driven by one virtualizer.
 */
function buildVirtualRows(rows: Row<Match>[], groupByEvent: boolean): VirtualRow[] {
  if (!groupByEvent) {
    return rows.map((row) => ({ kind: "match", key: row.id, row }));
  }

  const out: VirtualRow[] = [];
  for (const group of groupRowsByEvent(rows)) {
    out.push({
      kind: "group",
      key: `group:${group.eventName}:${group.rows[0]?.id ?? ""}`,
      eventName: group.eventName,
      record: tallyRecord(group.rows.map((row) => row.original)),
      count: group.rows.length,
      lead: group.rows[0].original,
      results: group.rows
        .slice(0, MAX_GROUP_PIPS)
        .map((row) => row.original.result)
        .reverse(),
    });
    for (const row of group.rows) {
      out.push({ kind: "match", key: row.id, row });
    }
  }
  return out;
}

// Estimated heights drive the virtualizer's initial scrollbar; exact heights
// are measured per-row once rendered, so wrapping rows stay correct.
const ESTIMATED_MATCH_ROW_HEIGHT = 42;

// Mirrors the server's matchListMaxLimit: the page filters, groups, and tallies
// the whole corpus client-side, so it asks for all of it. The server clamps.
const MATCH_FETCH_LIMIT = 20000;

/**
 * Where the table was left, by history entry, so Back returns there. The table
 * scrolls itself, so the layout's scroll restoration doesn't cover it. Measured
 * row heights are kept too: estimates would put other rows at the same offset.
 */
const tablePositions = new Map<string, { offset: number; rows: VirtualItem[] }>();

export function MatchesPage() {
  const navigate = useNavigate();
  const { key: locationKey } = useLocation();
  const pageQuery = useQuery({
    queryKey: ["matches"],
    queryFn: () => api.matches(MATCH_FETCH_LIMIT),
  });
  const { data, isLoading } = pageQuery;
  const pageError = useQueryError(pageQuery);

  const [searchParams, setSearchParams] = useSearchParams();
  const [localFilters, setFilters] = useState<MatchFilters>(EMPTY_FILTERS);
  const dateFrom = dateParam(searchParams, "from");
  const dateTo = dateParam(searchParams, "to");
  const filters = useMemo(
    () => ({ ...localFilters, dateFrom, dateTo }),
    [localFilters, dateFrom, dateTo],
  );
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
        applyFilters(matches, { ...localFilters, dateFrom: "", dateTo: "" }).map((match) => match.startedAt),
      ),
    [matches, localFilters],
  );
  const filteredRecord = useMemo(() => tallyRecord(filtered), [filtered]);

  function setDateRange(range: { dateFrom?: string; dateTo?: string }) {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of [["from", range.dateFrom], ["to", range.dateTo]] as const) {
          if (value === undefined) continue;
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true },
    );
  }

  function updateFilters(patch: Partial<MatchFilters>) {
    const { dateFrom: nextFrom, dateTo: nextTo, ...rest } = patch;
    if (nextFrom !== undefined || nextTo !== undefined) setDateRange({ dateFrom: nextFrom, dateTo: nextTo });
    setFilters((current) => ({ ...current, ...rest }));
  }

  function clearFilters() {
    setFilters(EMPTY_FILTERS);
    setDateRange({ dateFrom: "", dateTo: "" });
  }

  function addTagFilter(tag: string) {
    if (!tag) return;
    setFilters((current) =>
      current.tags.includes(tag) ? current : { ...current, tags: [...current.tags, tag] },
    );
  }

  function removeTagFilter(tag: string) {
    setFilters((current) => ({ ...current, tags: current.tags.filter((value) => value !== tag) }));
  }

  function toggleColor(color: string) {
    setFilters((current) => ({
      ...current,
      colors: current.colors.includes(color)
        ? current.colors.filter((value) => value !== color)
        : [...current.colors, color],
    }));
  }

  const columns = useMemo(
    () => [
      columnHelper.display({
        id: "saved",
        header: () => <span className="visually-hidden">Saved</span>,
        size: SAVED_COLUMN_SIZE,
        cell: (info) => (
          <SaveMatchButton matchId={info.row.original.id} saved={info.row.original.saved ?? false} />
        ),
      }),
      columnHelper.accessor("startedAt", {
        header: "Started",
        size: 150,
        cell: (info) => formatCompactDateTime(info.getValue()),
      }),
      columnHelper.accessor("eventName", {
        header: "Event",
        size: 170,
        cell: (info) => <EventLabel eventName={info.getValue()} lookup={setLookup} />,
      }),
      columnHelper.accessor("format", {
        header: "Format",
        size: 110,
        cell: (info) => matchFormatLabel(info.row.original, setLookup),
      }),
      columnHelper.accessor("bestOf", {
        header: "Best Of",
        size: 70,
        cell: (info) => formatBestOf(info.getValue()),
      }),
      columnHelper.accessor("playDraw", {
        header: "G1",
        size: 60,
        cell: (info) => formatPlayDraw(info.getValue()),
      }),
      columnHelper.accessor("opponent", {
        header: "Opponent",
        size: 160,
        cell: (info) => info.getValue() || "Unknown",
      }),
      columnHelper.accessor("result", {
        header: "Result",
        size: 90,
        cell: (info) => <ResultPill result={info.getValue()} />,
      }),
      columnHelper.accessor("turnCount", {
        header: "Turns",
        size: 60,
        cell: (info) => info.getValue() ?? "-",
      }),
      columnHelper.accessor("secondsCount", {
        header: "Duration",
        size: 95,
        cell: (info) => formatDuration(info.getValue()),
      }),
      columnHelper.accessor("deckName", {
        header: "Deck",
        size: 150,
        cell: (info) => {
          const deckId = info.row.original.deckId;
          const deckName = info.getValue();
          const label = deckName || (deckId ? `Deck ${deckId}` : "-");
          if (!deckId) return label;
          return (
            <ContextualLink className="text-link text-link--name" to={`/decks/${deckId}`}>
              {label}
            </ContextualLink>
          );
        },
      }),
      columnHelper.display({
        id: "tags",
        header: "Tags",
        size: 200,
        cell: (info) => (
          <MatchTagsControl
            matchId={info.row.original.id}
            tags={info.row.original.tags ?? []}
            maxVisible={2}
            className="is-compact"
          />
        ),
      }),
      columnHelper.display({
        id: "deckColors",
        header: () => (groupByEvent ? "Opp. colors" : "Colors"),
        size: 190,
        cell: (info) =>
          groupByEvent ? (
            <DeckColorIdentity
              colors={info.row.original.opponentDeckColors}
              known={info.row.original.opponentDeckColorsKnown}
            />
          ) : (
          <MatchDeckColors
            className="match-deck-colors-table"
            deckColors={info.row.original.deckColors}
            deckColorsKnown={info.row.original.deckColorsKnown}
            opponentDeckColors={info.row.original.opponentDeckColors}
            opponentDeckColorsKnown={info.row.original.opponentDeckColorsKnown}
          />
          ),
      }),
    ],
    [setLookup, groupByEvent],
  );

  const table = useReactTable({
    data: filtered,
    columns,
    state: { columnVisibility: groupByEvent ? GROUPED_HIDDEN_COLUMNS : {} },
    getCoreRowModel: getCoreRowModel(),
    // Key rows by match so filtering or a refetch never remounts another
    // match's row (and closes its open tag editor).
    getRowId: (match) => String(match.id),
  });

  const rows = table.getRowModel().rows;
  const virtualRows = useMemo(() => buildVirtualRows(rows, groupByEvent), [rows, groupByEvent]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const [restored] = useState(() => tablePositions.get(locationKey));
  const rowVirtualizer = useVirtualizer({
    count: virtualRows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_MATCH_ROW_HEIGHT,
    overscan: 12,
    getItemKey: (index) => virtualRows[index].key,
    initialOffset: restored?.offset,
    initialMeasurementsCache: restored?.rows,
  });

  // Filters replace the history entry, so save under the key current on leaving.
  const locationKeyRef = useRef(locationKey);
  locationKeyRef.current = locationKey;
  useEffect(
    () => () => {
      // No rows yet: keep what was saved before.
      if (rowVirtualizer.options.count === 0 || rowVirtualizer.scrollOffset === null) return;
      tablePositions.set(locationKeyRef.current, {
        offset: rowVirtualizer.scrollOffset,
        rows: rowVirtualizer.takeSnapshot(),
      });
    },
    [rowVirtualizer],
  );

  function openMatchDetails(matchId: Match["id"], newTab = false) {
    const href = `/matches/${matchId}`;
    if (newTab) {
      window.open(href, "_blank", "noopener,noreferrer");
      return;
    }
    navigate(href);
  }

  function handleRowClick(event: MouseEvent<HTMLTableRowElement>, matchId: Match["id"]) {
    if (event.defaultPrevented || targetIsInteractive(event.target, event.currentTarget)) return;
    openMatchDetails(matchId, event.metaKey || event.ctrlKey);
  }

  function handleRowAuxClick(event: MouseEvent<HTMLTableRowElement>, matchId: Match["id"]) {
    if (
      event.defaultPrevented ||
      targetIsInteractive(event.target, event.currentTarget) ||
      event.button !== 1
    ) {
      return;
    }
    openMatchDetails(matchId, true);
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLTableRowElement>, matchId: Match["id"]) {
    if (event.defaultPrevented || targetIsInteractive(event.target, event.currentTarget)) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    openMatchDetails(matchId);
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

  const filtersActive = hasActiveFilters(filters);
  const summary = matchListSummary({
    shown: filtered.length,
    fetched: matches.length,
    total: totalMatches,
    filtersActive,
    record: filteredRecord,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  function cellWidthStyle(size: number, columnId?: string): CSSProperties {
    // The star column keeps a fixed width so it doesn't grow with the table.
    if (columnId === "saved") return { flex: `0 0 ${SAVED_COLUMN_WIDTH}` };
    // flex-grow proportional to the column's size, flex-basis 0 → columns fill
    // the container while staying aligned between header and body.
    return { flexGrow: size, flexBasis: 0 };
  }

  function renderMatchRow(virtualRow: VirtualRow & { kind: "match" }, virtualIndex: number, start: number) {
    const row = virtualRow.row;
    return (
      <tr
        key={virtualRow.key}
        data-index={virtualIndex}
        ref={rowVirtualizer.measureElement}
        className="data-table-row-link match-virtual-row"
        style={{ transform: `translateY(${start}px)` }}
        onClick={(event) => handleRowClick(event, row.original.id)}
        onAuxClick={(event) => handleRowAuxClick(event, row.original.id)}
        onKeyDown={(event) => handleRowKeyDown(event, row.original.id)}
        role="link"
        tabIndex={0}
      >
        {row.getVisibleCells().map((cell) => (
          <td
            key={cell.id}
            className={cell.column.id === "saved" ? "match-saved-cell" : undefined}
            style={cellWidthStyle(cell.column.getSize(), cell.column.id)}
          >
            {flexRender(cell.column.columnDef.cell, cell.getContext())}
          </td>
        ))}
      </tr>
    );
  }

  function renderGroupRow(virtualRow: VirtualRow & { kind: "group" }, virtualIndex: number, start: number) {
    return (
      <tr
        key={virtualRow.key}
        data-index={virtualIndex}
        ref={rowVirtualizer.measureElement}
        className="match-group-row match-virtual-row"
        style={{ transform: `translateY(${start}px)` }}
      >
        <td className="match-group-cell">
          <span className="match-group-name">
            <EventLabel eventName={virtualRow.eventName} lookup={setLookup} />
          </span>
          <span className="match-group-meta">
            {isLimitedMatch(virtualRow.lead) ? null : (
              <span>{matchFormatLabel(virtualRow.lead, setLookup)}</span>
            )}
            {virtualRow.lead.bestOf ? <span>{formatBestOf(virtualRow.lead.bestOf)}</span> : null}
            {virtualRow.lead.deckId ? (
              <ContextualLink className="text-link text-link--name" to={`/decks/${virtualRow.lead.deckId}`}>
                {matchDeckLabel(virtualRow.lead)}
              </ContextualLink>
            ) : (
              <span>{matchDeckLabel(virtualRow.lead)}</span>
            )}
            {virtualRow.lead.deckColorsKnown ? (
              <DeckColorIdentity colors={virtualRow.lead.deckColors} known />
            ) : null}
          </span>
          <span className="match-group-tally">
            <span className="match-group-pips" aria-hidden="true">
              {virtualRow.results.map((result, index) => (
                <span key={index} className={`match-group-pip is-${result}`} />
              ))}
            </span>
            <span className="match-group-record">
              {formatRecord(virtualRow.record)}
              {virtualRow.record.unknown > 0 ? ` (+${virtualRow.record.unknown}?)` : ""}
            </span>
            <span className="match-group-count">
              {virtualRow.count} {virtualRow.count === 1 ? "match" : "matches"}
            </span>
          </span>
        </td>
      </tr>
    );
  }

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
            {FILTER_COLORS.map((color) => (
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

      {virtualRows.length === 0 ? (
        <div className="table-wrap match-table-empty">
          <span className="match-filter-empty">No matches found for the current filters.</span>
        </div>
      ) : (
        <div className="table-wrap match-table-scroll" ref={scrollRef}>
          <table className="data-table is-virtual">
            <thead>
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map((header) => (
                    <th
                      key={header.id}
                      className={header.column.id === "saved" ? "match-saved-cell" : undefined}
                      style={cellWidthStyle(header.getSize(), header.column.id)}
                    >
                      {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody style={{ height: rowVirtualizer.getTotalSize() }}>
              {virtualItems.map((virtualItem) => {
                const virtualRow = virtualRows[virtualItem.index];
                return virtualRow.kind === "group"
                  ? renderGroupRow(virtualRow, virtualItem.index, virtualItem.start)
                  : renderMatchRow(virtualRow, virtualItem.index, virtualItem.start);
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
    </div>
  );
}
