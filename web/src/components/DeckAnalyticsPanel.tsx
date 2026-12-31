import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import { LoadingMessage } from "./LoadingMessage";
import { ContextualLink } from "./Breadcrumbs";
import { CardPreviewName } from "./CardPreviewName";
import { Select } from "./Select";
import { EventLabel } from "./EventLabel";
import { ResultPill } from "./ResultPill";
import { StatusMessage } from "./StatusMessage";
import { QueryErrorState } from "./ErrorState";
import { api } from "../lib/api";
import { useQueryError, type QueryErrorView } from "../lib/useQueryError";
import {
  buildDeckAnalyticsCoveragePresentation,
  coverageSampleLabel,
  type DeckAnalyticsCoverageIssueKey,
  type DeckAnalyticsCoveragePresentation,
} from "../lib/deckAnalyticsCoverage";
import { formatDateTime, pct } from "../lib/format";
import { GAME_LENGTH_CAP, capGameLengths, curveTicks } from "../lib/gameShape";
import { useEventSets } from "../lib/useEventSets";
import type {
  AnalyticsBucket,
  DeckAnalytics,
  DeckAnalyticsCoverage,
  DeckAnalyticsCardFacet,
  DeckAnalyticsGamesParams,
  DeckCardPerformance,
  DeckGameShape,
  DeckTurnCurvePoint,
  DeckVersion,
  RecordAgg,
} from "../lib/types";

/** Below this many known-result games a rate is flagged as a small sample. */
const MIN_SAMPLE_GAMES = 5;
/**
 * Card rows rendered before "Show all". Draft scopes span hundreds of cards and
 * mounting every row blocks the tab switch; the sorted head is what gets read.
 */
const CARD_ROW_LIMIT = 50;
/** How long the games drawer takes to open or close; its CSS transitions fit within this. */
const DRAWER_MS = 320;
/** A rate must clear the baseline by this margin before it is colored. */
const BASELINE_MARGIN = 0.05;

type DrillDown = {
  label: string;
  params: DeckAnalyticsGamesParams;
};

type AnalyticsScope =
  | { kind: "deck"; deckId: number; versionId: number }
  | { kind: "drafts"; set?: string; format?: string };

/** Which parts of the panel to show: everything, or only one side of the card-performance split. */
export type AnalyticsView = "all" | "summary" | "cards";

/** The coverage gaps that affect what each view shows. */
const COVERAGE_KEYS: Record<AnalyticsView, DeckAnalyticsCoverageIssueKey[] | undefined> = {
  all: undefined,
  summary: ["results", "opening-hands", "play-draw", "turn-data"],
  cards: ["results", "opening-hands", "card-data"],
};

type CardSortKey =
  | "name"
  | "seen"
  | "inHand"
  | "opening"
  | "drawn"
  | "played"
  | "notPlayed"
  | "stranded"
  | "mulled"
  | "avgPlayedTurn";

function winRate(record: RecordAgg): number | null {
  return record.games > 0 ? record.wins / record.games : null;
}

function recordLabel(record: RecordAgg): string {
  const base = `${record.wins}–${record.losses}`;
  return record.draws > 0 ? `${base}–${record.draws}` : base;
}

function rateTone(record: RecordAgg, baseline: number | null): string {
  const rate = winRate(record);
  if (rate == null) {
    return "is-empty";
  }
  if (record.games < MIN_SAMPLE_GAMES) {
    return "is-small-sample";
  }
  if (baseline != null && rate >= baseline + BASELINE_MARGIN) {
    return "is-above";
  }
  if (baseline != null && rate <= baseline - BASELINE_MARGIN) {
    return "is-below";
  }
  return "is-neutral";
}

function cardSortValue(card: DeckCardPerformance, key: CardSortKey): number {
  switch (key) {
    case "seen":
      return card.gamesSeen;
    case "inHand":
      return winRate(card.inHand) ?? -1;
    case "opening":
      return winRate(card.openingHand) ?? -1;
    case "drawn":
      return winRate(card.drawn) ?? -1;
    case "played":
      return winRate(card.played) ?? -1;
    case "notPlayed":
      return winRate(card.notPlayed) ?? -1;
    case "stranded":
      return card.endedInHandGames;
    case "mulled":
      return card.mulliganCopies;
    case "avgPlayedTurn":
      return card.avgFirstPlayedTurn ?? Number.POSITIVE_INFINITY;
    default:
      return 0;
  }
}

function StatCell({
  record,
  baseline,
  onDrill,
  drillLabel,
}: {
  record: RecordAgg;
  baseline: number | null;
  onDrill?: () => void;
  drillLabel?: string;
}) {
  const rate = winRate(record);
  const tone = rateTone(record, baseline);
  const body = (
    <>
      <strong>{rate == null ? "—" : pct(rate)}</strong>
      <span>
        {record.wins}/{record.games}
      </span>
    </>
  );
  if (!onDrill || record.games === 0) {
    return <span className={`deck-analytics-stat ${tone}`}>{body}</span>;
  }
  return (
    <button
      type="button"
      className={`deck-analytics-stat is-drillable ${tone}`}
      onClick={onDrill}
      title={drillLabel ? `Show games: ${drillLabel}` : undefined}
    >
      {body}
    </button>
  );
}

