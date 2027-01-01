import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocation } from "react-router-dom";
import { createColumnHelper, flexRender, getCoreRowModel, useReactTable, type Row } from "@tanstack/react-table";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";

import { parseEventName } from "../lib/events";
import { formatCompactDateTime, formatDuration, formatGameFormat } from "../lib/format";
import { formatRecord, tallyRecord, type MatchRecord } from "../lib/matchListSummary";
import type { Match } from "../lib/types";
import type { SetLookup } from "../lib/useEventSets";
import { useRowLink } from "../lib/useRowLink";
import { ContextualLink, useBreadcrumbNavigationState } from "./Breadcrumbs";
import { EventLabel } from "./EventLabel";
import { DeckColorIdentity, MatchDeckColors } from "./MatchDeckColors";
import { MatchTagsControl } from "./MatchTags";
import { ResultPill } from "./ResultPill";
import { SaveMatchButton } from "./SaveMatchButton";

const columnHelper = createColumnHelper<Match>();

const NO_DECK_LABEL = "No deck";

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

export function matchDeckLabel(match: Match): string {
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

const SAVED_COLUMN_SIZE = 36;
const SAVED_COLUMN_WIDTH = "2.6rem";

// Columns whose value is constant within a group; the group header carries
// them instead, so grouped rows stay one line tall.
const GROUPED_HIDDEN_COLUMNS = { eventName: false, format: false, bestOf: false, deckName: false };

// One deck's matches: the page around the table already names the deck and its
// format, and the event implies best-of.
const SINGLE_DECK_HIDDEN_COLUMNS = { format: false, bestOf: false, deckName: false };
// Fits the date on one line at the table's minimum width, beside the event.
const SINGLE_DECK_COLUMN_SIZES = { startedAt: 175, eventName: 190, tags: 150, deckColors: 125 };
const NO_OVERRIDES = {};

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

/**
 * Where the table was left, by history entry, so Back returns there. The table
 * scrolls itself, so the layout's scroll restoration doesn't cover it. Measured
 * row heights are kept too: estimates would put other rows at the same offset.
 */
const tablePositions = new Map<string, { offset: number; rows: VirtualItem[] }>();

function cellWidthStyle(size: number, columnId?: string): CSSProperties {
  // The star column keeps a fixed width so it doesn't grow with the table.
  if (columnId === "saved") return { flex: `0 0 ${SAVED_COLUMN_WIDTH}` };
  // flex-grow proportional to the column's size, flex-basis 0 → columns fill
  // the container while staying aligned between header and body.
  return { flexGrow: size, flexBasis: 0 };
}

function MatchTableRow({
  row,
  virtualIndex,
  start,
  measureRef,
}: {
  row: Row<Match>;
  virtualIndex: number;
  start: number;
  measureRef: (element: HTMLTableRowElement | null) => void;
}) {
  const href = `/matches/${row.original.id}`;
  const { className, ...rowLink } = useRowLink(href, useBreadcrumbNavigationState(href));
  return (
    <tr
      {...rowLink}
      data-index={virtualIndex}
      ref={measureRef}
      className={`${className} match-virtual-row`}
      style={{ transform: `translateY(${start}px)` }}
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

/**
 * The match list: rows open their match, stars and tags edit in place, and the
 * table scrolls itself, so its container has to bound its height.
 */
export function MatchTable({
  matches,
  setLookup,
  groupByEvent = false,
  singleDeck = false,
}: {
  /** Newest first. */
  matches: Match[];
  setLookup: SetLookup;
  /** Gathers each run of one event and deck under a header row. */
  groupByEvent?: boolean;
  /** Every match is with the same deck, so the columns describing it are left out. */
  singleDeck?: boolean;
}) {
  const { key: locationKey } = useLocation();
  // A group header or the page itself shows the player's own colors.
  const opponentColorsOnly = groupByEvent || singleDeck;
  const columnVisibility = groupByEvent
    ? GROUPED_HIDDEN_COLUMNS
    : singleDeck
      ? SINGLE_DECK_HIDDEN_COLUMNS
      : NO_OVERRIDES;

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
        cell: (info) => <span>{info.getValue() || "Unknown"}</span>,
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
        header: () => (opponentColorsOnly ? "Opp. colors" : "Colors"),
        size: 190,
        cell: (info) =>
          opponentColorsOnly ? (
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
    [setLookup, opponentColorsOnly],
  );

  const table = useReactTable({
    data: matches,
    columns,
    state: { columnVisibility, columnSizing: singleDeck ? SINGLE_DECK_COLUMN_SIZES : NO_OVERRIDES },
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
  // A layout effect cleans up before the table leaves the DOM, so it can read the
  // position itself. WebKit can navigate before it sends the last scroll event,
  // which is what the virtualizer goes by.
  useLayoutEffect(
    () => () => {
      // No rows yet: keep what was saved before.
      if (rowVirtualizer.options.count === 0 || rowVirtualizer.scrollOffset === null) return;
      tablePositions.set(locationKeyRef.current, {
        offset: scrollRef.current?.scrollTop ?? rowVirtualizer.scrollOffset,
        rows: rowVirtualizer.takeSnapshot(),
      });
    },
    [rowVirtualizer],
  );

  const virtualItems = rowVirtualizer.getVirtualItems();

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
              : (
                <MatchTableRow
                  key={virtualRow.key}
                  row={virtualRow.row}
                  virtualIndex={virtualItem.index}
                  start={virtualItem.start}
                  measureRef={rowVirtualizer.measureElement}
                />
              );
          })}
        </tbody>
      </table>
    </div>
  );
}
