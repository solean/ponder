import type { ReactNode } from "react";
import { formatLife, lastSeenLife, type GameSummaryTurn, type LandDrop } from "../../lib/gameSummary";

const LAND_DROP_LABELS: Record<Exclude<LandDrop, "played" | "unknown">, string> = {
  none: "No land",
  held: "Held",
};

function Count({ value }: { value: number | undefined }) {
  if (value === undefined) return <span className="is-quiet">—</span>;
  return value === 0 ? <span className="is-quiet">0</span> : <>{value}</>;
}

function LandDropCell({ turn }: { turn: GameSummaryTurn }) {
  switch (turn.landDrop) {
    case "played":
      return <span className="is-quiet">{turn.landsPlayed > 1 ? `Played ${turn.landsPlayed}` : "Played"}</span>;
    case "unknown":
      return <span className="is-quiet">—</span>;
    default:
      return <span className={`game-turns-drop is-${turn.landDrop}`}>{LAND_DROP_LABELS[turn.landDrop]}</span>;
  }
}

/** A life total, with the change since it was last seen. */
function LifeCell({ turns, index, side }: {
  turns: GameSummaryTurn[];
  index: number;
  side: "selfLife" | "opponentLife";
}) {
  const life = turns[index]![side];
  if (life === undefined) return <span className="is-quiet">—</span>;
  const previous = lastSeenLife(turns, side, index);
  const change = previous === undefined ? 0 : life - previous;
  return (
    <>
      {formatLife(life)}
      {change !== 0 ? (
        <span className="game-turns-change">{change > 0 ? `+${change}` : formatLife(change)}</span>
      ) : null}
    </>
  );
}

/** One column per full turn. Each turn number opens the replay there. */
export function GameTurnTable({
  gameNumber,
  turns,
  onOpenTurn,
}: {
  gameNumber: number;
  turns: GameSummaryTurn[];
  onOpenTurn: (arenaTurn: number) => void;
}) {
  const hasUnknownDraws = turns.some((turn) => (turn.draws?.unknown ?? 0) > 0);
  const rows: { label: string; className?: string; cell: (turn: GameSummaryTurn, index: number) => ReactNode }[] = [
    { label: "Lands drawn", cell: (turn) => <Count value={turn.draws?.lands} /> },
    { label: "Spells drawn", cell: (turn) => <Count value={turn.draws?.spells} /> },
    ...(hasUnknownDraws
      ? [{ label: "Unknown draws", cell: (turn: GameSummaryTurn) => <Count value={turn.draws?.unknown} /> }]
      : []),
    { label: "Land drop", cell: (turn) => <LandDropCell turn={turn} /> },
    { label: "Spells you cast", cell: (turn) => <Count value={turn.spellsCast} /> },
    { label: "Your life", className: "is-self", cell: (_, index) => <LifeCell turns={turns} index={index} side="selfLife" /> },
    { label: "Opponent's life", className: "is-opponent", cell: (_, index) => <LifeCell turns={turns} index={index} side="opponentLife" /> },
  ];

  return (
    <div className="game-turns-wrap">
      <table className="game-turns" aria-label={`Game ${gameNumber} turn by turn`}>
        <thead>
          <tr>
            <th scope="col">Turn</th>
            {turns.map((turn) => (
              <th scope="col" key={turn.turn}>
                <button
                  type="button"
                  aria-label={`Turn ${turn.turn}, open in replay`}
                  title={`Open turn ${turn.turn} in the replay`}
                  onClick={() => onOpenTurn(turn.arenaTurn)}
                >
                  {turn.turn}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className={row.className}>
              <th scope="row">{row.label}</th>
              {turns.map((turn, index) => (
                <td key={turn.turn}>{row.cell(turn, index)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
