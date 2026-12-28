import { useMemo } from "react";
import { formatLife, lastSeenLife, summarizeDraws, summarizeTurns, type DrawSummary, type GameSummaryTurn } from "../../lib/gameSummary";
import type { GameAnalytics } from "../../lib/types";
import { ResultPill } from "../ResultPill";
import { StatusMessage } from "../StatusMessage";
import { GameTurnTable } from "./GameTurnTable";
import { endReasonLabel } from "./MatchOverviewPanel";
import { OpeningHands, useOpeningHandPreviews, type OpeningHandPreviews } from "./OpeningHands";
import type { ReplayTurnRequest } from "./types";

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The game in a line: how it ended, who went first, how long, and final life. */
function gameFacts(game: GameAnalytics, turns: GameSummaryTurn[]): string[] {
  const facts: string[] = [];
  const endReason = endReasonLabel(game.winReason);
  if (endReason) facts.push(endReason);
  if (game.playDraw) facts.push(`On the ${game.playDraw}`);
  if (game.turnCount) facts.push(plural(game.turnCount, "turn"));
  if (game.mulliganCount != null) {
    facts.push(
      game.mulliganCount === 0
        ? "No mulligans"
        : `${plural(game.mulliganCount, "mulligan")}${game.keptHandSize != null ? `, kept ${game.keptHandSize}` : ""}`,
    );
  }
  const selfLife = game.endingLifeTotal ?? lastSeenLife(turns, "selfLife");
  const opponentLife = lastSeenLife(turns, "opponentLife");
  if (selfLife !== undefined || opponentLife !== undefined) {
    const low = game.minSelfLife != null && selfLife !== undefined && game.minSelfLife < Math.min(selfLife, game.openingLifeTotal ?? Infinity)
      ? ` (lowest ${formatLife(game.minSelfLife)})`
      : "";
    const life = [
      selfLife !== undefined ? `you ${formatLife(selfLife)}${low}` : "",
      opponentLife !== undefined ? `opponent ${formatLife(opponentLife)}` : "",
    ];
    facts.push(`Final life: ${life.filter(Boolean).join(", ")}`);
  }
  return facts;
}

function DrawNote({ draws, game }: { draws: DrawSummary | null; game: GameAnalytics }) {
  if (!draws) {
    return (
      <p>{game.landAnalytics?.turns.length ? "No draws after the opening hand." : "Draws weren't recorded for this game."}</p>
    );
  }
  return (
    <>
      <p>
        <strong>{draws.lands} of {plural(draws.total, "draw")}</strong> {draws.lands === 1 ? "was a land" : "were lands"}
        {draws.unknown > 0 ? ` (${draws.unknown} couldn't be identified)` : ""}
      </p>
      {draws.expectedLands !== undefined && game.openingLibrary ? (
        <p className="game-summary-detail">
          {draws.expectedLands.toFixed(1)} expected, with {plural(game.openingLibrary.lands, "land")} in the{" "}
          {game.openingLibrary.cards} cards left after your opening hand
        </p>
      ) : null}
    </>
  );
}

const REVIEW_REASONS = [
  { landDrop: "none", label: "No land to play" },
  { landDrop: "held", label: "Held a land without playing one" },
] as const;

function ReviewTurns({ turns, onOpenTurn }: {
  turns: GameSummaryTurn[];
  onOpenTurn: (arenaTurn: number) => void;
}) {
  const groups = REVIEW_REASONS.map((reason) => ({
    ...reason,
    turns: turns.filter((turn) => turn.landDrop === reason.landDrop),
  })).filter((group) => group.turns.length > 0);
  if (groups.length === 0) return null;
  return (
    <section>
      <h4>Turns to review</h4>
      <ul className="game-summary-review">
        {groups.map((group) => (
          <li key={group.landDrop}>
            <span>{group.label}: turn{group.turns.length === 1 ? "" : "s"}</span>
            {group.turns.map((turn) => (
              <button
                key={turn.turn}
                type="button"
                className={`game-turns-drop is-${group.landDrop}`}
                aria-label={`Turn ${turn.turn}, ${group.label.toLowerCase()}. Open in replay`}
                title={`Open turn ${turn.turn} in the replay`}
                onClick={() => onOpenTurn(turn.ownArenaTurn ?? turn.arenaTurn)}
              >
                {turn.turn}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

function GameSummary({ game, previews, onOpenTurn }: {
  game: GameAnalytics;
  previews: OpeningHandPreviews;
  onOpenTurn: (request: ReplayTurnRequest) => void;
}) {
  const turns = useMemo(() => summarizeTurns(game), [game]);
  const draws = useMemo(() => summarizeDraws(game, turns), [game, turns]);
  const openTurn = (arenaTurn: number) => onOpenTurn({ gameNumber: game.gameNumber, arenaTurn });

  return (
    <article className="game-summary" aria-label={`Game ${game.gameNumber}`}>
      <header className="game-summary-head">
        <h3>Game {game.gameNumber}</h3>
        <ResultPill result={game.result} />
        <ul>
          {gameFacts(game, turns).map((fact) => <li key={fact}>{fact}</li>)}
        </ul>
        {game.resultConfidence !== "exact" ? (
          <span className={`analytics-confidence is-${game.resultConfidence}`}>
            {game.resultConfidence === "derived" ? "Result inferred" : "Result not recorded"}
          </span>
        ) : null}
      </header>
      <div className="game-summary-body">
        <OpeningHands hands={game.openingHands} previews={previews} />
        <div className="game-summary-notes">
          <section>
            <h4>Draws</h4>
            <DrawNote draws={draws} game={game} />
          </section>
          <ReviewTurns turns={turns} onOpenTurn={openTurn} />
        </div>
      </div>
      {turns.length > 0 ? (
        <GameTurnTable gameNumber={game.gameNumber} turns={turns} onOpenTurn={openTurn} />
      ) : (
        <p className="match-game-empty">Turns weren't recorded for this game.</p>
      )}
    </article>
  );
}

export function MatchSummaryPanel({ games, onOpenTurn }: {
  games: GameAnalytics[];
  onOpenTurn: (request: ReplayTurnRequest) => void;
}) {
  const previews = useOpeningHandPreviews(games);
  if (games.length === 0) {
    return (
      <section className="panel">
        <StatusMessage>Arena didn't record enough of this match to summarize its games.</StatusMessage>
      </section>
    );
  }
  return (
    <section className="panel match-summary-panel">
      {games.map((game) => (
        <GameSummary key={game.id} game={game} previews={previews} onOpenTurn={onOpenTurn} />
      ))}
      <details className="game-summary-method">
        <summary>How this is measured</summary>
        <p>
          Draws are the ones Arena logged during play, so opening hands and other cards put into your hand don't count.
          Expected lands ignore scrying, searching and shuffling. "No land" needs a fully recorded turn with no land in
          hand. "Held" means a land was still in hand and none was played. A dash means the replay didn't show enough to tell.
        </p>
      </details>
    </section>
  );
}
