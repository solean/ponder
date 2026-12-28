import { useRef, type CSSProperties } from "react";
import { LoadingMessage } from "../LoadingMessage";
import { clearReplayKind, readReplayKind, saveReplayGame } from "../../lib/replay/position";
import { Link } from "react-router-dom";
import type { useMatchReplay } from "../../lib/replay/useMatchReplay";
import type { MatchReplayView } from "../../lib/replay/useMatchReplayView";
import { useFitToViewport } from "../../lib/replay/useFitToViewport";
import { usePreloadedArt } from "../../lib/replay/usePreloadedArt";
import { replayRecordingCoverage } from "../../lib/replay/recordingCoverage";
import type { Match } from "../../lib/types";
import { ErrorState } from "../ErrorState";
import { StatusMessage } from "../StatusMessage";
import type { MatchGameTabState } from "./MatchGameTabs";
import type { ReplayTurnRequest } from "./types";
import { MatchGameTabs } from "./MatchGameTabs";
import { MatchReplayFrameBoard } from "./MatchReplayFrameBoard";
import { MatchSideboardChangesPanel } from "./MatchSideboardChangesPanel";
import { MatchTimelineBoard } from "./MatchTimelineBoard";

export function MatchReplayPanel({
  matchId,
  bestOf,
  replayQuery,
  timelineError,
  view,
  gameTabs,
  opponentName,
  gameResults,
  openTurn,
  onOpenTurnUsed,
}: {
  /** A turn picked on another tab, for the replay to open on once it loads. */
  openTurn?: ReplayTurnRequest | null;
  onOpenTurnUsed?: () => void;
  opponentName?: string;
  gameResults?: ReadonlyMap<number, "win" | "loss" | "draw" | "unknown">;
  matchId: number;
  bestOf: Match["bestOf"];
  replayQuery: ReturnType<typeof useMatchReplay>;
  timelineError: Error | null;
  view: MatchReplayView;
  gameTabs: MatchGameTabState;
}) {
  const {
    timelineGameNumbers,
    activeTimelineGameNumber,
    showTimelineGameTabs,
    activeTimelineGameTabID,
    activeTimelineGamePanelID,
    timelineGameTabBaseId,
    setSelectedTimelineGameNumber,
    handleTimelineGameTabKeyDown,
  } = gameTabs;
  const {
    replayFrames,
    activeTimelineGameAnalytics,
    activeReplayGroup,
    activeTimelineGroup,
    boardPreviewByCardID,
    isBoardCardPreviewLoading,
  } = view;
  const startTurn = openTurn?.gameNumber === activeTimelineGameNumber ? openTurn?.arenaTurn : undefined;
  const rawGameFrames = replayFrames.filter(frame => (frame.gameNumber && frame.gameNumber > 0 ? frame.gameNumber : 1) === (activeTimelineGameNumber ?? 1));
  const hasPlayableReplay = (activeReplayGroup?.frames.length ?? 0) > 0;
  const hasFallback = (activeTimelineGroup?.[1].length ?? 0) > 0;
  const coverage = replayRecordingCoverage({
    frames: rawGameFrames,
    hasFallback,
    matchComplete: replayQuery.matchComplete,
    gameEnded: Boolean(activeTimelineGameAnalytics?.endedAt),
    isLatestGame: activeTimelineGameNumber === timelineGameNumbers[timelineGameNumbers.length - 1],
  });
  const canDescribeCoverage = !replayQuery.isPending && ((!replayQuery.error && !timelineError) || rawGameFrames.length > 0 || hasFallback);
  const missingGame = activeTimelineGameNumber !== null && !timelineGameNumbers.includes(activeTimelineGameNumber);
  const selectedKind = activeTimelineGameNumber === null ? null : readReplayKind(matchId, activeTimelineGameNumber);
  const wrongKind = (selectedKind === "frame" && !hasPlayableReplay) || (selectedKind === "observed" && !hasFallback);
  const positionError = !replayQuery.isPending && (missingGame || wrongKind) ? "This saved replay game or recording is no longer available." : null;
  const showsFrameBoard =
    !positionError &&
    hasPlayableReplay &&
    Boolean(activeReplayGroup) &&
    selectedKind !== "observed";
  usePreloadedArt(boardPreviewByCardID);
  // Measured here rather than in the board, which is rebuilt for each game, so
  // the height carries over when the game changes.
  const boardRef = useRef<HTMLDivElement | null>(null);
  const fitHeight = useFitToViewport(boardRef, { min: 480, enabled: showsFrameBoard });
  const gameTabsNode =
    showTimelineGameTabs && activeTimelineGameNumber !== null ? (
      <MatchGameTabs
        gameNumbers={timelineGameNumbers}
        activeGameNumber={activeTimelineGameNumber}
        baseId={timelineGameTabBaseId}
        ariaLabel="Replay game selector"
        onSelect={setSelectedTimelineGameNumber}
        onKeyDown={handleTimelineGameTabKeyDown}
        results={gameResults}
      />
    ) : null;
  const sideboardNode =
    bestOf === "bo3" &&
    activeTimelineGameNumber !== null &&
    activeTimelineGameNumber > 1 ? (
      <MatchSideboardChangesPanel
        gameNumber={activeTimelineGameNumber}
        changes={activeTimelineGameAnalytics?.sideboardChanges}
      />
    ) : null;
  const recordingNode =
    canDescribeCoverage && !positionError ? (
      <div className="match-replay-recording" data-recording-state={coverage.state} title={coverage.detail}>
        <p><strong>{activeTimelineGameNumber !== null ? `Game ${activeTimelineGameNumber} · ` : ""}{coverage.label}</strong></p>
        <p>{coverage.detail}</p>
      </div>
    ) : null;
  return (
    <section className="panel match-replay-panel">
      {showsFrameBoard ? (
        <>
          <h3 className="visually-hidden">Game replay</h3>
          {gameTabsNode || sideboardNode ? (
            <div className="match-replay-gamebar">
              {gameTabsNode}
              {sideboardNode}
            </div>
          ) : null}
        </>
      ) : (
        <>
          <div className="panel-head match-timeline-toolbar">
            <div className="match-timeline-heading">
              <h3>Game replay</h3>
            </div>
            {gameTabsNode}
          </div>
          {sideboardNode}
        </>
      )}
      <div className="stack-md">
        {replayQuery.error || timelineError ? (
          <div className="match-replay-recording-error">
            <ErrorState
              title={replayQuery.error ? "Couldn't load the replay recording." : "Couldn't load first public sightings."}
              detail={hasPlayableReplay || hasFallback ? "Previously loaded data is still shown below." : undefined}
              onRetry={() => void replayQuery.retry()}
              retrying={replayQuery.isRetrying}
            />
          </div>
        ) : null}
        {showsFrameBoard ? null : recordingNode}
        {positionError ? (
          <ErrorState
            icon="missing"
            title={positionError}
            actions={
              <Link
                className="control-button"
                to={`/matches/${matchId}`}
                onClick={() => { const game = timelineGameNumbers[0]; if (game !== undefined) { clearReplayKind(matchId, game); saveReplayGame(matchId, game); setSelectedTimelineGameNumber(game); } }}
              >
                Start from the first game
              </Link>
            }
          />
        ) : replayQuery.isPending && !hasPlayableReplay ? (
          <LoadingMessage>Checking replay recording…</LoadingMessage>
        ) : (
          <div
            ref={boardRef}
            style={fitHeight ? ({ "--replay-fit-height": `${fitHeight}px` } as CSSProperties) : undefined}
            id={showTimelineGameTabs ? activeTimelineGamePanelID : undefined}
            role={showTimelineGameTabs ? "tabpanel" : undefined}
            aria-labelledby={showTimelineGameTabs ? activeTimelineGameTabID : undefined}
          >
            {hasPlayableReplay && activeReplayGroup && selectedKind !== "observed" ? (
              <MatchReplayFrameBoard
                key={`${matchId}:${activeReplayGroup.gameNumber}`}
                matchId={matchId}
                gameNumber={activeReplayGroup.gameNumber}
                playDraw={activeTimelineGameAnalytics?.playDrawConfidence !== "unknown" ? activeTimelineGameAnalytics?.playDraw : undefined}
                frames={activeReplayGroup.frames}
                gameSummary={activeReplayGroup.summary}
                previewByCardID={boardPreviewByCardID}
                recordingNotice={recordingNode}
                opponentName={opponentName}
                startTurn={startTurn}
                onStartTurnUsed={onOpenTurnUsed}
              />
            ) : hasFallback && activeTimelineGroup ? (
              <>
                {coverage.state !== "fallback" ? <p className="match-board-disclaimer">First-sighting fallback: only first public card sightings are shown; later moves and the live stack cannot be reconstructed.</p> : null}
                <MatchTimelineBoard
                  key={`${matchId}:${activeTimelineGroup[0]}`}
                  matchId={matchId}
                  gameNumber={activeTimelineGroup[0]}
                  plays={activeTimelineGroup[1]}
                  previewByCardID={boardPreviewByCardID}
                  startTurn={startTurn}
                  onStartTurnUsed={onOpenTurnUsed}
                />
              </>
            ) : rawGameFrames.length > 0 ? (
              <StatusMessage>No playable board states were saved for this game.</StatusMessage>
            ) : null}
          </div>
        )}
        {/* The board shows card names until art arrives; a line here would only
            resize it. */}
        {isBoardCardPreviewLoading && !showsFrameBoard ? (
          <LoadingMessage>Loading replay card art…</LoadingMessage>
        ) : null}
      </div>
    </section>
  );
}
