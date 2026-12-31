import type { MatchReplayFrame, MatchReplayFrameObject } from "../types";

/**
 * The replay as the API sends it. Consecutive frames repeat nearly every
 * object, so each distinct state is listed once and frames refer to it by index.
 */
export type CompactReplay = {
  objects: MatchReplayFrameObject[];
  frames: (Omit<MatchReplayFrame, "objects"> & { objects?: number[] })[];
};

/**
 * Restores each frame's objects. Frames share the object instances, which keeps
 * a long replay small in memory, so treat them as read-only.
 */
export function expandCompactReplay({ objects, frames }: CompactReplay): MatchReplayFrame[] {
  return frames.map((frame) => ({
    ...frame,
    objects: frame.objects?.map((index) => objects[index]),
  }));
}
