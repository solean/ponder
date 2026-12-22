/** Who takes an Arena turn, when the play/draw is known. Arena numbers turns
    across both players, so odd turns belong to whoever was on the play. */
export function replayActiveSide(turn: number | undefined, playDraw?: "play" | "draw" | ""): "self" | "opponent" | null {
  if (typeof turn !== "number" || turn <= 0 || !playDraw) return null;
  return (turn % 2 === 1) === (playDraw === "play") ? "self" : "opponent";
}

export type ReplayPhaseKey = "beginning" | "main1" | "combat" | "main2" | "ending";

/** The five phases in turn order, with the short labels the turn band shows. */
export const REPLAY_PHASES: readonly { key: ReplayPhaseKey; label: string; name: string }[] = [
  { key: "beginning", label: "Begin", name: "Beginning phase" },
  { key: "main1", label: "Main 1", name: "Precombat main phase" },
  { key: "combat", label: "Combat", name: "Combat phase" },
  { key: "main2", label: "Main 2", name: "Postcombat main phase" },
  { key: "ending", label: "End", name: "Ending phase" },
];

/** Normalizes a saved frame phase ("main1", "Phase_Main1", "combat") to a key. */
export function replayPhaseKey(phase: string | undefined): ReplayPhaseKey | null {
  const normalized = (phase ?? "").trim().toLowerCase().replace(/^phase_/, "").replace(/_/g, "");
  switch (normalized) {
    case "beginning":
      return "beginning";
    case "main1":
      return "main1";
    case "combat":
      return "combat";
    case "main2":
      return "main2";
    case "ending":
      return "ending";
    default:
      return null;
  }
}

/** Short turn chip text: the round number, plus whose turn it is when known. */
export function replayTurnChipLabel(turn: number | undefined, playDraw?: "play" | "draw" | ""): string {
  if (typeof turn !== "number" || turn <= 0) return "Pre-game";
  const side = replayActiveSide(turn, playDraw);
  const round = Math.ceil(turn / 2);
  return side ? `T${round} · ${side === "self" ? "You" : "Opp"}` : `T${round}`;
}
