import type { ReactNode } from "react";
import { replayPositionKey, saveReplayKind } from "../../lib/replay/position";
import { isReplayDecision, replayNavigationIndex, replayTurnStartIndex } from "../../lib/replay/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePersistedFlag } from "../../lib/persistedFlag";
import {
  boardZoneKind,
  buildReplayAttachmentState,
  buildReplayBeat,
  buildReplayBoardCensus,
  buildReplayLifeSeries,
  buildReplayRelationshipIndex,
  buildReplayTickKinds,
  buildReplayTurnBoundaries,
  findReplayKeyMoments,
  preferredReplayFrameIndex,
  replayAnnotationDetailIntValue,
  replayAnnotationHasType,
  replayFrameAnnotations,
  replayFrameCrewEvents,
  replayFrameMomentLabel,
  replayLifeDelta,
  replayObjectBlockAttackerIDs,
  replayObjectIsAttacking,
  replayObjectIsBlocking,
  replayPlayerConnectionId,
  replayRelationshipTargetForId,
  replayStackObjects,
  replayTurnValue,
  sortReplayObjects,
  type ReplayBoardConnection,
  type ReplayGameSummary,
} from "../../lib/replay";
import { scrubberTurnLabel } from "../../lib/replay/scrubberLabels";
import { useReplayKeyboard } from "../../lib/replay/useReplayKeyboard";
import { useReplayPlayer } from "../../lib/replay/useReplayPlayer";
import type { CardPreview } from "../../lib/cardPreviews";
import type { MatchReplayFrame, MatchReplayFrameObject } from "../../lib/types";
import { ResultPill } from "../ResultPill";
import { ErrorState } from "../ErrorState";
import { StatusMessage } from "../StatusMessage";
import {
  MatchReplayFrameBattlefield,
  MatchReplayHand,
  MatchReplayStack,
} from "./ReplayBattlefield";
import { MatchReplayConnectionOverlay } from "./ReplayConnections";
import type { ReplayScrubberSnapshot } from "./ReplayControls";
import {
  MatchReplayHud,
  MatchReplayMoveList,
  MatchReplayScrubber,
  MatchReplaySpeedControl,
} from "./ReplayControls";
import {
  MatchReplayFrameSideSummary,
  MatchReplayZoneDialog,
} from "./ReplayZones";
import type { MatchReplayZoneDialogState } from "./types";

/** One preference for every replay, so it survives game switches and reloads. */
const REPLAY_MOVELIST_COLLAPSED_KEY = "ponder.replayMoveListCollapsed";

