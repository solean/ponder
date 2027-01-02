import ReactECharts from "echarts-for-react";
import { useId, useMemo } from "react";

import { eventDisplayName, parseEventName } from "../lib/events";
import { formatDateTime } from "../lib/format";
import { rankBadgeUrl } from "../lib/rankBadgeAssets";
import { useEventSets } from "../lib/useEventSets";
import { RankSymbol } from "./RankSymbol";
import {
  buildGraphPoints,
  fillMissingRankClasses,
  LADDER_CONFIG,
  rankPromotionsFor,
  seasonBoundariesFor,
  tierLabelAt,
  type Ladder,
  type RankProgressSeries,
  type SeasonView,
} from "../lib/rankProgress";
import { CHART_THEME_TOKENS } from "../lib/chartTheme";
import { useTheme } from "../lib/theme";
import type { RankHistoryPoint } from "../lib/types";

function formatSnapshotLabel(count: number): string {
  return `${count} ranked snapshot${count === 1 ? "" : "s"}`;
}

function describeSeries(series: RankProgressSeries): string {
  if (series.seasonView === "all") {
    return `All seasons • ${formatSnapshotLabel(series.points.length)} across ${series.seasonOrdinals.length} season${series.seasonOrdinals.length === 1 ? "" : "s"}`;
  }

  return `Season ${series.seasonOrdinal} • ${formatSnapshotLabel(series.points.length)}`;
}

function emptyStateMessage(seasonView: SeasonView): string {
  switch (seasonView) {
    case "previous":
      return "No previous season snapshots available for this ladder yet.";
    case "all":
      return "No rank snapshots available for this ladder yet.";
    default:
      return "No rank snapshots available for the current season yet.";
  }
}