function RecordTile({
  label,
  record,
  detail,
  onDrill,
}: {
  label: string;
  record: RecordAgg;
  detail?: string;
  onDrill?: () => void;
}) {
  const rate = winRate(record);
  const inner = (
    <>
      <dt>{label}</dt>
      <dd>
        <strong>{recordLabel(record)}</strong>
        <span>{rate == null ? "no games" : pct(rate)}</span>
        {detail ? <small>{detail}</small> : null}
      </dd>
    </>
  );
  if (!onDrill || record.games === 0) {
    return <div className="deck-analytics-tile">{inner}</div>;
  }
  return (
    <div className="deck-analytics-tile is-drillable" role="button" tabIndex={0}
      onClick={onDrill}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onDrill();
        }
      }}
      title={`Show the games behind ${label.toLowerCase()}`}
    >
      {inner}
    </div>
  );
}

/**
 * Small info button: hovering or focusing it shows which metrics rest on fewer
 * games, plus any help text, and clicking pins it open for touch screens.
 */
function CoverageInfo({
  presentation,
  children,
}: {
  presentation: DeckAnalyticsCoveragePresentation;
  /** Help on reading the numbers, shown under the coverage gaps. */
  children?: ReactNode;
}) {
  const popoverId = useId();
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || pinned;

  return (
    <div
      className="deck-analytics-coverage-info"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setHovered(false);
          setPinned(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setHovered(false);
          setPinned(false);
        }
      }}
    >
      <button
        type="button"
        className="deck-analytics-coverage-info-button"
        aria-label={[presentation.statusLabel, presentation.issueSummary].filter(Boolean).join(": ")}
        aria-expanded={open}
        aria-controls={popoverId}
        onClick={() => setPinned((value) => !value)}
        onFocus={() => setHovered(true)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" />
          <path d="M8 7.2v4" />
          <circle cx="8" cy="4.9" r="0.55" className="is-dot" />
        </svg>
      </button>
      <div id={popoverId} className="deck-analytics-coverage-popover" role="region" aria-label="Metric coverage" hidden={!open}>
        <strong>{presentation.statusLabel}</strong>
        {presentation.issues.length > 0 ? (
          <ul>
            {presentation.issues.map((issue) => (
              <li key={issue.key}>
                <div>
                  <strong>{issue.label}</strong>
                  <span>{issue.available} of {issue.total} games</span>
                </div>
                <p>{issue.impact}</p>
              </li>
            ))}
          </ul>
        ) : null}
        {children}
      </div>
    </div>
  );
}

function CoverageSample({
  available,
  total,
  label,
}: {
  available: number;
  total: number;
  label?: string;
}) {
  const sample = coverageSampleLabel(available, total);
  if (!sample) {
    return null;
  }
  return (
    <span className="deck-analytics-sample">
      {label ? `${label}: ` : "Based on "}
      {sample}
    </span>
  );
}

