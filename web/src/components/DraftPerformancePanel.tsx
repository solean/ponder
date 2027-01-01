import ReactECharts from "echarts-for-react";
import { useId, useMemo } from "react";

import { CHART_THEME_TOKENS } from "../lib/chartTheme";
import {
  buildDraftPerformance,
  draftPerformanceOptions,
  type DraftPerformanceFilter,
  type DraftPerformancePoint,
} from "../lib/draftPerformance";
import { eventDisplayName, parseEventName } from "../lib/events";
import { pct } from "../lib/format";
import { useTheme } from "../lib/theme";
import type { DraftSession } from "../lib/types";
import type { SetLookup } from "../lib/useEventSets";

const MONO_FONT = "IBM Plex Mono, Menlo, monospace";
const MIN_CHART_EVENTS = 3;

const shortDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

function recordLabel(wins: number, losses: number): string {
  return `${wins}–${losses}`;
}

type SeriesSpec = {
  name: string;
  value: (point: DraftPerformancePoint) => number | null;
  color: string;
  dashed: boolean;
  width: number;
};

/**
 * Rolling event win rate across draft sessions: every finished event adds a
 * point, and each line pools match results over a trailing window so a streak
 * shows up in "Last 10" long before it moves the all-time rate.
 */
export function DraftPerformancePanel({
  drafts,
  setLookup,
  filter,
}: {
  drafts: DraftSession[];
  setLookup: SetLookup;
  filter: DraftPerformanceFilter;
}) {
  const headingId = useId();
  const { mode, scheme } = useTheme();
  const chartTheme = CHART_THEME_TOKENS[`${scheme}-${mode}`];
  const { setCode, format } = filter;

  const options = useMemo(() => draftPerformanceOptions(drafts), [drafts]);
  const performance = useMemo(
    () => buildDraftPerformance(drafts, { setCode, format }),
    [drafts, setCode, format],
  );
  const { points } = performance;
  const latest = points[points.length - 1];

  const chartOption = useMemo(() => {
    if (points.length < MIN_CHART_EVENTS) return null;

    // Recent form (last 10) carries the story in the accent; last 50 is the
    // slower trend in the contrast hue. The all-time rate stays as a thin
    // reference so the level is still readable; the per-event bars underneath
    // show what each point is made of.
    const allSpecs: SeriesSpec[] = [
      { name: "All Events", value: (p) => p.all, color: chartTheme.axisText, dashed: true, width: 1.2 },
      { name: "Last 50 Events", value: (p) => p.rolling[50], color: chartTheme.contrast, dashed: false, width: 1.8 },
      { name: "Last 10 Events", value: (p) => p.rolling[10], color: chartTheme.accent, dashed: false, width: 2.4 },
    ];
    const specs = allSpecs.filter((spec) => points.some((point) => spec.value(point) != null));

    return {
      backgroundColor: "transparent",
      animationDuration: 320,
      aria: {
        enabled: true,
        description: "Pooled match win rate over trailing windows of draft events.",
      },
      grid: [
        { left: 56, right: 64, top: 44, height: 196 },
        { left: 56, right: 64, top: 258, height: 44 },
      ],
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      legend: {
        // One row at any width; wrapping would push the legend into the plot.
        type: "scroll",
        top: 6,
        icon: "roundRect",
        itemWidth: 14,
        itemHeight: 4,
        data: specs.map((spec) => spec.name).reverse(),
        textStyle: { color: chartTheme.axisText, fontFamily: MONO_FONT, fontSize: 11 },
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: chartTheme.tooltipBackground,
        borderColor: chartTheme.tooltipBorder,
        textStyle: { color: chartTheme.tooltipText, fontFamily: MONO_FONT, fontSize: 12 },
        axisPointer: { type: "line", lineStyle: { color: chartTheme.accent, opacity: 0.26 } },
        formatter: (params: any) => {
          const entries = Array.isArray(params) ? params : [params];
          const point = points[entries[0]?.dataIndex ?? -1];
          if (!point) return "";
          const parsed = parseEventName(point.eventName);
          const rows = entries
            .filter((entry: any) => entry.seriesType === "line" && entry.value != null)
            .map((entry: any) => `<span>${entry.marker}${entry.seriesName}: ${pct(entry.value)}</span>`);
          return [
            `<div style="display:grid;gap:4px;">`,
            `<strong>Event ${point.eventNumber}${point.dateValue != null ? ` · ${fullDate.format(point.dateValue)}` : ""}</strong>`,
            `<span>${eventDisplayName(parsed, setLookup(parsed.setCode))} · ${recordLabel(point.wins, point.losses)}${point.trophy ? " · Trophy" : ""}</span>`,
            ...rows,
            `</div>`,
          ].join("");
        },
      },
      xAxis: [
        {
        type: "category",
        boundaryGap: false,
        data: points.map((point) => String(point.eventNumber)),
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisTick: { show: false },
        axisLabel: { show: false },
        splitLine: { show: false },
      },
        {
        gridIndex: 1,
        type: "category",
        boundaryGap: false,
        // Keep each bar centred under its line point rather than inset to fit.
        containShape: false,
        data: points.map((point) => String(point.eventNumber)),
        axisLine: { lineStyle: { color: chartTheme.axisLine } },
        axisTick: { show: false },
        axisLabel: {
          color: chartTheme.axisText,
          fontFamily: MONO_FONT,
          hideOverlap: true,
          formatter: (_value: string, index: number) => {
            const dateValue = points[index]?.dateValue;
            return dateValue == null ? "" : shortDate.format(dateValue);
          },
        },
        splitLine: { show: false },
      },
      ],
      yAxis: [
        {
        type: "value",
        // Snap to 10% gridlines with a little headroom so lines never touch the frame.
        min: (extent: { min: number }) => Math.max(0, Math.floor((extent.min - 0.02) * 10) / 10),
        max: (extent: { max: number }) => Math.min(1, Math.ceil((extent.max + 0.02) * 10) / 10),
        interval: 0.1,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: chartTheme.axisText,
          fontFamily: MONO_FONT,
          formatter: (value: number) => `${Math.round(value * 100)}%`,
        },
        splitLine: { lineStyle: { color: chartTheme.axisLine, type: "dashed" } },
      },
        {
          gridIndex: 1,
          type: "value",
          min: 0,
          max: 7,
          interval: 7,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: {
            color: chartTheme.axisText,
            fontFamily: MONO_FONT,
            formatter: (value: number) => (value === 0 ? "" : `${value}W`),
          },
          splitLine: { show: false },
        },
      ],
      series: [
        ...specs.map((spec, index) => ({
        name: spec.name,
        type: "line",
        data: points.map((point) => spec.value(point)),
        smooth: false,
        showSymbol: false,
        symbol: "circle",
        symbolSize: 8,
        connectNulls: false,
        color: spec.color,
        lineStyle: { color: spec.color, width: spec.width, type: spec.dashed ? "dashed" : "solid" },
        emphasis: { focus: "series" },
        endLabel: {
          show: true,
          color: chartTheme.tooltipText,
          fontFamily: MONO_FONT,
          fontSize: 11,
          formatter: (entry: any) => (entry.value == null ? "" : pct(entry.value)),
        },
        labelLayout: { moveOverlap: "shiftY" },
        z: 2 + index,
        ...(index === specs.length - 1
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                label: { show: false },
                lineStyle: { color: chartTheme.axisText, type: "solid", width: 1, opacity: 0.45 },
                data: [{ yAxis: 0.5 }],
              },
            }
          : {}),
      })),
        {
          name: "Event wins",
          type: "bar",
          // The first and last bars overhang the plot by half their width.
          clip: false,
          xAxisIndex: 1,
          yAxisIndex: 1,
          barCategoryGap: "22%",
          silent: true,
          data: points.map((point) => ({
            value: Math.max(point.wins, 0.25),
            itemStyle: {
              color: point.trophy ? chartTheme.accent : chartTheme.axisText,
              opacity: point.trophy ? 1 : 0.45,
            },
          })),
        },
      ],
    };
  }, [chartTheme, points, setLookup]);

  if (options.sets.length === 0 && options.formats.length === 0) {
    return null;
  }

  const winRate = performance.wins + performance.losses > 0
    ? performance.wins / (performance.wins + performance.losses)
    : null;
  const rates = [
    { label: "Last 10 events", rate: latest?.rolling[10] ?? null },
    { label: "Last 50 events", rate: latest?.rolling[50] ?? null },
    { label: "All events", rate: winRate },
  ];
  // The most recent rate there is leads the row; windows without enough events
  // yet go last.
  const leadingRate = rates.find(({ rate }) => rate != null);
  const rateChips = (known: boolean) =>
    rates
      .filter(({ rate }) => (rate != null) === known)
      .map((item) => (
        <div
          key={item.label}
          className={`rank-chip${item === leadingRate ? " rank-chip--selected" : ""}${known ? "" : " is-empty"}`}
        >
          <span>{item.label}</span>
          <strong>{item.rate == null ? "—" : pct(item.rate)}</strong>
        </div>
      ));

  return (
    <section className="panel" aria-labelledby={headingId}>
      <div className="panel-head rank-toolbar">
        <div>
          <h3 id={headingId}>Event Win Rate</h3>
        </div>
      </div>

      {points.length > 0 ? (
        <div className="rank-summary draft-rate-summary">
          {rateChips(true)}
          <div className="rank-chip">
            <span>Match record</span>
            <strong>{recordLabel(performance.wins, performance.losses)}</strong>
          </div>
          <div className="rank-chip">
            <span>Events</span>
            <strong>{points.length}</strong>
          </div>
          <div className="rank-chip">
            <span>Trophies</span>
            <strong>
              {performance.trophies} · {pct(performance.trophies / points.length)}
            </strong>
          </div>
          {rateChips(false)}
        </div>
      ) : null}

      <div className={`rank-chart-frame ${chartOption ? "" : "rank-chart-frame--sparse"}`}>
        {points.length === 0 ? (
          <p className="state">No finished draft events match these filters.</p>
        ) : chartOption ? (
          <ReactECharts
            key={`${scheme}-${mode}`}
            option={chartOption}
            notMerge
            style={{ height: 340 }}
          />
        ) : (
          <p className="state">
            {`Only ${points.length} finished event${points.length === 1 ? "" : "s"} here so far — the chart unlocks at ${MIN_CHART_EVENTS}.`}
          </p>
        )}
      </div>
    </section>
  );
}
