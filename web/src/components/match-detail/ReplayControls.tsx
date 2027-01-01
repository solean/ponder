import { scrubberRoundLabel, selectScrubberLabels } from "../../lib/replay/scrubberLabels";
import { ReplayEventDetails, replayExpandableDetails } from "./ReplayEventDetails";
import { replayTapFolds } from "../../lib/replay/tapFolds";
import { replayFrameMatches, type ReplayCategory } from "../../lib/replay/navigation";
import { Select, type SelectOption } from "../Select";
import { Fragment, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { REPLAY_PHASES, replayActiveSide, replayPhaseKey, replayTurnChipLabel } from "../../lib/replay/turnBand";
import {
  buildReplayBeat,
  replayFrameMomentLabel,
  replayLifeSeriesDomain,
  replayTurnLabel,
  type ReplayBeat,
  type ReplayBoardCensus,
  type ReplayKeyMoment,
  type ReplayLifePoint,
  type ReplayRelationshipIndex,
  type ReplayTickKind,
  type ReplayTurnBoundary,
} from "../../lib/replay";
import { REPLAY_SPEED_OPTIONS } from "../../lib/replay/useReplayPlayer";
import type { MatchReplayFrame } from "../../lib/types";

const REPLAY_CATEGORY_OPTIONS: SelectOption<ReplayCategory>[] = [
  { value: "all", label: "All events" },
  { value: "spells", label: "Spells", dividerBefore: true },
  { value: "combat", label: "Combat" },
  { value: "removal", label: "Removal" },
];

const SCRUBBER_VIEW_W = 1000;

const SCRUBBER_VIEW_H = 64;

const SCRUBBER_LIFE_TOP = 7;

const SCRUBBER_LIFE_H = 31;

const SCRUBBER_TICK_TOP = 43;

const SCRUBBER_TICK_BOTTOM = 51;

/** Game-state summary shown while hovering the scrubber. */
export type ReplayScrubberSnapshot = {
  momentLabel: string;
  stepLabel: string;
  selfLife: number | null;
  opponentLife: number | null;
  selfLifeDelta: number | null;
  opponentLifeDelta: number | null;
  census: ReplayBoardCensus;
  beat: ReplayBeat;
};

function scrubberSnapshotAriaText(snapshot: ReplayScrubberSnapshot): string {
  const life = (value: number | null) =>
    value == null ? "unknown" : `${value}`;
  return `${snapshot.momentLabel} — you ${life(snapshot.selfLife)} life, opponent ${life(snapshot.opponentLife)} life`;
}

function MatchReplayScrubberLife({
  side,
  life,
  delta,
}: {
  side: "self" | "opponent";
  life: number | null;
  delta: number | null;
}) {
  return (
    <span className={`match-replay-scrubber-tooltip-life is-${side}`}>
      <span className="match-replay-scrubber-tooltip-life-label">
        {side === "self" ? "You" : "Opp"}
      </span>
      <strong>{life ?? "—"}</strong>
      {delta !== null ? (
        <span
          className={`match-replay-scrubber-tooltip-delta ${delta > 0 ? "is-up" : "is-down"}`}
        >
          {delta > 0 ? `+${delta}` : delta}
        </span>
      ) : null}
    </span>
  );
}

const SCRUBBER_CENSUS_COLUMNS = [
  { key: "creatures", label: "Crea" },
  { key: "power", label: "Pwr" },
  { key: "lands", label: "Land" },
  { key: "hand", label: "Hand" },
  { key: "graveyard", label: "Grave" },
] as const;

function MatchReplayScrubberTooltip({
  snapshot,
}: {
  snapshot: ReplayScrubberSnapshot;
}) {
  return (
    <>
      <p className="match-replay-scrubber-tooltip-head">
        <strong>{snapshot.momentLabel}</strong>
        <span>{snapshot.stepLabel}</span>
      </p>
      <div className="match-replay-scrubber-tooltip-lifes">
        <MatchReplayScrubberLife
          side="self"
          life={snapshot.selfLife}
          delta={snapshot.selfLifeDelta}
        />
        <MatchReplayScrubberLife
          side="opponent"
          life={snapshot.opponentLife}
          delta={snapshot.opponentLifeDelta}
        />
      </div>
      <div className="match-replay-scrubber-tooltip-census" role="presentation">
        <span className="match-replay-scrubber-tooltip-cell is-head" />
        {SCRUBBER_CENSUS_COLUMNS.map((column) => (
          <span
            key={`head-${column.key}`}
            className="match-replay-scrubber-tooltip-cell is-head"
          >
            {column.label}
          </span>
        ))}
        {(["self", "opponent"] as const).map((side) => (
          <Fragment key={side}>
            <span
              className={`match-replay-scrubber-tooltip-cell is-side is-${side}`}
            >
              {side === "self" ? "You" : "Opp"}
            </span>
            {SCRUBBER_CENSUS_COLUMNS.map((column) => (
              <span
                key={`${side}-${column.key}`}
                className="match-replay-scrubber-tooltip-cell"
              >
                {snapshot.census[side][column.key] ?? "—"}
              </span>
            ))}
          </Fragment>
        ))}
      </div>
      <p className="match-replay-scrubber-tooltip-beat">
        {snapshot.beat.text}
        {snapshot.beat.note ? ` · ${snapshot.beat.note}` : ""}
      </p>
    </>
  );
}

export function MatchReplayScrubber({
  length,
  index,
  onSeek,
  turnBoundaries,
  itemLabel,
  lifeSeries,
  tickKinds,
  keyMoments,
  snapshotForIndex,
  playDraw,
}: {
  playDraw?: "play" | "draw" | "";
  length: number;
  index: number;
  onSeek: (index: number) => void;
  turnBoundaries: ReplayTurnBoundary[];
  itemLabel: "step" | "action";
  lifeSeries?: ReplayLifePoint[];
  tickKinds?: ReplayTickKind[];
  keyMoments?: ReplayKeyMoment[];
  snapshotForIndex?: (index: number) => ReplayScrubberSnapshot | null;
}) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const labelsRef = useRef<HTMLDivElement | null>(null);
  const [labelPositions, setLabelPositions] = useState<Map<number, number>>(new Map());
  useLayoutEffect(() => {
    const track = trackRef.current;
    const labels = labelsRef.current;
    if (!track || !labels) return;
    const measure = () => {
      const candidates = Array.from(labels.children).map((element) => ({
        index: Number((element as HTMLElement).dataset.index),
        width: element.getBoundingClientRect().width,
      }));
      setLabelPositions(selectScrubberLabels(candidates, Math.max(0, length - 1), track.getBoundingClientRect().width));
    };
    measure();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    observer?.observe(track);
    let disposed = false;
    document.fonts?.ready.then(() => { if (!disposed) measure(); });
    return () => { disposed = true; observer?.disconnect(); };
  }, [length, turnBoundaries, playDraw]);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const lastIndex = length > 0 ? length - 1 : 0;

  const xOf = (i: number) =>
    lastIndex > 0 ? (i / lastIndex) * SCRUBBER_VIEW_W : 0;
  const pctOf = (i: number) => (lastIndex > 0 ? (i / lastIndex) * 100 : 0);

  const domain =
    lifeSeries && lifeSeries.length > 0
      ? replayLifeSeriesDomain(lifeSeries)
      : null;
  const yOf = (value: number) => {
    if (!domain) {
      return SCRUBBER_LIFE_TOP + SCRUBBER_LIFE_H;
    }
    const span = domain.max - domain.min || 1;
    return (
      SCRUBBER_LIFE_TOP + (1 - (value - domain.min) / span) * SCRUBBER_LIFE_H
    );
  };
  const lifePath = (side: "self" | "opponent") => {
    if (!lifeSeries) {
      return "";
    }
    const points: string[] = [];
    lifeSeries.forEach((point, i) => {
      const value = point[side];
      if (typeof value === "number") {
        points.push(`${xOf(i).toFixed(1)},${yOf(value).toFixed(2)}`);
      }
    });
    return points.join(" ");
  };

  const indexFromClientX = (clientX: number): number | null => {
    const element = trackRef.current;
    if (!element) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width <= 0) {
      return null;
    }
    const fraction = Math.max(
      0,
      Math.min(1, (clientX - rect.left) / rect.width),
    );
    return Math.round(fraction * lastIndex);
  };

  const seekFromClientX = (clientX: number) => {
    const nextIndex = indexFromClientX(clientX);
    if (nextIndex !== null) {
      onSeek(nextIndex);
    }
  };

  // Hover previews without seeking; hidden mid-drag because the real board
  // below is already following the pointer.
  const hoverSnapshot =
    snapshotForIndex && hoverIndex !== null && !isScrubbing
      ? snapshotForIndex(hoverIndex)
      : null;
  const hoverPct = hoverIndex !== null ? pctOf(hoverIndex) : 0;
  const hoverAlign =
    hoverPct < 14 ? "is-align-start" : hoverPct > 86 ? "is-align-end" : "";
  const currentSnapshot = snapshotForIndex ? snapshotForIndex(index) : null;

  return (
    <div className="match-replay-scrubber">
      <div
        ref={trackRef}
        className={`match-replay-scrubber-track ${isScrubbing ? "is-scrubbing" : ""}`}
        onPointerMove={(event) => {
          if (isScrubbing) {
            seekFromClientX(event.clientX);
          }
          if (snapshotForIndex) {
            setHoverIndex(indexFromClientX(event.clientX));
          }
        }}
        onPointerLeave={() => setHoverIndex(null)}
      >
        <svg
          className="match-replay-scrubber-svg"
          viewBox={`0 0 ${SCRUBBER_VIEW_W} ${SCRUBBER_VIEW_H}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {turnBoundaries.map((boundary, boundaryIndex) => {
            const next = turnBoundaries[boundaryIndex + 1];
            const x1 = xOf(boundary.firstIndex);
            const x2 = next ? xOf(next.firstIndex) : SCRUBBER_VIEW_W;
            const side = replayActiveSide(boundary.turnKey, playDraw);
            const parity = boundary.turnKey > 0 && boundary.turnKey % 2 === 0 ? "is-even" : "is-odd";
            return (
              <rect
                key={`band-${boundary.turnKey}-${boundary.firstIndex}`}
                className={`match-replay-scrubber-band is-${side ?? "neutral"} ${parity} ${index >= boundary.firstIndex && index <= boundary.lastIndex ? "is-current" : ""}`}
                x={x1}
                y={0}
                width={Math.max(0, x2 - x1)}
                height={SCRUBBER_VIEW_H}
              />
            );
          })}
          {turnBoundaries.map((boundary) => (
            <line
              key={`turn-${boundary.turnKey}-${boundary.firstIndex}`}
              className="match-replay-scrubber-turn-line"
              x1={xOf(boundary.firstIndex)}
              x2={xOf(boundary.firstIndex)}
              y1={0}
              y2={SCRUBBER_VIEW_H}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {tickKinds?.map((kind, i) =>
            kind === "other" ? null : (
              <line
                key={`tick-${i}`}
                className={`match-replay-scrubber-tick is-${kind}`}
                x1={xOf(i)}
                x2={xOf(i)}
                y1={SCRUBBER_TICK_TOP}
                y2={SCRUBBER_TICK_BOTTOM}
                vectorEffect="non-scaling-stroke"
              />
            ),
          )}
          {lifeSeries ? (
            <>
              <polyline
                className="match-replay-scrubber-life is-opponent"
                points={lifePath("opponent")}
                vectorEffect="non-scaling-stroke"
              />
              <polyline
                className="match-replay-scrubber-life is-self"
                points={lifePath("self")}
                vectorEffect="non-scaling-stroke"
              />
            </>
          ) : null}
        </svg>

        <div ref={labelsRef} className="match-replay-scrubber-turn-labels" aria-hidden="true">
          {turnBoundaries.filter((boundary, i) => i === 0 || Math.ceil(boundary.turnKey / 2) !== Math.ceil((turnBoundaries[i - 1]?.turnKey ?? 0) / 2)).map((boundary) => (
            <span
              key={`turn-label-${boundary.turnKey}-${boundary.firstIndex}`}
              className="match-replay-scrubber-turn-label"
              data-index={boundary.firstIndex}
              style={{ left: labelPositions.get(boundary.firstIndex) ?? 0, visibility: labelPositions.has(boundary.firstIndex) ? "visible" : "hidden" }}
            >
              {scrubberRoundLabel(boundary.turnKey)}
            </span>
          ))}
        </div>

        <div
          className="match-replay-scrubber-slider"
          role="slider"
          tabIndex={0}
          aria-label={`Replay ${itemLabel} position`}
          aria-valuemin={1}
          aria-valuemax={Math.max(length, 1)}
          aria-valuenow={index + 1}
          aria-valuetext={`${itemLabel} ${index + 1} of ${length}${
            currentSnapshot
              ? ` — ${scrubberSnapshotAriaText(currentSnapshot)}`
              : ""
          }`}
          onPointerDown={(event) => {
            event.preventDefault();
            try {
              event.currentTarget.setPointerCapture(event.pointerId);
            } catch {
              // pointer capture is best-effort
            }
            setIsScrubbing(true);
            seekFromClientX(event.clientX);
          }}
          onPointerUp={(event) => {
            setIsScrubbing(false);
            try {
              event.currentTarget.releasePointerCapture(event.pointerId);
            } catch {
              // pointer capture may already be released
            }
          }}
          onPointerCancel={() => setIsScrubbing(false)}
        />

        {keyMoments && keyMoments.length > 0 ? (
          <div className="match-replay-scrubber-pins" role="group" aria-label="Key moments">
            {keyMoments.map((moment) => (
              <button
                key={`moment-${moment.index}`}
                type="button"
                className={`match-replay-scrubber-pin is-${moment.kind}`}
                style={{ left: `${pctOf(moment.index)}%` }}
                title={moment.label}
                aria-label={`Jump to ${moment.label}`}
                onClick={() => onSeek(moment.index)}
              />
            ))}
          </div>
        ) : null}

        <div
          className="match-replay-scrubber-head"
          style={{ left: `${pctOf(index)}%` }}
          aria-hidden="true"
        />

        {hoverSnapshot ? (
          <>
            <div
              className="match-replay-scrubber-ghost"
              style={{ left: `${hoverPct}%` }}
              aria-hidden="true"
            />
            <div
              className={`match-replay-scrubber-tooltip ${hoverAlign}`}
              style={{ left: `${hoverPct}%` }}
              aria-hidden="true"
            >
              <MatchReplayScrubberTooltip snapshot={hoverSnapshot} />
            </div>
          </>
        ) : null}
      </div>

      {lifeSeries ? (
        <div className="match-replay-scrubber-legend" aria-hidden="true">
          {playDraw ? (
            <>
              <span className="match-replay-scrubber-legend-item is-band is-self">
                <span className="match-replay-scrubber-legend-swatch" /> Your turn
              </span>
              <span className="match-replay-scrubber-legend-item is-band is-opponent">
                <span className="match-replay-scrubber-legend-swatch" /> Opponent's turn
              </span>
            </>
          ) : null}
          <span className="match-replay-scrubber-legend-item is-self">
            <span className="match-replay-scrubber-legend-swatch" /> Your life
          </span>
          <span className="match-replay-scrubber-legend-item is-opponent">
            <span className="match-replay-scrubber-legend-swatch" /> Opponent's life
          </span>
          {tickKinds?.includes("spell") ? (
            <span className="match-replay-scrubber-legend-item is-tick is-spell">
              <span className="match-replay-scrubber-legend-swatch" /> Spell
            </span>
          ) : null}
          {tickKinds?.includes("combat") ? (
            <span className="match-replay-scrubber-legend-item is-tick is-combat">
              <span className="match-replay-scrubber-legend-swatch" /> Combat
            </span>
          ) : null}
          {tickKinds?.includes("life") ? (
            <span className="match-replay-scrubber-legend-item is-tick is-life">
              <span className="match-replay-scrubber-legend-swatch" /> Life change
            </span>
          ) : null}
          {keyMoments && keyMoments.length > 0 ? (
            <span className="match-replay-scrubber-legend-item is-pin">
              <span className="match-replay-scrubber-legend-swatch" /> Key moment
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function MatchReplaySpeedControl({
  speed,
  onSelectSpeed,
}: {
  speed: number;
  onSelectSpeed: (speed: number) => void;
}) {
  return (
    <div
      className="match-replay-speed"
      role="group"
      aria-label="Playback speed"
    >
      <span className="match-replay-speed-label">Speed</span>
      {REPLAY_SPEED_OPTIONS.map((option) => (
        <button
          key={option}
          type="button"
          className={`match-replay-speed-button ${speed === option ? "is-active" : ""}`}
          aria-pressed={speed === option}
          onClick={() => onSelectSpeed(option)}
        >
          {option}×
        </button>
      ))}
    </div>
  );
}

export function MatchReplayHud({
  currentFrame,
  beat,
  playDraw,
  aside,
}: {
  currentFrame: MatchReplayFrame;
  beat: ReplayBeat;
  playDraw?: "play" | "draw" | "";
  /** The stack, or the game result on the last step: the band's right end. */
  aside?: ReactNode;
}) {
  const activeSide = replayActiveSide(currentFrame.turnNumber, playDraw);
  const phase = replayPhaseKey(currentFrame.phase);
  const hasTurn = typeof currentFrame.turnNumber === "number" && currentFrame.turnNumber > 0;
  return (
    <section className="match-replay-hud" aria-label="Replay status">
      <div className="match-replay-hud-turn">
        <span
          className={`match-replay-hud-chip is-${activeSide ?? "neutral"}`}
          title={replayFrameMomentLabel(currentFrame)}
        >
          {replayTurnChipLabel(currentFrame.turnNumber, playDraw)}
        </span>
        {hasTurn ? (
          <ol className="match-replay-phase-track" aria-label="Phase">
            {REPLAY_PHASES.map((entry) => (
              <li
                key={entry.key}
                className={entry.key === phase ? "is-current" : undefined}
                aria-current={entry.key === phase ? "step" : undefined}
                title={entry.name}
              >
                {entry.label}
              </li>
            ))}
          </ol>
        ) : null}
      </div>
      <p className="match-replay-hud-headline" title={beat.note ? `${beat.text} — ${beat.note}` : beat.text}>
        {beat.text}
        {beat.note ? (
          <span className="match-replay-hud-headline-note">
            {" "}
            — {beat.note}
          </span>
        ) : null}
      </p>
      <div className="match-replay-hud-aside">{aside}</div>
    </section>
  );
}

export function MatchReplayMoveList({
  frames,
  relationships,
  turnBoundaries,
  currentIndex,
  collapsed,
  onToggleCollapsed,
  onSeek,
  playDraw,
}: {
  /** Lets each turn header say whose turn it was. */
  playDraw?: "play" | "draw" | "";
  frames: MatchReplayFrame[];
  relationships: ReplayRelationshipIndex;
  turnBoundaries: ReplayTurnBoundary[];
  currentIndex: number;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  onSeek: (index: number) => void;
}) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ReplayCategory>("all");
  const isFiltered = query !== "" || category !== "all";
  const matchingIndices = new Set(frames.flatMap((frame, index) => replayFrameMatches(frame, relationships, query, category) ? [index] : []));
  const beats = useMemo(
    () =>
      frames.map((frame, index) =>
        buildReplayBeat(
          frame,
          index > 0 ? (frames[index - 1] ?? null) : null,
          relationships,
        ),
      ),
    [frames, relationships],
  );
  // Tap frames that pay for an adjacent cast ride on the cast's row.
  const tapFolds = useMemo(() => replayTapFolds(frames), [frames]);
  const tappedByHost = useMemo(() => {
    const out = new Map<number, number>();
    for (const fold of tapFolds.values()) out.set(fold.hostIndex, (out.get(fold.hostIndex) ?? 0) + fold.count);
    return out;
  }, [tapFolds]);
  const currentRowIndex = tapFolds.get(currentIndex)?.hostIndex ?? currentIndex;
  const [openDetails, setOpenDetails] = useState<ReadonlySet<number>>(new Set());
  const toggleDetails = (index: number) =>
    setOpenDetails((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  const scrollId = useId();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);

  // Aligned before paint, so the log never shows its top first, and again a
  // frame later: expanding the panel (and the arena reflow that follows a
  // width change) settles after commit and can move the current beat.
  useLayoutEffect(() => {
    if (collapsed) return;
    const align = () => {
      const scrollElement = scrollRef.current;
      const activeElement = activeRef.current;
      if (!scrollElement || !activeElement) return;

      const scrollRect = scrollElement.getBoundingClientRect();
      const activeRect = activeElement.getBoundingClientRect();
      if (activeRect.top < scrollRect.top) {
        scrollElement.scrollTop -= scrollRect.top - activeRect.top;
      } else if (activeRect.bottom > scrollRect.bottom) {
        scrollElement.scrollTop += activeRect.bottom - scrollRect.bottom;
      }
    };
    align();
    const frame = requestAnimationFrame(align);
    return () => cancelAnimationFrame(frame);
  }, [currentIndex, collapsed]);

  return (
    <aside
      className={`match-replay-movelist ${collapsed ? "is-collapsed" : ""}`}
      aria-label="Play-by-play"
    >
      <div className="match-replay-movelist-bar">
        <div className="match-replay-movelist-head">
          <h4 className="match-replay-movelist-title-text">Play-by-play</h4>
          <button
            type="button"
            className="match-replay-movelist-title"
            aria-expanded={!collapsed}
            aria-controls={scrollId}
            aria-label="Hide play-by-play"
            title="Hide play-by-play (L)"
            onClick={onToggleCollapsed}
          >
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <path d="M4 2.5 7.5 6 4 9.5" />
            </svg>
          </button>
        </div>
        <div className="match-replay-filters" hidden={collapsed}>
          <input type="search" aria-label="Search replay cards" placeholder="Search cards…" value={query} onChange={event => setQuery(event.target.value)} />
          <Select<ReplayCategory>
            ariaLabel="Replay category"
            value={category}
            options={REPLAY_CATEGORY_OPTIONS}
            onChange={setCategory}
          />
        </div>
      </div>
      {isFiltered && !collapsed ? (
        <p className="match-replay-filter-status">
          <span>{matchingIndices.size} of {frames.length} steps</span>
          <button type="button" onClick={() => { setQuery(""); setCategory("all"); }}>Clear filters</button>
        </p>
      ) : null}
      <div
        id={scrollId}
        ref={scrollRef}
        className="match-replay-movelist-scroll"
        hidden={collapsed}
      >
        {matchingIndices.size === 0 ? <p>No matching events. Clear filters to see every step.</p> : null}
        {turnBoundaries.filter(boundary => Array.from(matchingIndices).some(index => index >= boundary.firstIndex && index <= boundary.lastIndex)).map((boundary) => (
          <div
            className="match-replay-movelist-turn"
            key={`${boundary.turnKey}-${boundary.firstIndex}`}
          >
            <p className="match-replay-movelist-turn-label">
              <span>{replayTurnLabel(boundary.turnKey)}{turnOwnerSuffix(boundary.turnKey, playDraw)}</span>
              <MoveListTurnLife frame={frames[boundary.lastIndex]} />
            </p>
            {Array.from(
              { length: boundary.lastIndex - boundary.firstIndex + 1 },
              (_, offset) => boundary.firstIndex + offset,
            ).map((index) => {
              const isCurrent = index === currentRowIndex;
              const beat = beats[index];
              if (!beat || !matchingIndices.has(index) || tapFolds.has(index)) {
                return null;
              }
              const tapped = tappedByHost.get(index);
              const details = replayExpandableDetails(frames[index]!, relationships);
              const detailsOpen = openDetails.has(index);
              return (
                <div key={index} className="match-replay-event-row">
                  <button
                    ref={isCurrent ? activeRef : undefined}
                    type="button"
                    className={`match-replay-movelist-beat ${isCurrent ? "is-current" : ""}`}
                    aria-current={isCurrent ? "step" : undefined}
                    onClick={() => onSeek(index)}
                  >
                    <span className="match-replay-movelist-step">{index + 1}</span>
                    <span className={`match-replay-movelist-dot is-${beatSide(beat, frames[index])}`} aria-hidden="true" />
                    <span className="match-replay-movelist-beat-text">
                      {beat.text}
                      {tapped ? <span className="match-replay-movelist-tapped"> (tapping {tapped})</span> : null}
                      {beat.note ? <span className="match-replay-movelist-beat-note"> · {beat.note}</span> : null}
                    </span>
                  </button>
                  {details.length > 0 ? (
                    <button
                      type="button"
                      className="match-replay-details-toggle"
                      aria-expanded={detailsOpen}
                      aria-label={`${detailsOpen ? "Hide" : "Show"} ${details.length} event details for step ${index + 1}`}
                      title="Event details"
                      onClick={() => toggleDetails(index)}
                    >
                      {details.length}
                    </button>
                  ) : null}
                  {detailsOpen ? <ReplayEventDetails details={details} /> : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <p className="match-replay-movelist-legend" hidden={collapsed}>
        <span><span className="match-replay-movelist-dot is-self" aria-hidden="true" />You</span>
        <span><span className="match-replay-movelist-dot is-opponent" aria-hidden="true" />Opponent</span>
        <span>Number at right: sub-events</span>
      </p>
    </aside>
  );
}

function turnOwnerSuffix(turn: number | undefined, playDraw?: "play" | "draw" | ""): string {
  if (typeof turn !== "number" || turn <= 0 || !playDraw) return "";
  return (turn % 2 === 1) === (playDraw === "play") ? " · You" : " · Opponent";
}

/** Who acted in a step, for the row's dot; "neutral" when the game did. */
function beatSide(beat: ReplayBeat, frame: MatchReplayFrame | undefined): "self" | "opponent" | "neutral" {
  if (/^You(r)?\b/.test(beat.text)) return "self";
  if (/^Opponent\b/.test(beat.text)) return "opponent";
  const side = frame?.changes?.[0]?.playerSide;
  return side === "self" || side === "opponent" ? side : "neutral";
}

/** Life totals at the end of a turn: yours, then the opponent's. */
function MoveListTurnLife({ frame }: { frame: MatchReplayFrame | undefined }) {
  if (typeof frame?.selfLifeTotal !== "number" || typeof frame.opponentLifeTotal !== "number") return null;
  return (
    <span className="match-replay-movelist-turn-life" aria-label={`Life: you ${frame.selfLifeTotal}, opponent ${frame.opponentLifeTotal}`}>
      <span className="is-self">{frame.selfLifeTotal}</span>
      <span aria-hidden="true"> – </span>
      <span className="is-opponent">{frame.opponentLifeTotal}</span>
    </span>
  );
}
