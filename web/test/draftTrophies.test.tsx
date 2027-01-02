import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DraftWins } from "../src/components/DraftWins";
import { buildDraftPerformance } from "../src/lib/draftPerformance";
import { draftSessionType } from "../src/lib/draftReport";
import type { DraftSession } from "../src/lib/types";

test("the session badge and performance chart agree on trophies", () => {
  const cases = [
    ["CubeDraft_Powered_20261215", 7, 2, true],
    ["CubeDraft_Power", 4, 2, false],
    ["CubeDraft_PoweredTraditional", 3, 0, true],
    ["CubeDraft_PowerTraditional", 2, 1, false],
    ["CubeDraft_Powered_PickTwo", 4, 1, true],
    ["CubeDraft_Powered_PickTwo", 3, 2, false],
    ["PickTwoDraft_FRA_20260929", 4, 1, true],
    ["PickTwoDraft_FRA_20260929", 3, 2, false],
  ] as const;
  const drafts = cases.map(([eventName, wins, losses, trophy], id): DraftSession => {
    const session = { id, eventName, wins, losses, startedAt: "", completedAt: "", isBotDraft: false, picks: 45, economy: null };
    const html = renderToStaticMarkup(<DraftWins format={draftSessionType(session)} wins={wins} />);
    expect(html.includes("draft-trophy")).toBe(trophy);
    if (trophy) expect(html).toContain(`aria-label="${wins}-win draft"`);
    return session;
  });
  const result = buildDraftPerformance(drafts, { format: null, setCode: null });
  expect(result.trophies).toBe(4);
  expect(result.points).toHaveLength(cases.length);
  for (const point of result.points) expect(point.trophy).toBe(cases[point.sessionId][3]);
});
