import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate } from "react-router-dom";

import { LoadingMessage } from "../components/LoadingMessage";
import { EventLabel } from "../components/EventLabel";
import { DeckColorIdentity } from "../components/MatchDeckColors";
import { DraftWins } from "../components/DraftWins";
import { ResultPill } from "../components/ResultPill";
import { SetupChecklist } from "../components/SetupChecklist";
import { QueryErrorState } from "../components/ErrorState";
import { PageHeader } from "../components/PageHeader";
import { StatusMessage } from "../components/StatusMessage";
import { api } from "../lib/api";
import { useQueryError } from "../lib/useQueryError";
import { eventDisplayName, parseEventName } from "../lib/events";
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  pct,
  winRateTone,
} from "../lib/format";
import {
  activitySummary,
  currentStreak,
  activityDayBoundaries,
  labelDailyActivity,
  longestWinStreak,
  matchAverages,
  matchesByDeck,
  lastSession,
  recentForm,
  recentResults,
  recordWinRate,
  sortMatchesDesc,
  splitRecords,
  timeOfDayPerformance,
  weekdayPerformance,
  type ActivityPeriod,
  type DailyActivity,
  type WinLossRecord,
} from "../lib/overviewStats";
import { usePersistedFlag } from "../lib/persistedFlag";
import {
  buildGraphPoints,
  fillMissingRankClasses,
  LADDER_CONFIG,
  preferredLadder,
  rankAfterMatches,
  type GraphPoint,
  type RankAfterMatch,
} from "../lib/rankProgress";
import type { Match, RankHistoryPoint } from "../lib/types";
import { useEventSets } from "../lib/useEventSets";

const RECENT_MATCH_COUNT = 16;
/** Rows in the decks and drafts tables, level with the schedule beside them. */
const LIST_COUNT = 13;
const FORM_WINDOW = 10;
const MATCH_WINDOW = 500;
const ACTIVITY_DAYS = 365;
const ACTIVITY_SUMMARY_DAYS = 30;
const ACTIVITY_WIN_RATE_KEY = "ponder.activityColorByWinRate";
const currentActivityCalendar = () =>
  `${new Date().toDateString()}|${Intl.DateTimeFormat().resolvedOptions().timeZone}`;

// A split bar grows from the 50% mark; SPLIT_BAR_RANGE points either way fills
// its half, so a 51% and a 62% split no longer look alike.
const SPLIT_BAR_RANGE = 0.25;

function splitBarStyle(rate: number): CSSProperties {
  const half = Math.min(Math.abs(rate - 0.5) / SPLIT_BAR_RANGE, 1) * 50;
  const width = Math.max(half, 1);
  return rate >= 0.5 ? { left: "50%", width: `${width}%` } : { left: `${50 - width}%`, width: `${width}%` };
}

function WinRate({ rate }: { rate: number | null }) {
  return (
    <strong className={`dense-rate win-rate win-rate--${winRateTone(rate)}`}>{rate == null ? "—" : pct(rate)}</strong>
  );
}

function SplitRow({
  label,
  title,
  record,
  matches,
}: {
  label: string;
  title?: string;
  record: WinLossRecord;
  /** Every match in the split, when undecided ones are worth counting too. */
  matches?: number;
}) {
  const rate = recordWinRate(record);
  return (
    <div className="dense-row split-row" title={title}>
      <span className="split-row-label">{label}</span>
      {matches != null ? <span className="dense-num dense-num--muted">{matches}</span> : null}
      <span className="dense-num">{rate == null ? "—" : `${record.wins}W–${record.losses}L`}</span>
      <span className="split-bar split-bar--centered" aria-hidden="true">
        {rate != null ? (
          <span
            className={`split-bar-fill split-bar-fill--${rate >= 0.5 ? "above" : "below"}`}
            style={splitBarStyle(rate)}
          />
        ) : null}
      </span>
      <WinRate rate={rate} />
    </div>
  );
}

function ResultPips({ results, label }: { results: Match["result"][]; label: string }) {
  return (
    <span className="form-pips" role="img" aria-label={`${label}, oldest to newest: ${results.join(", ")}`}>
      {results.map((result, index) => (
        <span key={index} className={`form-pip is-${result}`} />
      ))}
    </span>
  );
}

const SPARKLINE_WIDTH = 100;
const SPARKLINE_HEIGHT = 20;

