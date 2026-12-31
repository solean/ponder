import { type InspectableZoneKind } from "../../lib/replay";
import type { MatchCardPlay, MatchReplayFrameObject } from "../../lib/types";

export type MatchReplayZoneDialogState =
  | {
      source: "replay";
      side: "self" | "opponent";
      zone: InspectableZoneKind;
      objects: MatchReplayFrameObject[];
    }
  | {
      source: "observed";
      side: "self" | "opponent";
      zone: InspectableZoneKind;
      plays: MatchCardPlay[];
    };

/** Asks the replay to open one game at one of Arena's turn numbers. */
export type ReplayTurnRequest = { gameNumber: number; arenaTurn: number };
