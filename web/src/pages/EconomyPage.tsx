import ReactECharts from "echarts-for-react";
import { useQuery } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import { Link } from "react-router-dom";

import { LoadingMessage } from "../components/LoadingMessage";
import { EventLabel } from "../components/EventLabel";
import { QueryErrorState } from "../components/ErrorState";
import { PageHeader } from "../components/PageHeader";
import { ScrollRegion } from "../components/ScrollRegion";
import { api } from "../lib/api";
import { useQueryError } from "../lib/useQueryError";
import {
  eventEntryLabel as entryLabel,
  eventRewardLabel as rewardLabel,
  formatEconomyDelta as formatDelta,
  groupEventRuns,
} from "../lib/economy";
import { formatDateTime, formatRelativeTime } from "../lib/format";
import { useEventSets } from "../lib/useEventSets";
import { useTheme } from "../lib/theme";
import type { EventRunEconomy } from "../lib/types";

const integerFormatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimalFormatter = new Intl.NumberFormat(undefined, {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const shortDateFormatter = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
});

// Rare and mythic are the scarce wildcards; common and uncommon rarely gate a deck.
const SCARCE_WILDCARDS: Array<{ key: "rare" | "mythic"; label: string }> = [
  { key: "rare", label: "Rare" },
  { key: "mythic", label: "Mythic" },
];

function deltaTone(value: number): string {
  if (value > 0) return "economy-delta economy-delta--positive";
  if (value < 0) return "economy-delta economy-delta--negative";
  return "economy-delta";
}

function confidenceBadge(confidence: EventRunEconomy["linkConfidence"]): ReactNode {
  if (confidence === "exact") {
    return <span className="analytics-confidence is-exact">exact</span>;
  }
  if (confidence === "inferred") {
    return (
      <span
        className="analytics-confidence is-derived"
        title="Rewards were matched to this run by time proximity, not an exact log reference."
      >
        inferred
      </span>
    );
  }
  return (
    <span className="analytics-confidence" title="No reward data was captured for this run.">
      no data
    </span>
  );
}