/** The season's rank movement; the full chart is on the season page. */
function RankSparkline({ points }: { points: GraphPoint[] }) {
  if (points.length < 2) return null;
  const scores = points.map((point) => point.score);
  const low = Math.min(...scores);
  const range = Math.max(...scores) - low;
  const path = scores
    .map((score, index) => {
      const x = (index / (scores.length - 1)) * SPARKLINE_WIDTH;
      const y = range === 0 ? SPARKLINE_HEIGHT / 2 : (1 - (score - low) / range) * (SPARKLINE_HEIGHT - 2) + 1;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg
      className="rank-sparkline"
      viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline points={path} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Current standing on the ladder played most lately, linking to the season. */
function RankTile({ history, failed }: { history: RankHistoryPoint[] | undefined; failed: boolean }) {
  const ladder = history ? preferredLadder(history) : "constructed";
  const series = useMemo(
    () => (history ? buildGraphPoints(fillMissingRankClasses(history), ladder) : null),
    [history, ladder],
  );
  const first = series?.points[0];
  const latest = series?.points[series.points.length - 1];
  const details = [
    series?.record ? `${series.record.wins}W–${series.record.losses}L` : null,
    first && latest && first.rankLabel !== latest.rankLabel ? `from ${first.rankLabel}` : null,
  ].filter(Boolean);

  return (
    <article className="stat-tile">
      <p>
        {LADDER_CONFIG[ladder].label} rank{series?.seasonOrdinal != null ? ` · S${series.seasonOrdinal}` : ""}
      </p>
      <div className="stat-tile-value stat-tile-value--rank">
        {latest ? (
          <Link to={`/seasons?ladder=${ladder}&season=current`} className="stat-tile-link">
            {latest.rankLabel}
          </Link>
        ) : (
          "—"
        )}
        {series ? <RankSparkline points={series.points} /> : null}
      </div>
      <small>
        {latest ? details.join(" · ") : failed ? "couldn’t load rank" : history ? "no ranked matches yet" : "loading…"}
      </small>
    </article>
  );
}

/** A deck's mana symbols, or a dash when its colors aren't known yet. */
function MatchColors({ colors, known }: { colors?: string[] | null; known?: boolean }) {
  return known ? <DeckColorIdentity colors={colors} known /> : <span className="dense-num--muted">—</span>;
}

function RankAfter({ rank }: { rank: RankAfterMatch | undefined }) {
  if (!rank) return <span className="dense-num dense-num--muted">—</span>;
  return (
    <span className="dense-num" title={rank.steps ? `${rank.steps.filled} of ${rank.steps.total} steps` : undefined}>
      {rank.label}
      {rank.steps ? <span className="rank-after-steps"> {rank.steps.filled}/{rank.steps.total}</span> : null}
    </span>
  );
}

const ACTIVITY_HOVER_DELAY_MS = 120;
const ACTIVITY_POPOVER_GAP = 10;
const ACTIVITY_POPOVER_PADDING = 8;
const activityDateFormatter = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const activityNumberFormatter = new Intl.NumberFormat();
const activityRateFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

type ActivityPopoverPosition = {
  top: number;
  left: number;
  arrowLeft: number;
  placement: "above" | "below";
};

function activityFullDate(dateKey: string): string {
  const date = new Date(`${dateKey}T00:00:00`);
  return Number.isNaN(date.getTime()) ? dateKey : activityDateFormatter.format(date);
}

function activityDuration(day: DailyActivity): string | null {
  if (day.timedMatches === 0 || day.trackedSeconds <= 0) return null;

  const totalMinutes = Math.max(1, Math.round(day.trackedSeconds / 60));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const duration = [
    hours > 0 ? `${activityNumberFormatter.format(hours)}h` : null,
    minutes > 0 ? `${activityNumberFormatter.format(minutes)}m` : null,
  ]
    .filter(Boolean)
    .join(" ");
  return `${duration} ${day.timedMatches === day.count ? "played" : "tracked"}`;
}

function activityFormatMix(day: DailyActivity): string {
  return [
    day.limited > 0 ? `${activityNumberFormatter.format(day.limited)} Limited` : null,
    day.constructed > 0 ? `${activityNumberFormatter.format(day.constructed)} Constructed` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function activityDayLabel(day: DailyActivity): string {
  const count = `${activityNumberFormatter.format(day.count)} match${day.count === 1 ? "" : "es"}`;
  if (day.count === 0) return `${activityFullDate(day.date)}: no matches played`;

  const wins = `${activityNumberFormatter.format(day.wins)} win${day.wins === 1 ? "" : "s"}`;
  const losses = `${activityNumberFormatter.format(day.losses)} loss${day.losses === 1 ? "" : "es"}`;
  const unresolved = day.unknown > 0
    ? `, ${activityNumberFormatter.format(day.unknown)} unresolved`
    : "";
  return `${activityFullDate(day.date)}: ${count}, ${wins}, ${losses}${unresolved}`;
}

type ActivityColorMode = "matches" | "winRate";

const ACTIVITY_WIN_RATE_LEVELS = ["loss-2", "loss-1", "even", "win-1", "win-2"] as const;

/**
 * Daily samples are small (often 1–5 decided matches), so the buckets are
 * wide and symmetric around an even record: 1–2 is a bad day, 2–3 a slightly
 * bad one. Days with only unresolved matches get their own neutral marker.
 */
function activityWinRateLevel(day: DailyActivity): string {
  if (day.count === 0) return "0";
  const rate = recordWinRate(day);
  if (rate == null) return "undecided";
  if (day.wins === day.losses) return "even";
  if (rate < 0.4) return "loss-2";
  if (rate < 0.5) return "loss-1";
  if (rate <= 0.6) return "win-1";
  return "win-2";
}

function ActivityGraph({
  activity,
  total,
  colorMode,
}: {
  activity: DailyActivity[];
  total: number;
  colorMode: ActivityColorMode;
}) {
  const summary = useMemo(() => activitySummary(activity, ACTIVITY_SUMMARY_DAYS), [activity]);
  const firstDate = new Date(`${activity[0]?.date}T00:00:00`);
  const firstWeekday = Number.isNaN(firstDate.getTime()) ? 0 : firstDate.getDay();
  const weekCount = Math.ceil((firstWeekday + activity.length) / 7);
  const weekdayRows = Array.from({ length: 7 }, (_, row) =>
    activity.flatMap((_, index) => ((firstWeekday + index) % 7 === row ? [index] : [])),
  );
  const maxCount = Math.max(...activity.map((day) => day.count), 1);
  const gridColumns = `repeat(${weekCount}, minmax(9px, 1fr))`;
  const monthFormatter = new Intl.DateTimeFormat(undefined, { month: "short" });
  const monthLabels = activity.flatMap((day, index) => {
    const date = new Date(`${day.date}T00:00:00`);
    if (Number.isNaN(date.getTime()) || date.getDate() !== 1) return [];
    return [{
      column: Math.floor((firstWeekday + index) / 7) + 1,
      label: monthFormatter.format(date),
    }];
  });
  const [focusedIndex, setFocusedIndex] = useState(Math.max(activity.length - 1, 0));
  const [visibleIndex, setVisibleIndex] = useState<number | null>(null);
  const [position, setPosition] = useState<ActivityPopoverPosition | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const navigate = useNavigate();
  const tooltipId = "activity-day-tooltip";
  const visibleDay = visibleIndex == null ? null : activity[visibleIndex];
  const visibleDuration = visibleDay ? activityDuration(visibleDay) : null;

  const clearHoverTimer = useCallback(() => {
    if (hoverTimerRef.current != null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (!anchor || !popover) return;

    const anchorRect = anchor.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const maxLeft = Math.max(
      ACTIVITY_POPOVER_PADDING,
      viewportWidth - popoverRect.width - ACTIVITY_POPOVER_PADDING,
    );
    const left = Math.max(
      ACTIVITY_POPOVER_PADDING,
      Math.min(
        anchorRect.left + anchorRect.width / 2 - popoverRect.width / 2,
        maxLeft,
      ),
    );
    const fitsAbove =
      anchorRect.top - popoverRect.height - ACTIVITY_POPOVER_GAP >= ACTIVITY_POPOVER_PADDING;
    const placement = fitsAbove ? "above" : "below";
    const rawTop = fitsAbove
      ? anchorRect.top - popoverRect.height - ACTIVITY_POPOVER_GAP
      : anchorRect.bottom + ACTIVITY_POPOVER_GAP;
    const top = Math.max(
      ACTIVITY_POPOVER_PADDING,
      Math.min(
        rawTop,
        viewportHeight - popoverRect.height - ACTIVITY_POPOVER_PADDING,
      ),
    );
    const arrowLeft = Math.max(
      12,
      Math.min(anchorRect.left + anchorRect.width / 2 - left, popoverRect.width - 12),
    );

    setPosition({ top, left, arrowLeft, placement });
  }, []);

  const hideDay = useCallback(() => {
    clearHoverTimer();
    anchorRef.current = null;
    setVisibleIndex(null);
    setPosition(null);
  }, [clearHoverTimer]);

  const showDay = useCallback((index: number, anchor: HTMLButtonElement) => {
    clearHoverTimer();
    if (!activity[index]?.count) {
      hideDay();
      return;
    }
    anchorRef.current = anchor;
    setVisibleIndex(index);
  }, [activity, clearHoverTimer, hideDay]);

  const showHoveredDay = useCallback((index: number, anchor: HTMLButtonElement) => {
    clearHoverTimer();
    if (!activity[index]?.count) {
      hideDay();
      return;
    }
    anchorRef.current = anchor;
    if (visibleIndex != null) {
      setVisibleIndex(index);
      return;
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      setVisibleIndex(index);
    }, ACTIVITY_HOVER_DELAY_MS);
  }, [activity, clearHoverTimer, hideDay, visibleIndex]);

  const hideHoveredDay = useCallback(() => {
    clearHoverTimer();
    const activeElement = document.activeElement;
    if (
      activeElement instanceof HTMLButtonElement
      && gridRef.current?.contains(activeElement)
    ) {
      const activeIndex = Number(activeElement.dataset.activityIndex);
      if (Number.isInteger(activeIndex)) {
        showDay(activeIndex, activeElement);
        return;
      }
    }
    hideDay();
  }, [clearHoverTimer, hideDay, showDay]);

  const focusDay = useCallback((index: number) => {
    const target = gridRef.current?.querySelector<HTMLButtonElement>(
      `[data-activity-index="${index}"]`,
    );
    target?.focus();
  }, []);

  useLayoutEffect(() => {
    if (visibleDay) updatePopoverPosition();
  }, [updatePopoverPosition, visibleDay]);

  useEffect(() => {
    if (!visibleDay) return undefined;
    const update = () => updatePopoverPosition();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [updatePopoverPosition, visibleDay]);

  useEffect(() => () => clearHoverTimer(), [clearHoverTimer]);

  return (
    <div className="activity-frame">
      <div className="activity-heatmap">
        <div className="activity-months" style={{ gridTemplateColumns: gridColumns }} aria-hidden="true">
          {monthLabels.map((month) => (
            <span key={`${month.column}-${month.label}`} style={{
                gridColumn: month.column,
                // The newest month can start too close to the edge to fit its name.
                justifySelf: month.column > weekCount - 2 ? "end" : undefined,
              }}>
              {month.label}
            </span>
          ))}
        </div>
        <div className="activity-chart">
          <div className="activity-weekdays" aria-hidden="true">
            <span style={{ gridRow: 2 }}>Mon</span>
            <span style={{ gridRow: 4 }}>Wed</span>
            <span style={{ gridRow: 6 }}>Fri</span>
          </div>
          <div
            ref={gridRef}
            className="activity-grid"
            role="grid"
            aria-label={`${activityNumberFormatter.format(total)} match${total === 1 ? "" : "es"} played over the last ${ACTIVITY_DAYS} days. Use arrow keys to inspect days and Enter to open a day's matches.`}
            aria-rowcount={7}
            aria-colcount={weekCount}
            style={{ gridTemplateColumns: gridColumns, aspectRatio: `${weekCount} / 7` }}
            onMouseLeave={hideHoveredDay}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget)) hideDay();
            }}
          >
            {weekdayRows.map((days, row) => (
              <div key={row} className="activity-row" role="row" aria-rowindex={row + 1}>
                {days.map((index) => {
                  const day = activity[index]!;
                  const level = colorMode === "winRate"
                    ? activityWinRateLevel(day)
                    : day.count === 0 ? 0 : Math.max(1, Math.ceil((day.count / maxCount) * 4));
                  const column = Math.floor((firstWeekday + index) / 7);
                  return (
                    <button
                      type="button"
                      role="gridcell"
                      key={day.date}
                      data-activity-index={index}
                      className={`activity-cell activity-cell--${level}${day.count > 0 ? " is-linked" : ""}`}
                      style={{ gridColumn: column + 1 }}
                      aria-colindex={column + 1}
                      tabIndex={focusedIndex === index ? 0 : -1}
                      aria-label={activityDayLabel(day)}
                      aria-describedby={visibleIndex === index ? tooltipId : undefined}
                      onMouseEnter={(event) => showHoveredDay(index, event.currentTarget)}
                      onClick={() => {
                        if (day.count === 0) return;
                        navigate(`/matches?from=${day.date}&to=${day.date}`);
                      }}
                      onFocus={(event) => {
                        setFocusedIndex(index);
                        showDay(index, event.currentTarget);
                      }}
                      onKeyDown={(event) => {
                        let nextIndex = index;
                        if (event.key === "ArrowLeft" && index >= 7) nextIndex = index - 7;
                        else if (event.key === "ArrowRight" && index + 7 < activity.length) nextIndex = index + 7;
                        else if (event.key === "ArrowUp" && row > 0 && index > 0) nextIndex = index - 1;
                        else if (event.key === "ArrowDown" && row < 6 && index + 1 < activity.length) nextIndex = index + 1;
                        else return;

                        event.preventDefault();
                        focusDay(nextIndex);
                      }}
                    />
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="activity-footer">
        <dl className="activity-summary">
          <div>
            <dt>Active days</dt>
            <dd>{activityNumberFormatter.format(summary.activeDays)}</dd>
          </div>
          <div>
            <dt>Busiest day</dt>
            <dd>
              {summary.busiest ? activityNumberFormatter.format(summary.busiest.count) : "—"}
              {summary.busiest ? <small>{summary.busiest.label}</small> : null}
            </dd>
          </div>
          <ActivityPeriodStat label={`Last ${ACTIVITY_SUMMARY_DAYS} days`} period={summary.recent} />
          <ActivityPeriodStat label={`Previous ${ACTIVITY_SUMMARY_DAYS}`} period={summary.previous} />
        </dl>
        {colorMode === "winRate" ? (
          <div className="activity-legend" aria-label="Daily win rate from losing to winning">
            <span>Loss</span>
            {ACTIVITY_WIN_RATE_LEVELS.map((level) => (
              <span key={level} className={`activity-cell activity-cell--${level}`} aria-hidden="true" />
            ))}
            <span>Win</span>
          </div>
        ) : (
          <div className="activity-legend" aria-label="Activity intensity from less to more">
            <span>Less</span>
            {[0, 1, 2, 3, 4].map((level) => (
              <span key={level} className={`activity-cell activity-cell--${level}`} aria-hidden="true" />
            ))}
            <span>More</span>
          </div>
        )}
      </div>
      {visibleDay && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={popoverRef}
              id={tooltipId}
              className="activity-popover"
              role="tooltip"
              data-placement={position?.placement ?? "above"}
              style={{
                top: position?.top ?? 0,
                left: position?.left ?? 0,
                visibility: position ? "visible" : "hidden",
                "--activity-popover-arrow-left": `${position?.arrowLeft ?? 20}px`,
              } as CSSProperties}
            >
              <p className="activity-popover-date">{activityFullDate(visibleDay.date)}</p>
              <div className="activity-popover-count">
                <strong>{activityNumberFormatter.format(visibleDay.count)}</strong>
                <span>match{visibleDay.count === 1 ? "" : "es"}</span>
              </div>
              <div className="activity-popover-record">
                <strong>
                  {activityNumberFormatter.format(visibleDay.wins)}W –{" "}
                  {activityNumberFormatter.format(visibleDay.losses)}L
                </strong>
                {visibleDay.wins + visibleDay.losses > 0 ? (
                  <span>
                    {activityRateFormatter.format(
                      visibleDay.wins / (visibleDay.wins + visibleDay.losses),
                    )}
                  </span>
                ) : null}
              </div>
              {visibleDay.unknown > 0 ? (
                <p className="activity-popover-unresolved">
                  {activityNumberFormatter.format(visibleDay.unknown)} unresolved
                </p>
              ) : null}
              <div className="activity-popover-details">
                {visibleDuration ? <span>{visibleDuration}</span> : null}
                <span>{activityFormatMix(visibleDay)}</span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function ActivityPeriodStat({ label, period }: { label: string; period: ActivityPeriod }) {
  const rate = recordWinRate(period);
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {activityNumberFormatter.format(period.count)}
        {rate != null ? <small className={`win-rate win-rate--${winRateTone(rate)}`}>{pct(rate)}</small> : null}
      </dd>
    </div>
  );
}

export function OverviewPage() {
  const [activityColorByWinRate, setActivityColorByWinRate] = usePersistedFlag(ACTIVITY_WIN_RATE_KEY, false);
  const [activityCalendar, setActivityCalendar] = useState(currentActivityCalendar);
  useEffect(() => {
    const refreshCalendar = () => setActivityCalendar(currentActivityCalendar());
    const interval = window.setInterval(refreshCalendar, 30_000);
    window.addEventListener("focus", refreshCalendar);
    document.addEventListener("visibilitychange", refreshCalendar);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshCalendar);
      document.removeEventListener("visibilitychange", refreshCalendar);
    };
  }, []);
  const activityDays = useMemo(() => activityDayBoundaries(ACTIVITY_DAYS), [activityCalendar]);
  const activityQuery = useQuery({
    queryKey: ["overview", "activity", activityDays],
    queryFn: () => api.dailyActivity(activityDays),
  });
  const activityError = useQueryError(activityQuery);
  const pageQuery = useQuery({
    queryKey: ["overview"],
    queryFn: api.overview,
  });
  const { data, isLoading } = pageQuery;
  const pageError = useQueryError(pageQuery);
  const matchesQuery = useQuery({
    queryKey: ["matches", MATCH_WINDOW],
    queryFn: () => api.recentMatches(MATCH_WINDOW),
  });
  const decksQuery = useQuery({
    queryKey: ["decks"],
    queryFn: () => api.decks(),
  });
  const draftsQuery = useQuery({
    queryKey: ["drafts"],
    queryFn: api.drafts,
  });
  const rankQuery = useQuery({
    queryKey: ["rank-history"],
    queryFn: api.rankHistory,
  });

  const allMatches = useMemo(
    () => sortMatchesDesc(matchesQuery.data?.matches ?? data?.recent ?? []),
    [matchesQuery.data, data?.recent],
  );
  const drafts = useMemo(
    () =>
      [...(draftsQuery.data ?? [])].sort(
        (a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime(),
      ),
    [draftsQuery.data],
  );
  const shownMatches = allMatches.slice(0, RECENT_MATCH_COUNT);
  const { lookup: setLookup } = useEventSets([
    ...shownMatches.map((match) => match.eventName),
    ...drafts.map((draft) => draft.eventName),
  ]);

  const ranks = useMemo(() => rankAfterMatches(rankQuery.data ?? []), [rankQuery.data]);
  const deckMatches = useMemo(() => matchesByDeck(allMatches), [allMatches]);
  const splits = useMemo(() => splitRecords(allMatches), [allMatches]);
  const activity = useMemo(() => labelDailyActivity(activityQuery.data ?? []), [activityQuery.data]);
  const weekdays = useMemo(() => weekdayPerformance(allMatches), [allMatches]);
  const timeSlots = useMemo(() => timeOfDayPerformance(allMatches), [allMatches]);

  if (pageError.error) {
    return (
      <div className="stack-lg">
        <PageHeader className="overview-header" title="Overview" />
        <QueryErrorState view={pageError} size="page" />
      </div>
    );
  }
  if (isLoading) return <LoadingMessage page>Loading overview…</LoadingMessage>;
  if (!data) return <StatusMessage>No data.</StatusMessage>;

  if (data.totalMatches === 0) return <SetupChecklist />;

  const unknownCount = data.totalMatches - data.wins - data.losses;
  const overallRate = recordWinRate({ wins: data.wins, losses: data.losses });
  const form = recentForm(allMatches, FORM_WINDOW);
  const formRate = recordWinRate(form);
  const streak = currentStreak(allMatches);
  const formResults = recentResults(allMatches, FORM_WINDOW);
  const session = lastSession(allMatches);
  const sessionDecks = session
    ? [...new Set(session.matches.map((match) => match.deckName).filter((name): name is string => !!name))].slice(0, 2)
    : [];
  const averages = matchAverages(allMatches);
  const bestStreak = longestWinStreak(allMatches);

  const activityTotal = activity.reduce((sum, day) => sum + day.count, 0);
  const lastPlayedAt = allMatches[0]?.startedAt;

  const topDecks = [...(decksQuery.data ?? [])]
    .filter((deck) => deck.matches > 0)
    .sort((a, b) => b.matches - a.matches)
    .slice(0, LIST_COUNT);

  const draftsWithRecord = drafts.filter((draft) => draft.wins != null && draft.losses != null);
  const avgDraftWins =
    draftsWithRecord.length > 0
      ? draftsWithRecord.reduce((sum, draft) => sum + (draft.wins ?? 0), 0) / draftsWithRecord.length
      : null;
  const recentDrafts = drafts.slice(0, LIST_COUNT);

  const sampleLabel = `last ${allMatches.length} match${allMatches.length === 1 ? "" : "es"}`;

  return (
    <div className="stack-lg overview-page">
      <PageHeader
        className="overview-header"
        title={data.playerName || "Overview"}
        meta={lastPlayedAt ? `Last played ${formatRelativeTime(lastPlayedAt)}` : undefined}
      />

      <section className="panel stat-strip" aria-label="Key numbers">
        <article className="stat-tile">
          <p>Last {formResults.length || FORM_WINDOW} matches</p>
          <div className={`stat-tile-value win-rate win-rate--${winRateTone(formRate)}`}>
            {formResults.length > 0 ? `${form.wins}–${form.losses}` : "—"}
          </div>
          {formResults.length > 0 ? <ResultPips results={formResults} label="Results" /> : null}
        </article>
        <article className="stat-tile">
          <p>Streak</p>
          <div
            className={`stat-tile-value win-rate win-rate--${
              streak ? (streak.result === "win" ? "positive" : "negative") : "neutral"
            }`}
          >
            {streak ? `${streak.result === "win" ? "W" : "L"}${streak.length}` : "—"}
          </div>
          <small>{bestStreak > 0 ? `best W${bestStreak} in last ${allMatches.length}` : "no wins yet"}</small>
        </article>
        <article className="stat-tile">
          <p>Last session{session ? ` · ${formatRelativeTime(session.startedAt)}` : ""}</p>
          <div className="stat-tile-value">
            {session ? `${session.record.wins}–${session.record.losses}` : "—"}
          </div>
          <small>
            {session
              ? `${session.matches.length} ${session.matches.length === 1 ? "match" : "matches"}${
                  sessionDecks.length > 0 ? ` · ${sessionDecks.join(", ")}` : ""
                }`
              : "no matches yet"}
          </small>
        </article>
        <article className="stat-tile">
          <p>All time</p>
          <div className="stat-tile-value">
            {data.wins}–{data.losses}
          </div>
          <small>
            {overallRate == null ? "" : `${pct(overallRate)} · `}
            {data.totalMatches} matches{unknownCount > 0 ? ` · ${unknownCount} unresolved` : ""}
          </small>
        </article>
        <article className="stat-tile">
          <p>Average match</p>
          <div className="stat-tile-value">{averages.seconds != null ? formatDuration(averages.seconds) : "—"}</div>
          <small>
            {averages.turns != null ? `${averages.turns} turns · ` : ""}last {allMatches.length}
          </small>
        </article>
        <RankTile history={rankQuery.data} failed={rankQuery.isError} />
        <article className="stat-tile">
          <p>Drafts</p>
          <div className="stat-tile-value">{draftsQuery.data ? drafts.length : "—"}</div>
          <small>{avgDraftWins == null ? "no records yet" : `${avgDraftWins.toFixed(1)} average wins`}</small>
        </article>
      </section>

      <div className="overview-activity-row">
        <section className="panel activity-panel">
          <div className="panel-head">
            <h3>Activity</h3>
            <div className="activity-head-meta">
              <p>
                {activityQuery.data && !activityQuery.error ? `${activityTotal} match${activityTotal === 1 ? "" : "es"} · ` : ""}
                last {ACTIVITY_DAYS} days
              </p>
              <div className="tabs tabs--sm" role="group" aria-label="Color activity by">
                <button
                  type="button"
                  className={`tab ${activityColorByWinRate ? "" : "is-active"}`}
                  aria-pressed={!activityColorByWinRate}
                  onClick={() => setActivityColorByWinRate(false)}
                >
                  Matches
                </button>
                <button
                  type="button"
                  className={`tab ${activityColorByWinRate ? "is-active" : ""}`}
                  aria-pressed={activityColorByWinRate}
                  onClick={() => setActivityColorByWinRate(true)}
                >
                  Win Rate
                </button>
              </div>
            </div>
          </div>
          {activityError.error ? (
            <QueryErrorState view={activityError} />
          ) : activityQuery.isPending ? (
            <LoadingMessage>Loading activity…</LoadingMessage>
          ) : (
            <ActivityGraph
              activity={activity}
              total={activityTotal}
              colorMode={activityColorByWinRate ? "winRate" : "matches"}
            />
          )}
          {activityQuery.isSuccess && activityTotal === 0 ? (
            <p className="state activity-empty">
              No matches in the last {ACTIVITY_DAYS} days
              {lastPlayedAt ? ` — last played ${formatRelativeTime(lastPlayedAt)}` : ""}.
            </p>
          ) : null}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Performance Splits</h3>
            <p>
              {sampleLabel} · {splits.constructed.wins + splits.constructed.losses + splits.limited.wins + splits.limited.losses} decided
            </p>
          </div>
          <div className="dense-table split-table">
            <SplitRow label="Constructed" record={splits.constructed} />
            <SplitRow label="Limited" record={splits.limited} />
            <SplitRow label="On the play" record={splits.play} />
            <SplitRow label="On the draw" record={splits.draw} />
            <SplitRow label="Best of one" record={splits.bo1} />
            <SplitRow label="Best of three" record={splits.bo3} />
          </div>
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h3>Recent Matches</h3>
          <p>
            {shownMatches.length} of {data.totalMatches} ·{" "}
            <Link to="/matches" className="text-link">
              Open full history
            </Link>
          </p>
        </div>
        <div className="dense-table recent-match-table">
          <div className="dense-row dense-head" aria-hidden="true">
            <span />
            <span>Opponent</span>
            <span>Deck</span>
            <span>Event</span>
            <span>You</span>
            <span>Opp.</span>
            <span className="is-end">Turns</span>
            <span className="is-end">Time</span>
            <span className="is-end">Rank after</span>
            <span className="is-end">Played</span>
          </div>
          {shownMatches.map((match) => (
            <Link className="dense-row" key={match.id} to={`/matches/${match.id}`}>
              <ResultPill result={match.result} />
              <span className="dense-name">{match.opponent || "Unknown"}</span>
              <span className="dense-text">{match.deckName || "—"}</span>
              <span className="dense-text dense-text--muted">
                <EventLabel eventName={match.eventName} lookup={setLookup} />
              </span>
              <MatchColors colors={match.deckColors} known={match.deckColorsKnown} />
              <MatchColors colors={match.opponentDeckColors} known={match.opponentDeckColorsKnown} />
              <span className="dense-num">{match.turnCount ?? "—"}</span>
              <span className="dense-num">{match.secondsCount ? formatDuration(match.secondsCount) : "—"}</span>
              <RankAfter rank={ranks.get(match.id)} />
              <span className="dense-num dense-num--muted" title={formatDateTime(match.startedAt)}>
                {formatRelativeTime(match.startedAt)}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <div className="overview-columns">
        <section className="panel">
          <div className="panel-head">
            <h3>Top Decks</h3>
            <Link to="/decks" className="text-link">
              All decks
            </Link>
          </div>
          {topDecks.length > 0 ? (
            <div className="dense-table top-deck-table">
              <div className="dense-row dense-head" aria-hidden="true">
                <span>Colors</span>
                <span>Deck</span>
                <span className="top-deck-event">Event</span>
                <span className="is-end">M</span>
                <span className="is-end">W–L</span>
                <span className="is-end">Win%</span>
              </div>
              {topDecks.map((deck) => (
                <Link
                  className="dense-row"
                  key={deck.deckId}
                  to={`/decks/${deck.deckId}`}
                  title={`${deck.deckName} · ${eventDisplayName(parseEventName(deck.eventName))}`}
                >
                  <MatchColors colors={deck.colors} known={deck.colorsKnown} />
                  <span className="dense-name">{deck.deckName}</span>
                  <span className="dense-text dense-text--muted top-deck-event">
                    <EventLabel eventName={deck.eventName} lookup={setLookup} fallback={deck.format} />
                  </span>
                  <span className="dense-num dense-num--muted">{deck.matches}</span>
                  <span className="dense-num">
                    {deck.wins}W–{deck.losses}L
                  </span>
                  <WinRate rate={recordWinRate({ wins: deck.wins, losses: deck.losses })} />
                </Link>
              ))}
            </div>
          ) : (
            <p className="state">No decks tracked yet.</p>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Draft Runs</h3>
            <Link to="/drafts" className="text-link">
              All drafts
            </Link>
          </div>
          {recentDrafts.length > 0 ? (
            <div className="dense-table draft-run-table">
              <div className="dense-row dense-head" aria-hidden="true">
                <span>Colors</span>
                <span>Event</span>
                <span className="draft-run-results">Results</span>
                <span className="is-end">W–L</span>
                <span className="is-end">Started</span>
              </div>
              {recentDrafts.map((draft) => {
                const runMatches = draft.deckId == null ? [] : deckMatches.get(draft.deckId) ?? [];
                const deck = runMatches[runMatches.length - 1];
                const picks = `${draft.picks} pick${draft.picks === 1 ? "" : "s"}`;
                return (
                  <Link className="dense-row" key={draft.id} to={`/drafts/${draft.id}`} title={picks}>
                    <MatchColors colors={deck?.deckColors} known={deck?.deckColorsKnown} />
                    <span className="dense-text">
                      <EventLabel eventName={draft.eventName} lookup={setLookup} />
                    </span>
                    <span className="draft-run-results dense-num--muted">
                      {runMatches.length > 0 ? (
                        <ResultPips results={runMatches.map((match) => match.result)} label="Matches" />
                      ) : (
                        "—"
                      )}
                    </span>
                    <span className="dense-num">
                      {draft.wins != null && draft.losses != null ? (
                        <DraftWins
                          format={parseEventName(draft.eventName).category}
                          wins={draft.wins}
                          label={`${draft.wins}W–${draft.losses}L`}
                        />
                      ) : (
                        "—"
                      )}
                    </span>
                    <span className="dense-num dense-num--muted" title={formatDateTime(draft.startedAt)}>
                      {formatRelativeTime(draft.startedAt)}
                    </span>
                  </Link>
                );
              })}
            </div>
          ) : (
            <p className="state">No drafts tracked yet.</p>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <h3>Schedule</h3>
            <p>{sampleLabel} · local time</p>
          </div>
          <div className="dense-table split-table split-table--counted">
            <span className="dense-group">Day of week</span>
            {weekdays.map((bucket) => (
              <SplitRow key={bucket.key} label={bucket.label} record={bucket.record} matches={bucket.matches} />
            ))}
            <span className="dense-group">Time of day</span>
            {timeSlots.map((bucket) => (
              <SplitRow
                key={bucket.key}
                label={bucket.range}
                title={bucket.label}
                record={bucket.record}
                matches={bucket.matches}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
