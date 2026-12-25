import { afterEach, expect, spyOn, test } from "bun:test";
import { api } from "../src/lib/api";
import { expandCompactReplay, type CompactReplay } from "../src/lib/replay/compact";

const object = (instanceId: number, isTapped = false) => ({
  instanceId, cardId: 100 + instanceId, playerSide: "self" as const, zoneType: "battlefield",
  isToken: false, isTapped, hasSummoningSickness: false,
});
const replay: CompactReplay = {
  objects: [object(1), object(2), object(1, true)],
  frames: [{ id: 10, objects: [0, 1] }, { id: 11, turnNumber: 2 }, { id: 12, objects: [1, 2] }],
};

let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | undefined;
afterEach(() => fetchSpy?.mockRestore());

test("restores each frame's objects in order", () => {
  const frames = expandCompactReplay(replay);
  expect(frames.map((frame) => frame.id)).toEqual([10, 11, 12]);
  expect(frames[0].objects).toEqual([object(1), object(2)]);
  expect(frames[1]).toMatchObject({ id: 11, turnNumber: 2 });
  expect(frames[1].objects).toBeUndefined();
  expect(frames[2].objects).toEqual([object(2), object(1, true)]);
  expect(frames[2].objects?.[0]).toBe(frames[0].objects?.[1]);
});

test("api.matchReplay returns expanded frames", async () => {
  fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(replay)) as unknown as typeof fetch);
  expect(await api.matchReplay(5)).toEqual(expandCompactReplay(replay));
});
