import { useId } from "react";

import { EventLabel } from "./EventLabel";
import {
  draftReplayCoverage,
  draftSessionDurationSeconds,
  draftSessionRecord,
  draftSessionStatus,
  draftSessionStatusLabel,
} from "../lib/draftReport";
import { netGemsSummary } from "../lib/economy";
import { formatDuration, formatMediumDateTime, pct } from "../lib/format";
import type { DraftPick, DraftSession } from "../lib/types";
import { useEventSets } from "../lib/useEventSets";

/** A labelled column in the header strip: plain facts, or a headline result with a tone. */
function HeaderStat({
  label,
  value,
  detail,
  tone,
}: {
  label: string;
  value: string;
  detail?: string[];
  tone?: "positive" | "negative" | "neutral" | "unknown";
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {tone ? <strong className={`is-${tone}`}>{value}</strong> : value}
        {detail ? (
          <span className="draft-report-stat-detail">
            {/* Each part gets its own line beside the value; the dot is for screen readers. */}
            {detail.map((part, index) => (
              <span key={part}>
                {index > 0 ? <span className="visually-hidden"> · </span> : null}
                {part}
              </span>
            ))}
          </span>
        ) : null}
      </dd>
    </div>
  );
}

export function DraftSessionOverview({
  session,
  picks,
}: {
  session: DraftSession;
  picks: DraftPick[];
}) {
  const headingID = useId();
  const { lookup: setLookup } = useEventSets([session.eventName]);
  const status = draftSessionStatus(session);
  const record = draftSessionRecord(session);
  const duration = draftSessionDurationSeconds(session);
  const replayCoverage = draftReplayCoverage(picks);
  const loadedPickMismatch = session.picks !== picks.length;
  const incompleteReplay = replayCoverage.covered < replayCoverage.total;
  const netGems = netGemsSummary(session.economy);
  const matchesPlayed = record ? record.label !== "0–0" : false;

  const recordStat = record && matchesPlayed
    ? { value: record.label, detail: record.winRate == null ? "Result unavailable" : pct(record.winRate) }
    : { value: "—", detail: status === "in-progress" || record ? "No matches yet" : "Result unavailable" };

  const draftedIn = duration != null ? formatDuration(duration) : status === "in-progress" ? "Drafting now" : null;

  return (
    <section className="panel draft-report-overview" aria-labelledby={headingID}>
      <div className="draft-report-header">
        <div className="draft-report-heading">
          <div className="draft-report-kicker-row">
            <p className="draft-report-kicker">
              Draft #{session.id} · {session.isBotDraft ? "Bot pod" : "Human pod"}
            </p>
            <span className={`draft-report-status is-${status}`}>{draftSessionStatusLabel(status)}</span>
          </div>
          <h2 id={headingID}>
            <EventLabel eventName={session.eventName} lookup={setLookup} />
          </h2>
        </div>

        <dl className="draft-report-stats" aria-label="Draft summary">
          {session.startedAt ? <HeaderStat label="Started" value={formatMediumDateTime(session.startedAt)} /> : null}
          {draftedIn ? <HeaderStat label="Drafted in" value={draftedIn} /> : null}
          <HeaderStat
            label="Record"
            value={recordStat.value}
            detail={[recordStat.detail]}
            tone={recordStat.value === "—" ? "unknown" : "neutral"}
          />
          <HeaderStat label="Net gems" value={netGems.value} detail={netGems.detail} tone={netGems.tone} />
        </dl>
      </div>

      {loadedPickMismatch || incompleteReplay ? (
        <div className="draft-report-coverage" role="status">
          {loadedPickMismatch ? (
            <span>
              {picks.length} pick row{picks.length === 1 ? "" : "s"} loaded; the session reports {session.picks}.
            </span>
          ) : null}
          {incompleteReplay ? (
            <span>
              Pack contents recorded for {replayCoverage.covered} of {replayCoverage.total} loaded picks.
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