export function EconomyPage() {
  const { mode, scheme } = useTheme();
  const pageQuery = useQuery({
    queryKey: ["economy"],
    queryFn: api.economy,
    refetchInterval: 60_000,
  });
  const { data, isLoading } = pageQuery;
  const pageError = useQueryError(pageQuery);

  const eventRuns = data?.eventRuns ?? [];
  const eventGroups = useMemo(() => groupEventRuns(data?.eventRuns ?? []), [data?.eventRuns]);
  const { lookup: setLookup } = useEventSets(eventRuns.map((run) => run.eventName));
  const chartPoints = useMemo(
    () =>
      (data?.history ?? []).flatMap((snapshot) => {
        const timestamp = new Date(snapshot.observedAt).getTime();
        return Number.isFinite(timestamp) ? [{ snapshot, timestamp }] : [];
      }),
    [data?.history],
  );
  const chartOption = useMemo(() => {
    if (chartPoints.length < 2) return null;
    const dark = mode === "dark";
    const textColor = dark ? "#b8aaa0" : "#5f5148";
    const lineColor = dark ? "rgba(255,255,255,0.10)" : "rgba(30,20,12,0.12)";
    const tooltipBackground = dark ? "rgba(12, 10, 9, 0.97)" : "rgba(255, 252, 248, 0.98)";
    const tooltipBorder = dark ? "rgba(255, 255, 255, 0.20)" : "rgba(35, 25, 18, 0.20)";
    return {
      animation: false,
      aria: {
        enabled: true,
        description: "Gold and gem balances over time.",
      },
      color: ["#e69f00", "#56b4e9"],
      grid: { top: 34, right: 56, bottom: 34, left: 58 },
      legend: {
        top: 0,
        textStyle: { color: textColor, fontFamily: "Inter, sans-serif" },
      },
      tooltip: {
        trigger: "axis",
        backgroundColor: tooltipBackground,
        borderColor: tooltipBorder,
        textStyle: { color: dark ? "#f4ece5" : "#291f19" },
        valueFormatter: (value: number) => integerFormatter.format(value),
      },
      xAxis: {
        type: "time",
        boundaryGap: false,
        axisLine: { lineStyle: { color: lineColor } },
        axisLabel: {
          color: textColor,
          formatter: (value: number) => shortDateFormatter.format(new Date(value)),
        },
        splitLine: { show: false },
      },
      yAxis: [
        {
          type: "value",
          name: "Gold",
          nameTextStyle: { color: textColor },
          axisLabel: { color: textColor, formatter: (value: number) => integerFormatter.format(value) },
          splitLine: { lineStyle: { color: lineColor } },
        },
        {
          type: "value",
          name: "Gems",
          nameTextStyle: { color: textColor },
          axisLabel: { color: textColor, formatter: (value: number) => integerFormatter.format(value) },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: "Gold",
          type: "line",
          showSymbol: chartPoints.length < 16,
          symbolSize: 7,
          lineStyle: { width: 2.5 },
          data: chartPoints.map(({ snapshot, timestamp }) => [timestamp, snapshot.gold]),
        },
        {
          name: "Gems",
          type: "line",
          yAxisIndex: 1,
          showSymbol: chartPoints.length < 16,
          symbolSize: 7,
          lineStyle: { width: 2.5 },
          data: chartPoints.map(({ snapshot, timestamp }) => [timestamp, snapshot.gems]),
        },
      ],
    };
  }, [chartPoints, mode]);

  if (pageError.error) {
    return (
      <div className="stack-lg economy-page">
        <PageHeader title="Economy" />
        <QueryErrorState view={pageError} size="page" />
      </div>
    );
  }
  if (isLoading) return <LoadingMessage page>Loading economy data…</LoadingMessage>;

  const latest = data?.latest;
  if (!latest) {
    return (
      <div className="stack-lg economy-page">
        <PageHeader title="Economy" />
        <section className="panel empty-panel">
          <h3>No economy snapshots yet</h3>
          <p>
            Import an Arena log containing an <code>InventoryInfo</code> response. Ponder will then
            track gold, gems, wildcards, vault progress, and boosters automatically.
          </p>
          <Link to="/settings" className="control-button">
            Import Arena Logs
          </Link>
        </section>
      </div>
    );
  }

  const previous = data.history.length > 1 ? data.history[data.history.length - 2] : null;

  return (
    <div className="stack-lg economy-page">
      <PageHeader
        title="Economy"
        meta={`${integerFormatter.format(data.history.length)} snapshots tracked`}
        actions={
          <div className="economy-freshness">
            <span>Last snapshot</span>
            <strong title={formatDateTime(latest.observedAt)}>
              {latest.observedAt ? formatRelativeTime(latest.observedAt) : "time unavailable"}
            </strong>
          </div>
        }
      />

      <section className="metrics-grid" aria-label="Current economy balances">
        <article className="metric-card economy-metric economy-metric--gold">
          <p>Gold</p>
          <div className="metric-value">{integerFormatter.format(latest.gold)}</div>
          <small className={previous ? deltaTone(latest.gold - previous.gold) : "metric-sub"}>
            {previous ? `${formatDelta(latest.gold - previous.gold)} since prior snapshot` : "current balance"}
          </small>
        </article>
        <article className="metric-card economy-metric economy-metric--gems">
          <p>Gems</p>
          <div className="metric-value">{integerFormatter.format(latest.gems)}</div>
          <small className={previous ? deltaTone(latest.gems - previous.gems) : "metric-sub"}>
            {previous ? `${formatDelta(latest.gems - previous.gems)} since prior snapshot` : "current balance"}
          </small>
        </article>
        <article className="metric-card economy-metric">
          <p>Vault progress</p>
          <div className="metric-value">{decimalFormatter.format(latest.vaultProgress / 10)}%</div>
          <div className="economy-progress" aria-hidden="true">
            <span style={{ width: `${Math.min(latest.vaultProgress / 10, 100)}%` }} />
          </div>
          {latest.vaultProgress >= 1000 ? <small className="metric-sub">vault ready to open</small> : null}
        </article>
        <article className="metric-card economy-metric">
          <p>Wildcards</p>
          <div className="economy-wildcard-pair">
            {SCARCE_WILDCARDS.map(({ key, label }) => {
              const delta = previous ? latest.wildcards[key] - previous.wildcards[key] : 0;
              return (
                <div key={key} className={`economy-wildcard economy-wildcard--${key}`}>
                  <span className="rarity-gem" aria-hidden="true" />
                  <div>
                    <div className="metric-value">{integerFormatter.format(latest.wildcards[key])}</div>
                    <small className={previous ? deltaTone(delta) : "metric-sub"}>
                      {label}
                      {previous && delta !== 0 ? ` ${formatDelta(delta)}` : ""}
                    </small>
                  </div>
                </div>
              );
            })}
          </div>
        </article>
      </section>

      <section className="panel economy-chart-panel" aria-labelledby="balance-history-heading">
        <div className="panel-head">
          <div>
            <h3 id="balance-history-heading">Balance history</h3>
          </div>
        </div>
        {chartOption ? (
          <ReactECharts
            key={`${scheme}-${mode}`}
            option={chartOption}
            style={{ height: 320 }}
            opts={{ renderer: "svg" }}
          />
        ) : (
          <p className="state">A second timestamped snapshot will unlock the balance chart.</p>
        )}
      </section>

      <section className="panel" aria-labelledby="event-value-heading">
        <div className="panel-head">
          <div>
            <h3 id="event-value-heading">Event value</h3>
          </div>
        </div>
        {eventRuns.length > 0 ? (
          <div className="economy-event-sections">
            {eventGroups.length > 1 || (eventGroups.length === 1 && eventGroups[0].runs > 1) ? (
              <section aria-labelledby="event-totals-heading">
                <h4 id="event-totals-heading">Totals by event</h4>
                <ScrollRegion className="table-wrap" labelledBy="event-totals-heading">
                  <table className="data-table compact">
                    <thead>
                      <tr>
                        <th scope="col">Event</th>
                        <th scope="col">Runs</th>
                        <th scope="col">Record</th>
                        <th scope="col">Avg wins</th>
                        <th scope="col">Net gold</th>
                        <th scope="col">Net gems</th>
                        <th scope="col">Packs</th>
                        <th scope="col">Covered entry</th>
                      </tr>
                    </thead>
                    <tbody>
                      {eventGroups.map((group) => (
                        <tr key={group.key}>
                          <td>{group.label}</td>
                          <td>{integerFormatter.format(group.runs)}</td>
                          <td>
                            {integerFormatter.format(group.totalWins)}–{integerFormatter.format(group.totalLosses)}
                          </td>
                          <td>{decimalFormatter.format(group.totalWins / group.runs)}</td>
                          <td className={deltaTone(group.netGold)}>{formatDelta(group.netGold)}</td>
                          <td className={deltaTone(group.netGems)}>{formatDelta(group.netGems)}</td>
                          <td>{group.packs > 0 ? integerFormatter.format(group.packs) : "—"}</td>
                          <td>
                            {group.runsWithRewardData > 0
                              ? `${group.runsCoveredEntry} of ${group.runsWithRewardData}`
                              : "no reward data"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </ScrollRegion>
              </section>
            ) : null}
            <section aria-labelledby="event-runs-heading">
              <h4 id="event-runs-heading">Individual runs</h4>
              <ScrollRegion className="table-wrap economy-runs-scroll" labelledBy="event-runs-heading">
                <table className="data-table compact economy-runs-table">
                  <thead>
                    <tr>
                      <th scope="col">Event</th>
                      <th scope="col">Record</th>
                      <th scope="col">Entry</th>
                      <th scope="col">Rewards</th>
                      <th scope="col">Net gold</th>
                      <th scope="col">Net gems</th>
                      <th scope="col">Data</th>
                    </tr>
                  </thead>
                  <tbody>
                    {eventRuns.map((run) => (
                      <tr key={run.id}>
                        <td title={run.startedAt ? formatDateTime(run.startedAt) : run.eventName}>
                          <EventLabel eventName={run.eventName} lookup={setLookup} />
                        </td>
                        <td>
                          {integerFormatter.format(run.wins)}–{integerFormatter.format(run.losses)}
                        </td>
                        <td>{entryLabel(run)}</td>
                        <td>{rewardLabel(run)}</td>
                        <td className={deltaTone(run.netGold)}>{formatDelta(run.netGold)}</td>
                        <td className={deltaTone(run.netGems)}>{formatDelta(run.netGems)}</td>
                        <td>{confidenceBadge(run.linkConfidence)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ScrollRegion>
            </section>
          </div>
        ) : (
          <p className="state">
            No paid event runs tracked yet. Join a draft or other paid event and its entry cost and
            prizes will appear here.
          </p>
        )}
      </section>
    </div>
  );
}
