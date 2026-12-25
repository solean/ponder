import type { GameAnalytics, GameLandTurn } from "./types";
import { arenaTurnToFullTurn } from "./turns";

/**
 * What happened to your land drop in a turn. "held" means a land stayed in
 * hand, which is often right, so it is a prompt to look and not a mistake.
 */
export type LandDrop = "played" | "none" | "held" | "unknown";

/** One full turn, covering both players' halves. Missing values were never seen. */
export type GameSummaryTurn = {
  turn: number;
  /** Arena's own turn number for the first half seen, where the replay opens. */
  arenaTurn: number;
  /** Arena's turn number for your half, when seen. */
  ownArenaTurn?: number;
  draws?: { lands: number; spells: number; unknown: number };
  landDrop: LandDrop;
  landsPlayed: number;
  spellsCast?: number;
  selfLife?: number;
  opponentLife?: number;
};

const MISSED_LAND_DROP = "missed_land_drop";

function landDropFor(
  landTurn: GameLandTurn | undefined,
  landsPlayed: number,
  isFlagged: boolean,
): LandDrop {
  const status = landTurn?.landDropStatus;
  if (landsPlayed > 0 || status === "land_played") return "played";
  if (status === "no_land_available") return "none";
  if (status === "land_available" || isFlagged) return "held";
  return "unknown";
}

/** Merges Arena's per-player turns into the full turns shown to users. */
export function summarizeTurns(game: GameAnalytics): GameSummaryTurn[] {
  const stats = new Map(game.turnStats.map((stat) => [stat.turnNumber, stat]));
  const landTurns = new Map(
    (game.landAnalytics?.turns ?? []).map((turn) => [turn.turnNumber, turn]),
  );
  const flagged = new Set(
    game.flags
      .filter((flag) => flag.flag === MISSED_LAND_DROP)
      .map((flag) => flag.turnNumber),
  );
  const arenaTurns = [...new Set([...stats.keys(), ...landTurns.keys()])]
    .filter((turn) => turn > 0)
    .sort((left, right) => left - right);

  const turns = new Map<number, GameSummaryTurn>();
  for (const arenaTurn of arenaTurns) {
    const number = arenaTurnToFullTurn(arenaTurn);
    const stat = stats.get(arenaTurn);
    const landTurn = landTurns.get(arenaTurn);
    const turn: GameSummaryTurn = turns.get(number) ?? {
      turn: number,
      arenaTurn,
      landDrop: "unknown",
      landsPlayed: 0,
    };

    if (landTurn) {
      turn.draws = {
        lands: (turn.draws?.lands ?? 0) + landTurn.landsDrawn,
        spells: (turn.draws?.spells ?? 0) + landTurn.spellsDrawn,
        unknown: (turn.draws?.unknown ?? 0) + landTurn.unknownDrawn,
      };
    }
    if (stat) turn.spellsCast = (turn.spellsCast ?? 0) + stat.spellsCast;

    // Each half stores its last snapshot, so the later half wins when it has one.
    turn.selfLife = stat?.selfLife ?? turn.selfLife;
    turn.opponentLife = stat?.opponentLife ?? turn.opponentLife;

    if ((landTurn?.isPlayerTurn ?? stat?.isPlayerTurn) === true) {
      turn.ownArenaTurn = arenaTurn;
      turn.landsPlayed = Math.max(stat?.landsPlayed ?? 0, landTurn?.landsPlayed ?? 0);
      turn.landDrop = landDropFor(landTurn, turn.landsPlayed, flagged.has(arenaTurn));
    }
    turns.set(number, turn);
  }
  return [...turns.values()];
}

/** Life totals can end below zero, so they get a proper minus sign. */
export function formatLife(life: number): string {
  return life < 0 ? `−${-life}` : `${life}`;
}

/** The last life total seen for a player, looking only at turns before `end`. */
export function lastSeenLife(
  turns: GameSummaryTurn[],
  side: "selfLife" | "opponentLife",
  end = turns.length,
): number | undefined {
  for (let index = end - 1; index >= 0; index -= 1) {
    const life = turns[index]?.[side];
    if (life !== undefined) return life;
  }
  return undefined;
}

export type DrawSummary = {
  lands: number;
  unknown: number;
  total: number;
  /** Lands an average run would have drawn; missing when the deck isn't fully known. */
  expectedLands?: number;
};

/** Totals the recorded draws, or returns null when the replay recorded none. */
export function summarizeDraws(
  game: GameAnalytics,
  turns: GameSummaryTurn[],
): DrawSummary | null {
  let lands = 0;
  let spells = 0;
  let unknown = 0;
  for (const { draws } of turns) {
    lands += draws?.lands ?? 0;
    spells += draws?.spells ?? 0;
    unknown += draws?.unknown ?? 0;
  }
  const total = lands + spells + unknown;
  if (total === 0) return null;
  const library = game.openingLibrary;
  return {
    lands,
    unknown,
    total,
    expectedLands:
      library && library.cards >= total
        ? (library.lands / library.cards) * total
        : undefined,
  };
}