function BucketTable({
  title,
  buckets,
  formatKey,
  baseline,
  emptyMessage,
  footnote,
  totalGames,
  onDrill,
}: {
  title: string;
  buckets: AnalyticsBucket[];
  formatKey: (key: number) => string;
  baseline: number | null;
  emptyMessage: string;
  footnote?: string;
  totalGames?: number;
  onDrill?: (bucket: AnalyticsBucket) => void;
}) {
  const coveredGames = buckets.reduce(
    (total, bucket) => total + bucket.record.games + bucket.unknownResults,
    0,
  );
  const sample = totalGames == null ? undefined : coverageSampleLabel(coveredGames, totalGames);
  return (
    <article className="deck-analytics-bucket-card">
      <div className="deck-analytics-bucket-head">
        <h4>{title}</h4>
        {sample ? <span className="deck-analytics-sample">Based on {sample}</span> : null}
      </div>
      {buckets.length === 0 ? (
        <p className="deck-analytics-empty">{emptyMessage}</p>
      ) : (
        <table className="deck-analytics-bucket-table">
          <thead>
            <tr>
              <th scope="col">{title === "Mulligans" ? "Taken" : "Count"}</th>
              <th scope="col">Games</th>
              <th scope="col">Record</th>
              <th scope="col">Win rate</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((bucket) => {
              return (
                <tr key={bucket.key}>
                  <th scope="row">{formatKey(bucket.key)}</th>
                  <td>
                    {bucket.record.games + bucket.unknownResults}
                    {bucket.unknownResults > 0 ? <small> ({bucket.unknownResults} unknown)</small> : null}
                  </td>
                  <td>{recordLabel(bucket.record)}</td>
                  <td>
                    <StatCell
                      record={bucket.record}
                      baseline={baseline}
                      onDrill={onDrill ? () => onDrill(bucket) : undefined}
                      drillLabel={`${title.toLowerCase()} ${formatKey(bucket.key)}`}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {footnote ? <p className="deck-analytics-footnote">{footnote}</p> : null}
    </article>
  );
}

const CURVE_LEFT = 24;
const CURVE_RIGHT = 8;
const CURVE_TURN_W = 32;
const CURVE_TOP = 8;
const CURVE_PLOT_H = 150;
const CURVE_AXIS_H = 16;

function formatTick(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/**
 * Win-versus-loss line chart over the deck's per-turn averages, with a
 * gridline per tick. Each turn's tooltip carries its sample sizes; turns few
 * games reached simply have thinner evidence and are not hidden.
 */
function DeckTurnCurveChart({
  curve,
  metric,
  label,
}: {
  curve: DeckTurnCurvePoint[];
  metric: "lands" | "spells";
  label: string;
}) {
  const valueOf = (point: DeckTurnCurvePoint, side: "win" | "loss"): number | undefined => {
    if (metric === "lands") {
      return side === "win" ? point.avgLandsWins : point.avgLandsLosses;
    }
    return side === "win" ? point.avgSpellsWins : point.avgSpellsLosses;
  };
  const ticks = curveTicks(
    Math.max(...curve.flatMap((point) => [valueOf(point, "win") ?? 0, valueOf(point, "loss") ?? 0])),
  );
  const maxValue = ticks[ticks.length - 1];
  const viewW = CURVE_LEFT + curve.length * CURVE_TURN_W + CURVE_RIGHT;
  const viewH = CURVE_TOP + CURVE_PLOT_H + CURVE_AXIS_H;
  const xOf = (turn: number) => CURVE_LEFT + (turn - 0.5) * CURVE_TURN_W;
  const yOf = (value: number) => CURVE_TOP + (1 - value / maxValue) * CURVE_PLOT_H;
  const linePoints = (side: "win" | "loss") =>
    curve
      .filter((point) => valueOf(point, side) != null)
      .map((point) => `${xOf(point.turn).toFixed(1)},${yOf(valueOf(point, side) as number).toFixed(1)}`)
      .join(" ");
  const pointSummary = (point: DeckTurnCurvePoint): string => {
    const win = valueOf(point, "win");
    const loss = valueOf(point, "loss");
    return [
      `Turn ${point.turn}`,
      win != null ? `wins avg ${win.toFixed(1)} (${point.winGames} games)` : "no wins reached this turn",
      loss != null ? `losses avg ${loss.toFixed(1)} (${point.lossGames} games)` : "no losses reached this turn",
    ].join(" · ");
  };

  return (
    <figure className="deck-shape-curve-figure">
      <figcaption>{label}</figcaption>
      <svg
        className="deck-shape-curve"
        viewBox={`0 0 ${viewW} ${viewH}`}
        role="img"
        aria-label={`${label}, wins versus losses by turn`}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              className={tick === 0 ? "deck-shape-curve-axis" : "deck-shape-curve-grid"}
              x1={CURVE_LEFT - 4}
              x2={viewW - CURVE_RIGHT}
              y1={yOf(tick)}
              y2={yOf(tick)}
            />
            <text className="deck-shape-curve-y-label" x={CURVE_LEFT - 7} y={yOf(tick) + 2.8}>
              {formatTick(tick)}
            </text>
          </g>
        ))}
        <polyline className="deck-shape-curve-line is-loss" points={linePoints("loss")} />
        <polyline className="deck-shape-curve-line is-win" points={linePoints("win")} />
        {curve.map((point) => {
          const win = valueOf(point, "win");
          const loss = valueOf(point, "loss");
          return (
            <g key={point.turn} className="deck-shape-curve-turn">
              <title>{pointSummary(point)}</title>
              <rect className="deck-shape-curve-hover" x={xOf(point.turn) - CURVE_TURN_W / 2} y={0} width={CURVE_TURN_W} height={viewH} />
              {loss != null ? <circle className="deck-shape-curve-dot is-loss" cx={xOf(point.turn)} cy={yOf(loss)} r={2.4} /> : null}
              {win != null ? <circle className="deck-shape-curve-dot is-win" cx={xOf(point.turn)} cy={yOf(win)} r={2.4} /> : null}
              <text className="deck-shape-curve-turn-label" x={xOf(point.turn)} y={CURVE_TOP + CURVE_PLOT_H + 12}>
                {point.turn}
              </text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

function DeckGameShapeSection({
  shape,
  coverage,
  baseline,
  onDrill,
}: {
  shape: DeckGameShape;
  coverage: DeckAnalyticsCoverage;
  baseline: number | null;
  onDrill: (drillDown: DrillDown) => void;
}) {
  const hasCurve = shape.turnCurve.length > 0;
  const gameLengths = useMemo(() => capGameLengths(shape.gameLengths), [shape.gameLengths]);
  if (!hasCurve && gameLengths.length === 0) {
    return null;
  }
  const lengthLabel = (key: number) => (key >= GAME_LENGTH_CAP ? `${GAME_LENGTH_CAP}+ turns` : `${key} turns`);
  return (
    <>
      <div className="deck-analytics-cards-head">
        <div className="deck-analytics-section-title">
          <h4>Game shape</h4>
          <div className="deck-analytics-sample-list">
            <CoverageSample
              available={coverage.gamesWithTurnStats}
              total={coverage.gameCount}
              label="Turn data"
            />
          </div>
        </div>
      </div>
      <dl className="deck-analytics-tiles" aria-label="Game shape summary">
        <div className="deck-analytics-tile">
          <dt>Avg winning turn</dt>
          <dd>
            <strong>{shape.avgWinningTurn != null ? shape.avgWinningTurn.toFixed(1) : "—"}</strong>
            <span>turns</span>
          </dd>
        </div>
        <div className="deck-analytics-tile">
          <dt>Avg losing turn</dt>
          <dd>
            <strong>{shape.avgLosingTurn != null ? shape.avgLosingTurn.toFixed(1) : "—"}</strong>
            <span>turns</span>
          </dd>
        </div>
      </dl>
      <div className={`deck-shape-layout${hasCurve ? "" : " is-table-only"}`}>
        <BucketTable
          title="Game length"
          buckets={gameLengths}
          formatKey={lengthLabel}
          baseline={baseline}
          emptyMessage="No games with a known ending turn yet."
          totalGames={coverage.gameCount}
          onDrill={(bucket) =>
            onDrill(
              bucket.key >= GAME_LENGTH_CAP
                ? { label: `Games lasting ${GAME_LENGTH_CAP}+ turns`, params: { minTurns: GAME_LENGTH_CAP } }
                : { label: `Games ending on turn ${bucket.key}`, params: { turns: bucket.key } },
            )
          }
        />
        {hasCurve ? (
          <article className="deck-analytics-bucket-card deck-shape-curves">
            <div className="deck-shape-curves-head">
              <h4>Turn by turn</h4>
              <span className="deck-shape-legend">
                <span><span className="deck-shape-swatch is-win" /> Wins</span>
                <span><span className="deck-shape-swatch is-loss" /> Losses</span>
              </span>
            </div>
            <DeckTurnCurveChart curve={shape.turnCurve} metric="lands" label="Total lands played" />
            <DeckTurnCurveChart curve={shape.turnCurve} metric="spells" label="Spells cast per turn" />
            <p className="deck-analytics-footnote">
              Averages per turn. Games count only at turns they reached; hover a turn for sample sizes.
            </p>
          </article>
        ) : null}
      </div>
    </>
  );
}

function CardPerformanceHelp({ baseline }: { baseline: number | null }) {
  return (
    <p>
      Win rates are game-scoped and compared against the selection baseline of {baseline == null ? "—" : pct(baseline)}.
      Rates under {MIN_SAMPLE_GAMES} games are dimmed. Click a value to see the games behind it.
    </p>
  );
}

function CardPerformanceSection({
  cards,
  coverage,
  baseline,
  showHead,
  drilledCardId,
  onDrill,
}: {
  cards: DeckCardPerformance[];
  coverage: DeckAnalyticsCoverage;
  baseline: number | null;
  /** False when the panel heading already names the section and its info popover has the help. */
  showHead: boolean;
  /** The card whose games are listed; its row is highlighted. */
  drilledCardId?: number;
  onDrill: (drillDown: DrillDown) => void;
}) {
  const [sortKey, setSortKey] = useState<CardSortKey>("seen");
  const [sortAscending, setSortAscending] = useState(false);
  const [cardQuery, setCardQuery] = useState("");
  const [showAllCards, setShowAllCards] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  // The drawer shrinks the table from below, so scroll along with it to keep
  // the clicked row in view. Afterwards the table scrolls freely again.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (drilledCardId == null || !scroller) {
      return;
    }
    const observer = new ResizeObserver(() => {
      const row = scroller.querySelector("tr.is-drilled");
      if (!row) {
        return;
      }
      const viewBottom = scroller.getBoundingClientRect().top + scroller.clientTop + scroller.clientHeight;
      const hidden = row.getBoundingClientRect().bottom - viewBottom;
      if (hidden > 0) {
        scroller.scrollTop += Math.ceil(hidden);
      }
    });
    observer.observe(scroller);
    const timer = window.setTimeout(() => observer.disconnect(), DRAWER_MS + 100);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [drilledCardId]);

  const sortedCards = useMemo(() => {
    const sorted = [...cards];
    sorted.sort((a, b) => {
      if (sortKey === "name") {
        const byName = (a.cardName ?? "").localeCompare(b.cardName ?? "", undefined, { sensitivity: "base" });
        return sortAscending ? byName : -byName;
      }
      const delta = cardSortValue(a, sortKey) - cardSortValue(b, sortKey);
      if (delta !== 0) {
        return sortAscending ? delta : -delta;
      }
      return b.gamesSeen - a.gamesSeen || a.cardId - b.cardId;
    });
    return sorted;
  }, [cards, sortKey, sortAscending]);

  const visibleCards = useMemo(() => {
    const needle = cardQuery.trim().toLocaleLowerCase();
    if (!needle) {
      return sortedCards;
    }
    return sortedCards.filter((card) => (card.cardName ?? "").toLocaleLowerCase().includes(needle));
  }, [sortedCards, cardQuery]);

  const renderedCards = showAllCards ? visibleCards : visibleCards.slice(0, CARD_ROW_LIMIT);
  const hiddenCardCount = visibleCards.length - renderedCards.length;

  const toggleSort = (key: CardSortKey) => {
    if (key === sortKey) {
      setSortAscending((current) => !current);
      return;
    }
    setSortKey(key);
    setSortAscending(key === "name" || key === "avgPlayedTurn");
  };

  const drillCard = (card: DeckCardPerformance, facet: DeckAnalyticsCardFacet, facetLabel: string) => {
    const name = card.cardName?.trim() || `Card ${card.cardId}`;
    onDrill({
      label: `${name} — ${facetLabel}`,
      params: { card: card.cardId, facet },
    });
  };

  const sortIndicator = (key: CardSortKey) => (sortKey === key ? (sortAscending ? " ↑" : " ↓") : "");
  const headerSort = (key: CardSortKey): "ascending" | "descending" | "none" =>
    sortKey === key ? (sortAscending ? "ascending" : "descending") : "none";

  return (
    <>
      {showHead ? (
        <div className="deck-analytics-cards-head">
          <div className="deck-analytics-section-title">
            <h4>Card performance</h4>
            <CoverageSample
              available={coverage.gamesWithCardStats}
              total={coverage.gameCount}
              label="Card data"
            />
          </div>
          <CardPerformanceHelp baseline={baseline} />
        </div>
      ) : null}
      {sortedCards.length > 0 ? (
        <div className="match-filter-bar deck-analytics-card-filter">
          <label className="match-filter-field match-filter-search">
            <span>Card</span>
            <input
              className="settings-input"
              type="search"
              value={cardQuery}
              onChange={(event) => setCardQuery(event.target.value)}
              placeholder="Search cards…"
              spellCheck={false}
            />
          </label>
          {cardQuery.trim() ? (
            <span className="deck-analytics-sample">
              {visibleCards.length} of {sortedCards.length} cards
            </span>
          ) : null}
        </div>
      ) : null}
      {sortedCards.length === 0 ? (
        <StatusMessage>
          No per-card data yet. It is derived from match replays during maintenance, shortly after launch.
        </StatusMessage>
      ) : visibleCards.length === 0 ? (
        <div className="table-wrap match-table-empty">
          <span className="match-filter-empty">No cards match “{cardQuery.trim()}”.</span>
        </div>
      ) : (
        <div ref={scrollRef} className="table-wrap deck-analytics-card-scroll">
          <table className="data-table deck-analytics-card-table">
            <thead>
              <tr>
                <th aria-sort={headerSort("name")}>
                  <button type="button" onClick={() => toggleSort("name")}>Card{sortIndicator("name")}</button>
                </th>
                <th aria-sort={headerSort("seen")} title="Games where the card was kept, drawn, or played">
                  <button type="button" onClick={() => toggleSort("seen")}>Games{sortIndicator("seen")}</button>
                </th>
                <th aria-sort={headerSort("inHand")} title="Win rate in games where the card was in hand (kept or drawn)">
                  <button type="button" onClick={() => toggleSort("inHand")}>In hand{sortIndicator("inHand")}</button>
                </th>
                <th aria-sort={headerSort("opening")} title="Win rate when in the kept opening hand">
                  <button type="button" onClick={() => toggleSort("opening")}>Opening{sortIndicator("opening")}</button>
                </th>
                <th aria-sort={headerSort("drawn")} title="Win rate when drawn after the opening hand">
                  <button type="button" onClick={() => toggleSort("drawn")}>Drawn{sortIndicator("drawn")}</button>
                </th>
                <th aria-sort={headerSort("played")} title="Win rate when cast or played">
                  <button type="button" onClick={() => toggleSort("played")}>Played{sortIndicator("played")}</button>
                </th>
                <th aria-sort={headerSort("notPlayed")} title="Win rate when in hand but never played">
                  <button type="button" onClick={() => toggleSort("notPlayed")}>Unplayed{sortIndicator("notPlayed")}</button>
                </th>
                <th aria-sort={headerSort("stranded")} title="Games that ended with the card still in hand">
                  <button type="button" onClick={() => toggleSort("stranded")}>Stranded{sortIndicator("stranded")}</button>
                </th>
                <th aria-sort={headerSort("mulled")} title="Copies shuffled back by mulligans">
                  <button type="button" onClick={() => toggleSort("mulled")}>Mulled{sortIndicator("mulled")}</button>
                </th>
                <th aria-sort={headerSort("avgPlayedTurn")} title="Average turn the first copy was played">
                  <button type="button" onClick={() => toggleSort("avgPlayedTurn")}>Avg turn{sortIndicator("avgPlayedTurn")}</button>
                </th>
              </tr>
            </thead>
            <tbody>
              {renderedCards.map((card) => (
                <tr key={card.cardId} className={card.cardId === drilledCardId ? "is-drilled" : undefined}>
                  <td className="deck-analytics-card-name">
                    <CardPreviewName cardId={card.cardId} cardName={card.cardName} />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="deck-analytics-stat is-drillable is-neutral"
                      onClick={() => drillCard(card, "any", "all games")}
                      title="Show every game where this card was kept, drawn, or played"
                    >
                      <strong>{card.gamesSeen}</strong>
                      {card.unknownResultGames > 0 ? <span>{card.unknownResultGames} unk.</span> : null}
                    </button>
                  </td>
                  <td>
                    <StatCell record={card.inHand} baseline={baseline} />
                  </td>
                  <td>
                    <StatCell
                      record={card.openingHand}
                      baseline={baseline}
                      onDrill={() => drillCard(card, "opening", "kept in opening hand")}
                      drillLabel="kept in opening hand"
                    />
                  </td>
                  <td>
                    <StatCell
                      record={card.drawn}
                      baseline={baseline}
                      onDrill={() => drillCard(card, "drawn", "drawn during play")}
                      drillLabel="drawn during play"
                    />
                  </td>
                  <td>
                    <StatCell
                      record={card.played}
                      baseline={baseline}
                      onDrill={() => drillCard(card, "played", "cast or played")}
                      drillLabel="cast or played"
                    />
                  </td>
                  <td>
                    <StatCell
                      record={card.notPlayed}
                      baseline={baseline}
                      onDrill={() => drillCard(card, "notplayed", "in hand but never played")}
                      drillLabel="in hand but never played"
                    />
                  </td>
                  <td>
                    {card.endedInHandGames > 0 ? (
                      <button
                        type="button"
                        className="deck-analytics-stat is-drillable is-neutral"
                        onClick={() => drillCard(card, "stranded", "stranded at game end")}
                        title="Show games that ended with this card in hand"
                      >
                        <strong>{card.endedInHandGames}</strong>
                      </button>
                    ) : (
                      <span className="deck-analytics-stat is-empty">
                        <strong>—</strong>
                      </span>
                    )}
                  </td>
                  <td>
                    {card.mulliganCopies > 0 ? (
                      <button
                        type="button"
                        className="deck-analytics-stat is-drillable is-neutral"
                        onClick={() => drillCard(card, "mulled", "shuffled back by a mulligan")}
                        title="Show games where a copy was shuffled back by a mulligan"
                      >
                        <strong>{card.mulliganCopies}</strong>
                      </button>
                    ) : (
                      <span className="deck-analytics-stat is-empty">
                        <strong>—</strong>
                      </span>
                    )}
                  </td>
                  <td>
                    <span className="deck-analytics-stat is-neutral">
                      <strong>{card.avgFirstPlayedTurn != null ? card.avgFirstPlayedTurn.toFixed(1) : "—"}</strong>
                      {card.avgFirstSeenTurn != null ? <span>seen t{card.avgFirstSeenTurn.toFixed(1)}</span> : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {hiddenCardCount > 0 ? (
            <div className="deck-analytics-card-more">
              <button type="button" className="text-link" onClick={() => setShowAllCards(true)}>
                Show all {visibleCards.length} cards
              </button>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}

function DrillDownSection({
  scope,
  drillDown,
  onClose,
}: {
  scope: AnalyticsScope;
  drillDown: DrillDown;
  onClose: () => void;
}) {
  const query = useQuery({
    queryKey: ["analytics-games", scope, drillDown.params],
    queryFn: () =>
      scope.kind === "deck"
        ? api.deckAnalyticsGames(scope.deckId, {
            ...drillDown.params,
            version: scope.versionId || undefined,
          })
        : api.draftAnalyticsGames(scope.set, scope.format, drillDown.params),
  });
  const gamesError = useQueryError(query);
  const rows = query.data ?? [];
  const { lookup: setLookup } = useEventSets(rows.map((row) => row.eventName));

  return (
    <div className="deck-analytics-drilldown" aria-live="polite">
      <div className="deck-analytics-drilldown-head">
        <h4>{drillDown.label}</h4>
        <button type="button" className="text-link" onClick={onClose}>
          Close
        </button>
      </div>
      {gamesError.error ? (
        <QueryErrorState view={gamesError} />
      ) : query.isLoading ? (
        <LoadingMessage>Loading games…</LoadingMessage>
      ) : rows.length === 0 ? (
        <StatusMessage>No games match this statistic.</StatusMessage>
      ) : (
        <div className="table-wrap">
          <table className="data-table deck-analytics-drilldown-table">
            <thead>
              <tr>
                <th>Started</th>
                <th>Event</th>
                <th>Opponent</th>
                <th>Game</th>
                <th>Result</th>
                <th>Initiative</th>
                <th>Hand</th>
                {drillDown.params.card ? <th>Copies</th> : null}
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={`${row.matchId}-${row.gameNumber}`}>
                  <td>{row.startedAt ? formatDateTime(row.startedAt) : "—"}</td>
                  <td>
                    <EventLabel eventName={row.eventName ?? ""} lookup={setLookup} />
                  </td>
                  <td>{row.opponent || "—"}</td>
                  <td>Game {row.gameNumber}</td>
                  <td>
                    <ResultPill result={row.result} />
                  </td>
                  <td>{row.playDraw ? `On the ${row.playDraw}` : "—"}</td>
                  <td>
                    {row.keptHandSize != null
                      ? `${row.keptHandSize} kept${row.mulliganCount ? ` · ${row.mulliganCount} mull` : ""}`
                      : "—"}
                  </td>
                  {drillDown.params.card ? (
                    <td className="deck-analytics-drilldown-copies">
                      {[
                        row.openingKeptCopies ? `${row.openingKeptCopies} kept` : "",
                        row.drawnCopies ? `${row.drawnCopies} drawn` : "",
                        row.playedCopies
                          ? `${row.playedCopies} played${row.firstPlayedTurn != null ? ` (t${row.firstPlayedTurn})` : ""}`
                          : "",
                        row.endInHandCopies ? `${row.endInHandCopies} stranded` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "—"}
                    </td>
                  ) : null}
                  <td>
                    <ContextualLink
                      className="text-link"
                      to={`/matches/${row.matchId}`}
                    >
                      View match
                    </ContextualLink>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/**
 * Holds the games list below a panel that fills the window. It stays mounted so
 * opening and closing animate, and keeps the last list until it has closed.
 */
function DrillDownDrawer({
  scope,
  drillDown,
  onClose,
}: {
  scope: AnalyticsScope;
  drillDown: DrillDown | null;
  onClose: () => void;
}) {
  const drawerRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(drillDown);
  if (drillDown && drillDown !== shown) {
    setShown(drillDown);
  }

  useEffect(() => {
    if (drillDown) {
      return;
    }
    const timer = window.setTimeout(() => setShown(null), DRAWER_MS);
    return () => window.clearTimeout(timer);
  }, [drillDown]);

  // Hold the list at its open height while closing, so it slides out of view in
  // one piece instead of being squashed row by row.
  useLayoutEffect(() => {
    const list = drawerRef.current?.firstElementChild;
    if (drillDown || !(list instanceof HTMLElement)) {
      return;
    }
    list.style.height = `${list.getBoundingClientRect().height}px`;
    list.style.flex = "none";
    return () => {
      list.style.height = "";
      list.style.flex = "";
    };
  }, [drillDown]);

  return (
    <div ref={drawerRef} className={`deck-analytics-drawer${drillDown ? " is-open" : ""}`}>
      {shown ? <DrillDownSection scope={scope} drillDown={shown} onClose={onClose} /> : null}
    </div>
  );
}

export function DeckAnalyticsPanel({ deckId, versions }: { deckId: number; versions: DeckVersion[] }) {
  const [versionId, setVersionId] = useState(0);
  const query = useQuery({
    queryKey: ["deck-analytics", deckId, versionId],
    queryFn: () => api.deckAnalytics(deckId, versionId || undefined),
    enabled: Number.isFinite(deckId),
  });
  const analyticsError = useQueryError(query);
  return (
    <PerformanceAnalyticsPanel
      key={`${deckId}-${versionId}`}
      scope={{ kind: "deck", deckId, versionId }}
      data={query.data}
      isLoading={query.isLoading}
      errorView={analyticsError}
      versions={versions}
      onVersionChange={setVersionId}
    />
  );
}

export function PerformanceAnalyticsPanel({
  scope,
  data,
  isLoading,
  errorView,
  versions = [],
  onVersionChange,
  headerControls,
  view = "all",
}: {
  scope: AnalyticsScope;
  data?: DeckAnalytics;
  isLoading: boolean;
  errorView: QueryErrorView;
  versions?: DeckVersion[];
  onVersionChange?: (versionId: number) => void;
  /** Filters shown at the right of the panel heading, such as a set picker. */
  headerControls?: ReactNode;
  view?: AnalyticsView;
}) {
  const versionId = scope.kind === "deck" ? scope.versionId : 0;
  const [drillDown, setDrillDown] = useState<DrillDown | null>(null);
  const baseline = data ? winRate(data.gameRecord) : null;
  const title = view === "cards" ? "Card Performance" : "Performance Analytics";
  const panelClass = `panel deck-analytics-panel${view === "cards" ? " is-fill" : ""}`;

  if (errorView.error || isLoading) {
    return (
      <section className={panelClass}>
        <div className="panel-head deck-analytics-head">
          <h3>{title}</h3>
          {headerControls ? <div className="deck-analytics-controls">{headerControls}</div> : null}
        </div>
        {errorView.error ? (
          <QueryErrorState view={errorView} />
        ) : (
          <LoadingMessage>Deriving performance analytics…</LoadingMessage>
        )}
      </section>
    );
  }
  if (!data) {
    return null;
  }

  const coverage = data.coverage;
  const coveragePresentation = buildDeckAnalyticsCoveragePresentation(coverage, versionId, COVERAGE_KEYS[view]);
  const resultSample = coverageSampleLabel(coverage.gamesWithResult, coverage.gameCount);
  const playDrawSample = coverageSampleLabel(coverage.gamesWithPlayDraw, coverage.gameCount);

  return (
    <section className={panelClass}>
      <div className="panel-head deck-analytics-head">
        <div>
          <h3>{title}</h3>
          <p>
            {coverage.gameCount > 0
              ? `${coverage.gameCount.toLocaleString()} ${coverage.gameCount === 1 ? "game" : "games"} · ${coverage.matches.toLocaleString()} ${coverage.matches === 1 ? "match" : "matches"}`
              : "No games recorded for this selection yet"}
          </p>
        </div>
        <div className="deck-analytics-controls">
          {headerControls}
          {scope.kind === "deck" && (versions.length > 1 || coveragePresentation.versionNote) ? (
            <div className="deck-analytics-version-control">
              {versions.length > 1 ? (
                <label className="deck-analytics-version-select">
                  <span>Version</span>
                  <Select
                    size="sm"
                    value={String(versionId)}
                    options={[
                      { value: "0", label: "All versions" },
                      ...versions.map((version, index) => ({
                        value: String(version.id),
                        label: `Version ${version.versionNumber}${index === 0 ? " (current)" : ""}`,
                        dividerBefore: index === 0,
                      })),
                    ]}
                    onChange={(value) => {
                      onVersionChange?.(Number(value));
                      setDrillDown(null);
                    }}
                  />
                </label>
              ) : null}
              {coveragePresentation.versionNote ? (
                <span className="deck-analytics-version-note">{coveragePresentation.versionNote}</span>
              ) : null}
            </div>
          ) : null}
          {coveragePresentation.state === "complete" ? (
            <span className="analytics-coverage-badge is-complete deck-analytics-coverage-badge">
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m3.2 8.2 3 3.1 6.6-6.7" />
              </svg>
              {coveragePresentation.statusLabel}
            </span>
          ) : null}
          {coveragePresentation.state === "partial" || (view === "cards" && coveragePresentation.state === "complete") ? (
            <CoverageInfo presentation={coveragePresentation}>
              {view === "cards" ? <CardPerformanceHelp baseline={baseline} /> : null}
            </CoverageInfo>
          ) : null}
        </div>
      </div>


      {coverage.gameCount === 0 ? (
        <StatusMessage>
          Play matches (or run an import) and analytics for this selection will appear here.
        </StatusMessage>
      ) : (
        <>
          {view !== "cards" ? (
            <>
              {resultSample || playDrawSample ? (
                <div className="deck-analytics-sample-list deck-analytics-record-samples" aria-label="Record sample sizes">
                  {resultSample ? <span className="deck-analytics-sample">Results: {resultSample}</span> : null}
                  {playDrawSample ? <span className="deck-analytics-sample">Play/draw splits: {playDrawSample}</span> : null}
                </div>
              ) : null}
              <dl className="deck-analytics-tiles" aria-label="Game and match record summary">
                <RecordTile
                  label="Games"
                  record={data.gameRecord}
                  detail={data.unknownResultGames > 0 ? `${data.unknownResultGames} unknown excluded` : undefined}
                  onDrill={() => setDrillDown({ label: "All games", params: {} })}
                />
                <RecordTile label="Matches" record={data.matchRecord} />
                <RecordTile
                  label="Game 1"
                  record={data.gameOne}
                  onDrill={() => setDrillDown({ label: "Game one", params: { game: "one" } })}
                />
                <RecordTile
                  label="Post-board"
                  record={data.postBoard}
                  onDrill={() => setDrillDown({ label: "Post-board games", params: { game: "post" } })}
                />
                <RecordTile
                  label="On the play"
                  record={data.onPlay}
                  onDrill={() => setDrillDown({ label: "Games on the play", params: { playDraw: "play" } })}
                />
                <RecordTile
                  label="On the draw"
                  record={data.onDraw}
                  onDrill={() => setDrillDown({ label: "Games on the draw", params: { playDraw: "draw" } })}
                />
                <div className="deck-analytics-tile">
                  <dt>Mulligan %</dt>
                  <dd>
                    <strong>{data.mulliganRate != null ? pct(data.mulliganRate) : "—"}</strong>
                    <span>of games</span>
                  </dd>
                </div>
              </dl>

              <div className="deck-analytics-buckets">
                <BucketTable
                  title="Mulligans"
                  buckets={[...data.mulliganCounts].sort((a, b) => a.key - b.key)}
                  formatKey={(key) => (key === 0 ? "None" : `${key}`)}
                  baseline={baseline}
                  emptyMessage="No mulligan data captured yet."
                  totalGames={coverage.gameCount}
                  onDrill={(bucket) =>
                    setDrillDown({
                      label: bucket.key === 0 ? "No-mulligan games" : `Games with ${bucket.key} mulligan${bucket.key === 1 ? "" : "s"}`,
                      params: { mulligans: bucket.key },
                    })
                  }
                />
                <BucketTable
                  title="Lands in kept hand"
                  buckets={data.landCounts}
                  formatKey={(key) => `${key} lands`}
                  baseline={baseline}
                  emptyMessage="No kept hands with resolved card types yet."
                  totalGames={coverage.gameCount}
                  footnote={
                    data.landCountUnknownHands > 0
                      ? `${data.landCountUnknownHands} hand${data.landCountUnknownHands === 1 ? "" : "s"} excluded: card types not resolved yet.`
                      : undefined
                  }
                />
              </div>

              <DeckGameShapeSection
                shape={data.shape}
                coverage={coverage}
                baseline={baseline}
                onDrill={setDrillDown}
              />
            </>
          ) : null}

          {view !== "summary" ? (
            <CardPerformanceSection
              cards={data.cards}
              coverage={coverage}
              baseline={baseline}
              showHead={view === "all"}
              drilledCardId={drillDown?.params.card}
              onDrill={setDrillDown}
            />
          ) : null}

          {view === "cards" ? (
            <DrillDownDrawer scope={scope} drillDown={drillDown} onClose={() => setDrillDown(null)} />
          ) : drillDown ? (
            <DrillDownSection
              scope={scope}
              drillDown={drillDown}
              onClose={() => setDrillDown(null)}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
