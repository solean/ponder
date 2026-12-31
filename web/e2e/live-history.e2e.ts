import { appendFileSync } from "node:fs";

import { expect, test } from "./support/test";
import { logHeader, matchStarted, matchWon } from "./support/arenaLog";

const tracking = { config: { autoStartLive: true }, arenaLog: logHeader() };
const titlebar = "**/api/live?view=titlebar";
const afterPoll = { timeout: 12_000 };

test.describe("first match", () => {
  test.use({ serverOptions: { ...tracking, scenario: "empty" } });

  test("finishes setup when a match starts and ends between title bar polls", async ({ page, server }) => {
    const first = page.waitForResponse(titlebar);
    await page.goto("/");
    await expect(page.getByRole("progressbar", { name: "Setup progress" })).toBeVisible();
    expect((await (await first).json()).live).toBeNull();

    appendFileSync(server.arenaLogPath, matchStarted("quick", "Thistledown") + matchWon("quick", "Thistledown"));
    await expect(page.getByRole("link", { name: /^win Thistledown/ })).toBeVisible(afterPoll);
    await expect(page.getByRole("progressbar", { name: "Setup progress" })).toHaveCount(0);
    await expect(page.getByRole("article").filter({ hasText: "All time" })).toContainText("1–0");
  });

  test("catches up when the first poll already includes a completed match", async ({ page, server }) => {
    // Force the startup order: empty history, catch-up commit, first live response.
    let release!: () => void;
    const ready = new Promise<void>((resolve) => { release = resolve; });
    await page.route(titlebar, async (route) => {
      await ready;
      await route.continue();
    });
    await page.goto("/");
    try {
      await expect(page.getByRole("progressbar", { name: "Setup progress" })).toBeVisible();
      appendFileSync(server.arenaLogPath, matchWon("catch-up", "Wintergreen"));
      await expect.poll(async () => (await (await page.request.get("/api/overview")).json()).totalMatches).toBe(1);
    } finally {
      release();
    }
    await expect(page.getByRole("link", { name: /^win Wintergreen/ })).toBeVisible();
  });

  test("a rank snapshot updates the open season page", async ({ page, server }) => {
    await page.goto("/seasons");
    await expect(page.getByText("No ranked matches tracked for this selection")).toBeVisible();
    appendFileSync(server.arenaLogPath, matchWon("ranked", "Thistledown") +
      '<== RankGetCombinedRankInfo(rank)\n{"constructedSeasonOrdinal":92,"constructedClass":"Gold","constructedLevel":3,"constructedStep":1}\n');
    await expect(page.getByText("Constructed · season 92")).toBeVisible(afterPoll);
  });
});

test.describe("open history pages", () => {
  test.use({ serverOptions: tracking });

  test("a deck submission updates the open deck", async ({ page, server }) => {
    await page.goto("/decks/1");
    await expect(page.getByRole("heading", { name: "Cinder Aggro" })).toBeVisible();
    appendFileSync(server.arenaLogPath,
      '[UnityCrossThreadLogger]==> EventSetDeckV3 {"id":"update","request":{"EventName":"Ladder","Summary":{"DeckId":"deck-cinder","Name":"Cinder Rush"},"Deck":{"MainDeck":[{"cardId":990011,"quantity":4}]}}}\n');
    await expect(page.getByRole("heading", { name: "Cinder Rush" })).toBeVisible(afterPoll);
  });

  test("an additional pick updates the open draft report", async ({ page, server }) => {
    await page.goto("/drafts/1");
    const picks = page.getByRole("article", { name: "Pack 3" }).getByRole("listitem");
    await expect(picks).toHaveCount(14);
    appendFileSync(server.arenaLogPath,
      '[UnityCrossThreadLogger]==> EventPlayerDraftMakePick {"id":"extra","request":{"DraftId":"draft-premier","GrpIds":[990011],"Pack":3,"Pick":15}}\n');
    await expect(picks).toHaveCount(15, afterPoll);
  });
});
