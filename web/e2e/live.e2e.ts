import { appendFileSync } from "node:fs";

import { expect, test } from "./support/test";
import { logHeader, matchStarted, matchWon } from "./support/arenaLog";

test.describe("tracking a running log", () => {
  test.use({ serverOptions: { config: { autoStartLive: true }, arenaLog: logHeader() } });

  test("a match appears live as Arena logs it, then lands in the history", async ({ page, server }) => {
    await page.goto("/");
    // With a log to follow, the app shows only the account signed in to Arena.
    const allTime = page.getByRole("article").filter({ hasText: "All time" });
    await expect(allTime).toContainText("8–5");

    appendFileSync(server.arenaLogPath, matchStarted("live-1", "Thistledown"));
    const live = page.getByRole("link", { name: "Open live match against Thistledown" });
    await expect(live).toBeVisible({ timeout: 15_000 });

    appendFileSync(server.arenaLogPath, matchWon("live-1", "Thistledown"));
    await expect(live).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByRole("link", { name: /^win Thistledown/ })).toBeVisible({ timeout: 15_000 });
    await expect(allTime).toContainText("9–5");
  });
});

test.describe("during a match", () => {
  test.use({ serverOptions: { scenario: "live-match" } });

  test("the header links to it from any page", async ({ page }) => {
    await page.goto("/decks");
    await page.getByRole("link", { name: "Open live match against Wintergreen" }).click();
    await expect(page.getByRole("heading", { name: "vs Wintergreen" })).toBeVisible();
  });

  test("the overlay shows mana, the library and what the opponent has played", async ({ page }) => {
    await page.goto("/overlay");
    const deck = page.getByRole("complementary", { name: "Cinder Aggro" });
    await expect(deck).toContainText("Game 1 submitted deck");
    await expect(deck.getByRole("listitem").filter({ hasText: "Cinder Hound" }).getByLabel("3 of 4 copies left")).toBeVisible();
    await expect(page.getByRole("complementary", { name: "Your mana" })).toContainText(/2\s*Lands/);
    const opponent = page.getByRole("complementary", { name: "Wintergreen" });
    await expect(opponent.getByRole("listitem").filter({ hasText: "Night Courier" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  });

  test("the overlay lists lands and sideboard on request", async ({ page }) => {
    await page.goto("/overlay");
    const deck = page.getByRole("complementary", { name: "Cinder Aggro" });
    await deck.getByRole("button", { name: /^Sideboard/ }).hover();
    await expect(page.getByRole("region", { name: "Sideboard" })).toContainText("Smash to Rubble");
    await deck.getByRole("button", { name: /^Lands/ }).hover();
    await expect(page.getByRole("region", { name: "Lands" })).toContainText("Mountain");
  });

  test("the overlay shows next-draw odds until they are turned off in Settings", async ({ page, context }) => {
    await page.goto("/overlay");
    const hound = page.getByRole("complementary", { name: "Cinder Aggro" }).getByRole("listitem").filter({ hasText: "Cinder Hound" });
    await expect(hound.getByLabel(/^3 of 4 copies left, [\d.]+% chance of drawing next$/)).toBeVisible();
    const settings = await context.newPage();
    await settings.goto("/settings");
    await settings.getByRole("switch", { name: "Next-draw odds" }).click();
    await expect(hound.getByLabel("3 of 4 copies left", { exact: true })).toBeVisible();
  });

  test("panels turned off in Settings leave the overlay", async ({ page, context }) => {
    await page.goto("/overlay");
    const opponent = page.getByRole("complementary", { name: "Wintergreen" });
    await expect(opponent).toBeVisible();
    const settings = await context.newPage();
    await settings.goto("/settings");
    await settings.getByRole("switch", { name: "Opponent cards" }).click();
    await expect(opponent).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Cinder Aggro" })).toBeVisible();
  });
});

test.describe("during a draft", () => {
  test.use({ serverOptions: { scenario: "live-draft" } });

  test("the overlay ranks the pack by win rate", async ({ page }) => {
    await page.goto("/overlay");
    const panel = page.getByRole("complementary", { name: "Pack 1 · Pick 2" });
    await expect(panel).toContainText("17Lands · TST Premier Draft");
    await expect(panel.getByLabel("4 cards in pack")).toBeVisible();
    await expect(panel.getByRole("listitem")).toContainText(["Ember Duelist", "Grove Caller", "Wildroot Surge", "The Hollow King"]);
  });
});

test("the overlay is empty between games", async ({ page }) => {
  await page.goto("/overlay");
  await expect(page.getByRole("main", { name: "Ponder game overlay" })).toBeAttached();
  await expect(page.getByRole("complementary")).toHaveCount(0);
});