export function MatchReplayFrameBoard({
  gameNumber,
  matchId,
  playDraw,
  frames,
  gameSummary,
  previewByCardID,
  recordingNotice,
  opponentName,
  startTurn,
  onStartTurnUsed,
}: {
  /** Arena turn to open on instead of the saved step. Read once, on mount. */
  startTurn?: number;
  onStartTurnUsed?: () => void;
  /** Opponent's screen name, shown in their player panel. */
  opponentName?: string;
  /** Recording coverage line, shown at the end of the playback bar. */
  recordingNotice?: ReactNode;
  gameNumber: number;
  matchId?: number;
  playDraw?: "play" | "draw" | "";
  frames: MatchReplayFrame[];
  gameSummary: ReplayGameSummary | null;
  previewByCardID: Map<number, CardPreview | null>;
}) {
  const [decisionMode, setDecisionMode] = useState(false);
  const relationships = useMemo(() => buildReplayRelationshipIndex(frames), [frames]);
  const decisionIndices = useMemo(() => frames.flatMap((frame, index) => index === 0 || index === frames.length - 1 || isReplayDecision(frame, frames[index - 1], relationships) ? [index] : []), [frames, relationships]);
  useEffect(() => { if (matchId !== undefined) saveReplayKind(matchId, gameNumber, "frame"); }, [matchId, gameNumber]);
  const {
    index: safeSelectedFrameIndex,
    setIndex: setSelectedFrameIndex,
    missingPosition,
    isPlaying,
    togglePlay,
    canPlay,
    playLabel,
    setIsPlaying,
    speed,
    setSpeed,
    lastIndex: lastFrameIndex,
  } = useReplayPlayer(frames.length, preferredReplayFrameIndex(frames), decisionMode ? decisionIndices : undefined, matchId === undefined ? undefined : { key: replayPositionKey(matchId, gameNumber, "frame"), ids: frames.map(row => row.id), startIndex: replayTurnStartIndex(frames, startTurn) });
  useEffect(() => { if (startTurn !== undefined) onStartTurnUsed?.(); }, [startTurn, onStartTurnUsed]);
  const [zoneDialogState, setZoneDialogState] =
    useState<MatchReplayZoneDialogState | null>(null);
  const openZone = useCallback((state: MatchReplayZoneDialogState) => {
    setIsPlaying(false);
    setZoneDialogState(state);
  }, [setIsPlaying]);
  const closeZone = useCallback(() => setZoneDialogState(null), []);

  const [focusedConnectionInstanceId, setFocusedConnectionInstanceId] =
    useState<number | null>(null);
  const [moveListCollapsed, setMoveListCollapsed] = usePersistedFlag(
    REPLAY_MOVELIST_COLLAPSED_KEY,
    false,
  );
  const canvasRef = useRef<HTMLDivElement | null>(null);
  // A game opens still: life changes animate only once you move from the step
  // it opened on.
  const [openedAtIndex] = useState(safeSelectedFrameIndex);
  const [hasStepped, setHasStepped] = useState(false);
  if (!hasStepped && safeSelectedFrameIndex !== openedAtIndex) setHasStepped(true);
  const replayCardShellsRef = useRef(new Map<number, HTMLElement>());

  const currentFrame = frames[safeSelectedFrameIndex] ?? null;
  const previousFrame =
    safeSelectedFrameIndex > 0
      ? (frames[safeSelectedFrameIndex - 1] ?? null)
      : null;
  const turnBoundaries = useMemo(
    () => buildReplayTurnBoundaries(frames),
    [frames],
  );
  const lifeSeries = useMemo(() => buildReplayLifeSeries(frames), [frames]);
  const tickKinds = useMemo(() => buildReplayTickKinds(frames), [frames]);
  const keyMoments = useMemo(() => findReplayKeyMoments(frames), [frames]);
  const targetsBySourceId = relationships.spellTargetsBySourceId;

  // Lazily-built, cached per index: users sweep the scrubber back and forth
  // over the same frames, so each snapshot is computed at most once.
  const scrubberSnapshotForIndex = useMemo(() => {
    const cache = new Map<number, ReplayScrubberSnapshot>();
    return (frameIndex: number): ReplayScrubberSnapshot | null => {
      const frame = frames[frameIndex];
      if (!frame) {
        return null;
      }
      const cached = cache.get(frameIndex);
      if (cached) {
        return cached;
      }
      const prev = frameIndex > 0 ? (frames[frameIndex - 1] ?? null) : null;
      const life = lifeSeries[frameIndex];
      const snapshot: ReplayScrubberSnapshot = {
        momentLabel: `${replayFrameMomentLabel(frame)} · ${scrubberTurnLabel(replayTurnValue(frame.turnNumber), playDraw)}`,
        stepLabel: `Step ${frameIndex + 1}/${frames.length}`,
        selfLife: life?.self ?? null,
        opponentLife: life?.opponent ?? null,
        selfLifeDelta: replayLifeDelta(prev, frame, "self"),
        opponentLifeDelta: replayLifeDelta(prev, frame, "opponent"),
        census: buildReplayBoardCensus(frame),
        beat: buildReplayBeat(frame, prev, relationships),
      };
      cache.set(frameIndex, snapshot);
      return snapshot;
    };
  }, [frames, lifeSeries, relationships, playDraw]);

  const currentTurnBoundaryIndex = currentFrame
    ? turnBoundaries.findIndex(
        (boundary) =>
          boundary.turnKey === replayTurnValue(currentFrame.turnNumber),
      )
    : -1;
  const currentObjects = currentFrame?.objects ?? [];
  const combatConnections = useMemo(() => {
    const battlefieldByID = new Map<number, MatchReplayFrameObject>();
    for (const object of currentObjects) {
      if (boardZoneKind(object.zoneType) !== "battlefield") {
        continue;
      }
      battlefieldByID.set(object.instanceId, object);
    }

    const next: ReplayBoardConnection[] = [];
    for (const object of battlefieldByID.values()) {
      if (!replayObjectIsBlocking(object)) {
        continue;
      }
      for (const attackerId of replayObjectBlockAttackerIDs(object)) {
        const attacker = battlefieldByID.get(attackerId);
        if (!attacker || !replayObjectIsAttacking(attacker)) {
          continue;
        }
        next.push({
          kind: "combat",
          sourceId: object.instanceId,
          targetId: attackerId,
        });
      }
    }
    return next;
  }, [currentObjects]);
  const relationshipPresentation = useMemo(() => {
    const visibleIds = new Set<number>();
    const stackByID = new Set<number>();
    for (const object of currentObjects) {
      const kind = boardZoneKind(object.zoneType);
      if (kind === "battlefield") visibleIds.add(object.instanceId);
      if (kind === "stack") {
        stackByID.add(object.instanceId);
        visibleIds.add(object.instanceId);
      }
    }

    const connections: ReplayBoardConnection[] = [];
    const relationshipLabelsByObjectId = new Map<number, string[]>();
    const targetedPlayerSides = new Set<"self" | "opponent">();
    // Targeted permanents get a ring and a tag. Only the top spell, the one
    // resolving next, draws its arrows on its own; the rest wait until the
    // source or one of its targets is hovered, so they don't crowd the board.
    const topStackId = replayStackObjects(currentObjects)[0]?.instanceId;
    const targetedInstanceIDs = new Set<number>();
    const attackSummaries = new Map<
      "self" | "opponent",
      { attackers: number; power: number }
    >();
    const addLabel = (id: number, label: string) => {
      const labels = relationshipLabelsByObjectId.get(id) ?? [];
      if (!labels.includes(label)) labels.push(label);
      relationshipLabelsByObjectId.set(id, labels);
    };

    for (const [sourceId, targets] of targetsBySourceId) {
      if (!stackByID.has(sourceId)) {
        continue;
      }
      for (const target of targets) {
        if (target.playerSide) targetedPlayerSides.add(target.playerSide);
        else targetedInstanceIDs.add(target.connectionId);
        connections.push({
          kind: "spellTarget",
          sourceId,
          targetId: target.connectionId,
          hiddenUnlessFocused: sourceId !== topStackId,
        });
      }
    }

    if (currentFrame) {
      for (const event of relationships.targetEventsByFrameId.get(
        currentFrame.id,
      ) ?? []) {
        if (event.sourceKind !== "ability" || !visibleIds.has(event.sourceId))
          continue;
        for (const target of event.targets) {
          if (target.playerSide) targetedPlayerSides.add(target.playerSide);
          else targetedInstanceIDs.add(target.connectionId);
          connections.push({
            kind: "abilityTarget",
            sourceId: event.sourceId,
            targetId: target.connectionId,
            hiddenUnlessFocused: true,
          });
        }
      }

      for (const event of relationships.damageEventsByFrameId.get(
        currentFrame.id,
      ) ?? []) {
        if (event.target.playerSide)
          targetedPlayerSides.add(event.target.playerSide);
        connections.push({
          kind: "damage",
          sourceId: event.sourceId,
          targetId: event.target.connectionId,
        });
      }

      for (const event of relationships.triggerEventsByFrameId.get(
        currentFrame.id,
      ) ?? []) {
        connections.push({
          kind: "trigger",
          sourceId: event.triggeringId,
          targetId: event.sourceId,
        });
      }

      for (const event of buildReplayAttachmentState(
        frames,
        safeSelectedFrameIndex,
        relationships,
      )) {
        if (
          !visibleIds.has(event.attachmentId) ||
          !visibleIds.has(event.hostId)
        )
          continue;
        connections.push({
          kind: "attachment",
          sourceId: event.attachmentId,
          targetId: event.hostId,
          hiddenUnlessFocused: true,
        });
        addLabel(event.attachmentId, `Attached to ${event.hostLabel}`);
        addLabel(event.hostId, `Attached: ${event.attachmentLabel}`);
      }

      for (const event of replayFrameCrewEvents(currentFrame, relationships)) {
        for (const crewId of event.crewIds) {
          connections.push({
            kind: "crew",
            sourceId: crewId,
            targetId: event.vehicleId,
          });
        }
      }
    }

    for (const attacker of currentObjects) {
      if (
        !replayObjectIsAttacking(attacker) ||
        typeof attacker.attackTargetId !== "number"
      ) {
        continue;
      }
      const target = replayRelationshipTargetForId(
        relationships,
        attacker.attackTargetId,
      );
      connections.push({
        kind: "attackTarget",
        sourceId: attacker.instanceId,
        targetId: target.connectionId,
        hiddenUnlessFocused: Boolean(target.playerSide),
      });
      if (target.playerSide) {
        const summary = attackSummaries.get(target.playerSide) ?? {
          attackers: 0,
          power: 0,
        };
        summary.attackers += 1;
        summary.power += attacker.power ?? 0;
        attackSummaries.set(target.playerSide, summary);
      }
    }

    return {
      connections,
      relationshipLabelsByObjectId,
      targetedPlayerSides,
      targetedInstanceIDs,
      attackSummaries,
    };
  }, [
    currentFrame,
    currentObjects,
    frames,
    relationships,
    safeSelectedFrameIndex,
    targetsBySourceId,
  ]);
  const overlayConnections = useMemo(
    () => [...combatConnections, ...relationshipPresentation.connections],
    [combatConnections, relationshipPresentation.connections],
  );
  const linkedExileObjectsByParentId = useMemo(() => {
    const currentObjectsById = new Map<number, MatchReplayFrameObject>();
    for (const object of currentObjects) {
      currentObjectsById.set(object.instanceId, object);
    }

    const linkedIdsByParentId = new Map<number, Set<number>>();
    for (
      let frameIndex = 0;
      frameIndex <= safeSelectedFrameIndex;
      frameIndex += 1
    ) {
      const frame = frames[frameIndex] ?? null;
      for (const annotation of replayFrameAnnotations(frame)) {
        if (
          !replayAnnotationHasType(
            annotation,
            "AnnotationType_DisplayCardUnderCard",
          )
        ) {
          continue;
        }
        if (typeof annotation.affectorId !== "number") {
          continue;
        }
        const affectedIds = Array.isArray(annotation.affectedIds)
          ? annotation.affectedIds.filter(
              (value): value is number => typeof value === "number",
            )
          : [];
        if (affectedIds.length === 0) {
          continue;
        }

        const isDisabled =
          replayAnnotationDetailIntValue(annotation, "Disable") === 1;
        if (isDisabled) {
          const existing = linkedIdsByParentId.get(annotation.affectorId);
          if (!existing) {
            continue;
          }
          for (const affectedId of affectedIds) {
            existing.delete(affectedId);
          }
          if (existing.size === 0) {
            linkedIdsByParentId.delete(annotation.affectorId);
          }
          continue;
        }

        let nextLinkedIds = linkedIdsByParentId.get(annotation.affectorId);
        if (!nextLinkedIds) {
          nextLinkedIds = new Set<number>();
          linkedIdsByParentId.set(annotation.affectorId, nextLinkedIds);
        }
        for (const affectedId of affectedIds) {
          nextLinkedIds.add(affectedId);
        }
      }
    }

    const next = new Map<number, MatchReplayFrameObject[]>();
    for (const [parentId, linkedIds] of linkedIdsByParentId) {
      const parentObject = currentObjectsById.get(parentId);
      if (
        !parentObject ||
        boardZoneKind(parentObject.zoneType) !== "battlefield"
      ) {
        continue;
      }

      const linkedObjects = [...linkedIds]
        .map((linkedId) => currentObjectsById.get(linkedId) ?? null)
        .filter(
          (linkedObject): linkedObject is MatchReplayFrameObject =>
            linkedObject !== null &&
            boardZoneKind(linkedObject.zoneType) === "exile",
        )
        .sort(sortReplayObjects);
      if (linkedObjects.length > 0) {
        next.set(parentId, linkedObjects);
      }
    }

    return next;
  }, [currentObjects, frames, safeSelectedFrameIndex]);
  const overlayInteractiveInstanceIDs = useMemo(() => {
    const ids = new Set<number>();
    for (const connection of overlayConnections) {
      ids.add(connection.sourceId);
      ids.add(connection.targetId);
    }
    return ids;
  }, [overlayConnections]);
  const overlayHighlightedInstanceIDs = useMemo(() => {
    if (focusedConnectionInstanceId === null) {
      return new Set<number>();
    }

    const ids = new Set<number>([focusedConnectionInstanceId]);
    for (const connection of overlayConnections) {
      if (
        connection.sourceId === focusedConnectionInstanceId ||
        connection.targetId === focusedConnectionInstanceId
      ) {
        ids.add(connection.sourceId);
        ids.add(connection.targetId);
      }
    }
    return ids;
  }, [overlayConnections, focusedConnectionInstanceId]);
  const currentFrameChanges = currentFrame?.changes ?? [];
  const changedInstanceIDs = new Set(
    currentFrameChanges.map((change) => change.instanceId),
  );
  const currentBeat = currentFrame
    ? buildReplayBeat(currentFrame, previousFrame, relationships)
    : { text: "" };
  const canStepBackward = safeSelectedFrameIndex > 0;
  const canStepForward = safeSelectedFrameIndex < lastFrameIndex;
  const canJumpPrevTurn = currentTurnBoundaryIndex > 0;
  const canJumpNextTurn =
    currentTurnBoundaryIndex >= 0 &&
    currentTurnBoundaryIndex < turnBoundaries.length - 1;

  const goToFirstStep = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(0);
  };
  const goToLastStep = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(lastFrameIndex);
  };
  const goToPrevStep = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(replayNavigationIndex(safeSelectedFrameIndex, -1, frames.length, decisionMode ? decisionIndices : undefined));
  };
  const goToNextStep = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(replayNavigationIndex(safeSelectedFrameIndex, 1, frames.length, decisionMode ? decisionIndices : undefined));
  };
  const goToPrevTurn = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(
      turnBoundaries[currentTurnBoundaryIndex - 1]?.firstIndex ?? 0,
    );
  };
  const goToNextTurn = () => {
    setIsPlaying(false);
    setSelectedFrameIndex(
      turnBoundaries[currentTurnBoundaryIndex + 1]?.firstIndex ??
        frames.length - 1,
    );
  };

  useReplayKeyboard({
    enabled: zoneDialogState === null,
    onStepBackward: goToPrevStep,
    onStepForward: goToNextStep,
    onPrevTurn: goToPrevTurn,
    onNextTurn: goToNextTurn,
    onTogglePlay: togglePlay,
    onFirst: goToFirstStep,
    onLast: goToLastStep,
    onToggleLog: () => setMoveListCollapsed((value) => !value),
  });

  useEffect(() => {
    setFocusedConnectionInstanceId(null);
  }, [currentFrame?.id]);

  function registerCardShell(instanceId: number, element: HTMLElement | null) {
    if (element) {
      replayCardShellsRef.current.set(instanceId, element);
      return;
    }
    replayCardShellsRef.current.delete(instanceId);
  }

  if (missingPosition) {
    return (
      <ErrorState
        icon="missing"
        title="This saved replay position is no longer available."
        actions={<button type="button" className="control-button" onClick={() => { setSelectedFrameIndex(0); }}>Start from the first step</button>}
      />
    );
  }

  if (!currentFrame) {
    return (
      <article className="match-replay-game">
        <div className="match-replay-head">
          <div className="match-replay-head-copy">
            <h4>Game {gameNumber}</h4>
            {gameSummary ? (
              <div className="match-replay-result">
                <ResultPill result={gameSummary.result} />
                <p className="match-replay-result-copy">{gameSummary.detail}</p>
              </div>
            ) : null}
          </div>

        </div>
        <StatusMessage>No replay steps for this game.</StatusMessage>
      </article>
    );
  }

  const isLastStep = safeSelectedFrameIndex === lastFrameIndex;
  const bandAside = (
    <>
      <MatchReplayStack
        frame={currentFrame}
        targetsBySourceId={targetsBySourceId}
        previewByCardID={previewByCardID}
        highlightedInstanceIDs={changedInstanceIDs}
        onRegisterCardShell={registerCardShell}
        connectionHighlightedInstanceIDs={overlayHighlightedInstanceIDs}
        connectionInteractiveInstanceIDs={overlayInteractiveInstanceIDs}
        onConnectionFocusChange={setFocusedConnectionInstanceId}
      />
      {isLastStep && gameSummary ? (
        <div className="match-replay-hud-result">
          <ResultPill result={gameSummary.result} />
          <span>{gameSummary.detail}</span>
        </div>
      ) : null}
    </>
  );
  const battlefieldProps = {
    objects: currentObjects,
    previewByCardID,
    highlightedInstanceIDs: changedInstanceIDs,
    onRegisterCardShell: registerCardShell,
    connectionHighlightedInstanceIDs: overlayHighlightedInstanceIDs,
    connectionInteractiveInstanceIDs: overlayInteractiveInstanceIDs,
    onConnectionFocusChange: setFocusedConnectionInstanceId,
    linkedExileObjectsByParentId,
    relationshipLabelsByObjectId: relationshipPresentation.relationshipLabelsByObjectId,
    targetedInstanceIDs: relationshipPresentation.targetedInstanceIDs,
  };

  return (
    <article
      className={`match-replay-game is-board-first ${hasStepped ? "" : "is-just-opened"}`}
    >
      <div
        className={`match-replay-canvas is-arena ${
          moveListCollapsed ? "is-movelist-collapsed" : ""
        }`}
      >
        <div className="match-replay-arena" ref={canvasRef}>
          <MatchReplayConnectionOverlay
            surfaceRef={canvasRef}
            cardShellsRef={replayCardShellsRef}
            connections={overlayConnections}
            focusedInstanceId={focusedConnectionInstanceId}
          />

          <div className="match-replay-half is-opponent">
            <MatchReplayFrameSideSummary
              previewByCardID={previewByCardID}
              side="opponent"
              playerName={opponentName}
              objects={currentObjects}
              lifeTotal={currentFrame.opponentLifeTotal}
              lifeDelta={replayLifeDelta(previousFrame, currentFrame, "opponent")}
              lifeFlashKey={currentFrame.id}
              variant="rail"
              onOpenZone={openZone}
              endpointId={replayPlayerConnectionId("opponent")}
              onRegisterEndpoint={registerCardShell}
              attackSummary={
                relationshipPresentation.attackSummaries.get("opponent") ?? null
              }
              relationshipTargeted={relationshipPresentation.targetedPlayerSides.has(
                "opponent",
              )}
            />
            <MatchReplayFrameBattlefield side="opponent" {...battlefieldProps} />
          </div>

          <MatchReplayHud
            currentFrame={currentFrame}
            beat={currentBeat}
            playDraw={playDraw}
            aside={bandAside}
          />

          <div className="match-replay-half is-self">
            <MatchReplayFrameSideSummary
              previewByCardID={previewByCardID}
              side="self"
              objects={currentObjects}
              lifeTotal={currentFrame.selfLifeTotal}
              lifeDelta={replayLifeDelta(previousFrame, currentFrame, "self")}
              lifeFlashKey={currentFrame.id}
              variant="rail"
              onOpenZone={openZone}
              endpointId={replayPlayerConnectionId("self")}
              onRegisterEndpoint={registerCardShell}
              attackSummary={
                relationshipPresentation.attackSummaries.get("self") ?? null
              }
              relationshipTargeted={relationshipPresentation.targetedPlayerSides.has(
                "self",
              )}
            />
            <MatchReplayFrameBattlefield side="self" {...battlefieldProps} />
            <MatchReplayHand
              objects={currentObjects}
              previewByCardID={previewByCardID}
              highlightedInstanceIDs={changedInstanceIDs}
            />
          </div>
        </div>

        {moveListCollapsed ? null : (
          <MatchReplayMoveList
            frames={frames}
            playDraw={playDraw}
            relationships={relationships}
            turnBoundaries={turnBoundaries}
            currentIndex={safeSelectedFrameIndex}
            collapsed={false}
            onToggleCollapsed={() => setMoveListCollapsed(true)}
            onSeek={(nextIndex) => {
              setIsPlaying(false);
              setSelectedFrameIndex(nextIndex);
            }}
          />
        )}
      </div>

      <div className="match-replay-command-deck">
        <div className="match-replay-playbar">
          <div
            className="match-replay-button-row"
            role="group"
            aria-label={`Game ${gameNumber} replay controls`}
          >
            <button
              type="button"
              className="match-replay-button is-icon"
              onClick={goToPrevTurn}
              disabled={!canJumpPrevTurn}
              aria-label="Previous turn"
              title="Previous turn (Shift+←)"
            >
              <svg viewBox="0 0 14 14" aria-hidden="true">
                <rect x="1.5" y="2" width="1.8" height="10" />
                <path d="M12.5 2 5 7l7.5 5Z" />
              </svg>
            </button>
            <button
              type="button"
              className="match-replay-button is-icon"
              onClick={goToPrevStep}
              disabled={!canStepBackward}
              aria-label="Previous step"
              title="Previous step (←)"
            >
              <svg viewBox="0 0 14 14" aria-hidden="true">
                <path d="M10.5 2 3 7l7.5 5Z" />
              </svg>
            </button>
            <button
              type="button"
              className="match-replay-button is-primary"
              onClick={togglePlay}
              aria-pressed={isPlaying}
              disabled={!canPlay}
              title={`${playLabel} (Space)`}
            >
              <PlayGlyph label={playLabel} />
              <span>{playLabel}</span>
            </button>
            <button
              type="button"
              className="match-replay-button is-icon"
              onClick={goToNextStep}
              disabled={!canStepForward}
              aria-label="Next step"
              title="Next step (→)"
            >
              <svg viewBox="0 0 14 14" aria-hidden="true">
                <path d="M3.5 2 11 7l-7.5 5Z" />
              </svg>
            </button>
            <button
              type="button"
              className="match-replay-button is-icon"
              onClick={goToNextTurn}
              disabled={!canJumpNextTurn}
              aria-label="Next turn"
              title="Next turn (Shift+→)"
            >
              <svg viewBox="0 0 14 14" aria-hidden="true">
                <path d="M1.5 2 9 7l-7.5 5Z" />
                <rect x="10.7" y="2" width="1.8" height="10" />
              </svg>
            </button>
          </div>

          <MatchReplaySpeedControl speed={speed} onSelectSpeed={setSpeed} />
          <label className="match-replay-decision-mode" title="Step and play through key events only, skipping taps, untaps and other routine steps"><input type="checkbox" checked={decisionMode} onChange={event => setDecisionMode(event.target.checked)} /> Key events only</label>
          <span className="match-replay-playbar-spacer" aria-hidden="true" />
          {recordingNotice}
          <span className="match-replay-step-count" aria-live="off">
            Step <strong>{safeSelectedFrameIndex + 1}</strong> / {frames.length}
          </span>
          <button
            type="button"
            className={`match-replay-log-toggle ${moveListCollapsed ? "" : "is-active"}`}
            aria-pressed={!moveListCollapsed}
            title={`${moveListCollapsed ? "Show" : "Hide"} play-by-play (L)`}
            onClick={() => setMoveListCollapsed((value) => !value)}
          >
            Log
          </button>
        </div>

        <div className="match-replay-track-panel">
          <MatchReplayScrubber
            playDraw={playDraw}
            length={frames.length}
            index={safeSelectedFrameIndex}
            onSeek={(nextIndex) => {
              setIsPlaying(false);
              setSelectedFrameIndex(nextIndex);
            }}
            turnBoundaries={turnBoundaries}
            itemLabel="step"
            lifeSeries={lifeSeries}
            tickKinds={tickKinds}
            keyMoments={keyMoments}
            snapshotForIndex={scrubberSnapshotForIndex}
          />
        </div>
      </div>

      <MatchReplayZoneDialog
        state={zoneDialogState}
        previewByCardID={previewByCardID}
        onClose={closeZone}
      />
    </article>
  );
}

/** Play, pause and replay icons for the primary transport button. */
function PlayGlyph({ label }: { label: string }) {
  if (label === "Pause") {
    return (
      <svg viewBox="0 0 14 14" aria-hidden="true">
        <rect x="3" y="2" width="2.6" height="10" />
        <rect x="8.4" y="2" width="2.6" height="10" />
      </svg>
    );
  }
  if (label === "Replay") {
    return (
      <svg viewBox="0 0 14 14" aria-hidden="true" className="is-stroke">
        <path d="M2.6 7a4.4 4.4 0 1 0 1.3-3.1" />
        <path d="M3.4 1.6v2.6H6" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 14 14" aria-hidden="true">
      <path d="M3.5 1.8 12 7l-8.5 5.2Z" />
    </svg>
  );
}
