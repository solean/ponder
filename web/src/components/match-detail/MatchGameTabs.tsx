import { type KeyboardEvent } from "react";

export function MatchGameTabs({
  gameNumbers,
  activeGameNumber,
  baseId,
  ariaLabel,
  onSelect,
  onKeyDown,
  results,
}: {
  gameNumbers: readonly number[];
  /** Each game's result, shown as W/L/D beside its number when known. */
  results?: ReadonlyMap<number, "win" | "loss" | "draw" | "unknown">;
  activeGameNumber: number;
  baseId: string;
  ariaLabel: string;
  onSelect: (gameNumber: number) => void;
  onKeyDown: (
    event: KeyboardEvent<HTMLButtonElement>,
    gameNumber: number,
  ) => void;
}) {
  return (
    <div
      className="tabs tabs--sm match-timeline-game-tabs"
      role="tablist"
      aria-label={ariaLabel}
    >
      {gameNumbers.map((gameNumber) => (
        <button
          key={gameNumber}
          type="button"
          id={`${baseId}-tab-${gameNumber}`}
          role="tab"
          aria-selected={activeGameNumber === gameNumber}
          aria-controls={`${baseId}-panel-${gameNumber}`}
          tabIndex={activeGameNumber === gameNumber ? 0 : -1}
          className={`tab ${activeGameNumber === gameNumber ? "is-active" : ""}`}
          onClick={() => onSelect(gameNumber)}
          onKeyDown={(event) => onKeyDown(event, gameNumber)}
        >
          Game {gameNumber}
          {results?.get(gameNumber) && results.get(gameNumber) !== "unknown" ? (
            <>
              <span
                className={`match-game-tab-result is-${results.get(gameNumber)}`}
                aria-hidden="true"
              >
                {results.get(gameNumber) === "win" ? "W" : results.get(gameNumber) === "loss" ? "L" : "D"}
              </span>
              <span className="visually-hidden">
                {results.get(gameNumber) === "win" ? ", won" : results.get(gameNumber) === "loss" ? ", lost" : ", drawn"}
              </span>
            </>
          ) : null}
        </button>
      ))}
    </div>
  );
}

export type MatchGameTabState = {
  timelineGameNumbers: number[];
  activeTimelineGameNumber: number | null;
  showTimelineGameTabs: boolean;
  activeTimelineGameTabID: string | undefined;
  activeTimelineGamePanelID: string | undefined;
  timelineGameTabBaseId: string;
  setSelectedTimelineGameNumber: (gameNumber: number) => void;
  handleTimelineGameTabKeyDown: (
    event: KeyboardEvent<HTMLButtonElement>,
    gameNumber: number,
  ) => void;
};