/** The ladder's rank over time, for the ladder and season the page has selected. */
export function RankProgressPanel({
  history,
  ladder,
  seasonView,
}: {
  history: RankHistoryPoint[];
  ladder: Ladder;
  seasonView: SeasonView;
}) {
  const headingId = useId();
  const { mode, scheme } = useTheme();
  const { lookup: setLookup } = useEventSets(history.map((point) => point.eventName));

  // Arena often omits the rank-class string; anchor missing classes to the
  // explicit ones within each season so tiers label correctly.
  const filledData = useMemo(() => fillMissingRankClasses(history), [history]);

  const series = useMemo(
    () => buildGraphPoints(filledData, ladder, seasonView),
    [filledData, ladder, seasonView],
  );
  const latestPoint = series ? series.points[series.points.length - 1] : null;
  const firstPoint = series?.points[0];
  const currentRank = latestPoint ? latestPoint.rankLabel : "Unranked";
  const currentRecord = series?.record ? `${series.record.wins}W-${series.record.losses}L` : null;
  const rankMoved = firstPoint != null && latestPoint != null && firstPoint.rankLabel !== latestPoint.rankLabel;
  const promotions = useMemo(
    () => (series ? rankPromotionsFor(series.points, ladder) : []),
    [ladder, series],
  );
  const seasonBoundaries = useMemo(
    () => (series?.seasonView === "all" ? seasonBoundariesFor(series.points) : []),
    [series],
  );
  const chartTheme = CHART_THEME_TOKENS[`${scheme}-${mode}`];

  // A sparse line reads as noise unless it contains a rank-up worth showing.
  const hasChartableTrend = (series?.points.length ?? 0) >= 3 || promotions.length > 0;

  const chartOption = useMemo(
    () =>
      series && latestPoint
        ? {
          backgroundColor: "transparent",
          animationDuration: 320,
          grid: { left: 72, right: 28, top: 28, bottom: 46 },
          tooltip: {
            trigger: "axis",
            backgroundColor: chartTheme.tooltipBackground,
            borderColor: chartTheme.tooltipBorder,
            textStyle: {
              color: chartTheme.tooltipText,
              fontFamily: "IBM Plex Mono, Menlo, monospace",
              fontSize: 12,
            },
            axisPointer: {
              type: "line",
              lineStyle: { color: chartTheme.accent, opacity: 0.26 },
            },
            formatter: (params: any) => {
              const entries = Array.isArray(params) ? params : [params];
              const point =
                entries.find((entry: any) => entry?.seriesName === "Rank progress")?.data ??
                entries[0]?.data;
              if (!point) return "";
              const resultLabel =
                point.result === "win" ? "Win" : point.result === "loss" ? "Loss" : "Unknown";
              const timestamp = point.observedAt || point.endedAt;
              const parsedEvent = parseEventName(point.eventName);
              const eventLabel = eventDisplayName(parsedEvent, setLookup(parsedEvent.setCode));
              return [
                `<div style="display:grid;gap:4px;">`,
                `<strong>${point.rankLabel}</strong>`,
                point.isPromotion
                  ? `<span style="color:${chartTheme.promotion};font-weight:600;">Rank increased to ${point.rankClass}</span>`
                  : "",
                `<span>Season ${point.seasonOrdinal} • Match ${point.matchNumber} • ${resultLabel}</span>`,
                `<span>${eventLabel} vs ${point.opponent || "Unknown"}</span>`,
                `<span>${formatDateTime(timestamp)}</span>`,
                `</div>`,
              ].join("");
            },
          },
          xAxis: {
            type: "value",
            min: 1,
            max: Math.max(series.points.length, 1),
            splitNumber: Math.min(Math.max(Math.floor(series.points.length / 4), 4), 8),
            axisLine: { lineStyle: { color: chartTheme.axisLine } },
            axisTick: { show: false },
            axisLabel: {
              color: chartTheme.axisText,
              fontFamily: "IBM Plex Mono, Menlo, monospace",
              formatter: (value: number) => {
                if (value === 1 || value === series.points.length || value % 5 === 0) {
                  return `${Math.round(value)}`;
                }
                return "";
              },
            },
            splitLine: { show: false },
          },
          yAxis: {
            type: "value",
            min: Math.max(0, Math.floor(Math.min(...series.points.map((point) => point.score)))),
            max: Math.min(
              LADDER_CONFIG[ladder].tiers.length - 0.001,
              Math.ceil(Math.max(...series.points.map((point) => point.score))) + 0.25,
            ),
            interval: 1,
            axisLine: { show: false },
            axisTick: { show: false },
            axisLabel: {
              color: chartTheme.axisText,
              fontFamily: "IBM Plex Mono, Menlo, monospace",
              margin: 14,
              formatter: (value: number) => tierLabelAt(value, ladder),
            },
            splitLine: {
              lineStyle: {
                color: chartTheme.splitLine,
                type: "solid",
              },
            },
          },
          series: [
            {
              name: "Rank progress",
              type: "line",
              data: series.points.map((point) => ({
                ...point,
                isPromotion: promotions.includes(point),
                value: [point.matchNumber, point.score],
              })),
              smooth: false,
              showSymbol: true,
              symbol: "circle",
              symbolSize: 8,
              lineStyle: {
                color: chartTheme.accent,
                width: 2.4,
                shadowBlur: 10,
                shadowColor: chartTheme.accentGlow,
              },
              itemStyle: {
                color: chartTheme.accent,
                borderColor: chartTheme.pointBorder,
                borderWidth: 1.5,
                shadowBlur: 8,
                shadowColor: chartTheme.accentGlow,
              },
              areaStyle: {
                color: {
                  type: "linear",
                  x: 0,
                  y: 0,
                  x2: 0,
                  y2: 1,
                  colorStops: [
                    { offset: 0, color: chartTheme.accentSoft },
                    { offset: 1, color: chartTheme.accentFaint },
                  ],
                },
              },
              markLine: seasonBoundaries.length > 0
                ? {
                  silent: true,
                  animation: false,
                  symbol: ["none", "none"],
                  lineStyle: {
                    color: chartTheme.axisText,
                    opacity: 0.45,
                    type: "dashed",
                    width: 1,
                  },
                  label: {
                    position: "end",
                    color: chartTheme.axisText,
                    fontFamily: "IBM Plex Mono, Menlo, monospace",
                    fontSize: 11,
                  },
                  data: seasonBoundaries.map((boundary) => ({
                    xAxis: boundary.matchNumber,
                    label: { formatter: `S${boundary.seasonOrdinal}` },
                  })),
                }
                : undefined,
            },
            {
              name: "Current rank",
              type: "scatter",
              data: [
                {
                  ...latestPoint,
                  value: [latestPoint.matchNumber, latestPoint.score],
                },
              ],
              symbolSize: 12,
              itemStyle: {
                color: chartTheme.accent,
                borderColor: chartTheme.hoverBorder,
                borderWidth: 2,
                shadowBlur: 18,
                shadowColor: chartTheme.accentGlow,
              },
              z: 5,
            },
            {
              name: "Rank increase",
              type: "scatter",
              data: promotions.map((point) => ({
                ...point,
                value: [point.matchNumber, point.score],
              })),
              symbol: "circle",
              symbolSize: 11,
              itemStyle: {
                color: chartTheme.promotion,
                borderColor: chartTheme.hoverBorder,
                borderWidth: 2,
                shadowBlur: 12,
                shadowColor: chartTheme.promotionGlow,
              },
              z: 7,
            },
            {
              name: "Rank badge",
              type: "scatter",
              data: promotions.flatMap((point) => {
                const badgeUrl = rankBadgeUrl(ladder, point.resolvedRankClass ?? "");
                return badgeUrl
                  ? [
                    {
                      ...point,
                      value: [point.matchNumber, point.score],
                      symbol: `image://${badgeUrl}`,
                    },
                  ]
                  : [];
              }),
              symbolSize: 48,
              symbolOffset: [0, 32],
              tooltip: { show: false },
              silent: true,
              z: 8,
            },
          ],
        }
        : null,
    [chartTheme, ladder, latestPoint, promotions, seasonBoundaries, series, setLookup],
  );

  const readyState =
    series && latestPoint && chartOption
      ? {
          chartOption,
          latestPoint,
          firstPoint,
          series,
        }
      : null;

  return (
    <section className="panel rank-panel" aria-labelledby={headingId}>
      <div className="panel-head">
        <h3 id={headingId}>Rank progress</h3>
        {series ? <p>{describeSeries(series)}</p> : null}
      </div>

      {readyState ? (
        <div className="rank-summary">
          <div className="rank-chip rank-chip--selected">
            <span>{LADDER_CONFIG[ladder].label} · Trend</span>
            <div className="rank-chip-value">
              <RankSymbol ladder={ladder} rank={readyState.series.latestState} />
              <strong>{currentRank}</strong>
            </div>
          </div>
          {rankMoved ? (
            <div className="rank-chip">
              <span>{seasonView === "all" ? "Span" : "Path"}</span>
              <strong>
                {`${readyState.firstPoint?.rankLabel} to ${readyState.latestPoint.rankLabel}`}
              </strong>
            </div>
          ) : null}
          {currentRecord ? (
            <div className="rank-chip">
              <span>{seasonView === "all" ? "Total Record" : "Season Record"}</span>
              <strong>{currentRecord}</strong>
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className={`rank-chart-frame ${hasChartableTrend ? "" : "rank-chart-frame--sparse"}`}
      >
        {!readyState ? <p className="state">{emptyStateMessage(seasonView)}</p> : null}
        {readyState && !hasChartableTrend ? (
          <p className="state">
            {`Only ${formatSnapshotLabel(readyState.series.points.length)} so far — the trend chart unlocks at 3.`}
          </p>
        ) : null}
        {readyState && hasChartableTrend ? (
          <ReactECharts
            key={`${ladder}-${seasonView}-${scheme}-${mode}`}
            option={readyState.chartOption}
            style={{ height: 320 }}
          />
        ) : null}
      </div>
    </section>
  );
}
