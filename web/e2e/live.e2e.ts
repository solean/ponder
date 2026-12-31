import { appendFileSync } from "node:fs";

import { expect, test } from "./support/test";
import { logHeader, matchStarted, matchWon } from "./support/arenaLog";

test.describe("tracking a running log", () => {
  test.use({ serverOptions: { config: { autoStartLive: true }, arenaLog: logHeader() } });

  test("deleting during a match skips its result and tracks the next match", async ({ page, server }) => {
    await page.goto("/settings");
    appendFileSync(server.arenaLogPath, matchStarted("deleted", "Thistledown"));
    await expect(page.getByRole("link", { name: "Open live match against Thistledown" })).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Delete all data…" }).click();
    const confirm = page.getByRole("group", { name: "Delete all tracked data?" });
    await confirm.getByRole("button", { name: "Delete all data" }).click();
    await expect(page.getByText("Data deleted. A copy was saved to")).toBeVisible();

    appendFileSync(server.arenaLogPath, matchWon("deleted", "Thistledown") + logHeader() + matchWon("new", "Wintergreen"));
    await page.goto("/matches");
    await expect(page.getByRole("link", { name: /Wintergreen win/ })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("1 match • 1-0 (100%)", { exact: true })).toBeVisible();
  });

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
    const hound = deck.getByRole("listitem").filter({ hasText: "Cinder Hound" });
    await expect(hound.getByLabel("3 of 4 copies left")).toBeVisible();
    await expect(hound.locator(".overlay-card-art img")).toHaveAttribute("src", /art_crop/);
    await expect(hound.locator(".overlay-copies i")).toHaveCount(4);
    await expect(hound.locator(".overlay-copies .is-left")).toHaveCount(3);
    await expect(page.getByRole("complementary", { name: "Your mana" })).toContainText(/2\s*Lands/);
    const opponent = page.getByRole("complementary", { name: "Wintergreen" });
    const courier = opponent.getByRole("listitem").filter({ hasText: "Night Courier" });
    await expect(courier.getByLabel("1 copy seen")).toBeVisible();
    await expect(courier.locator(".overlay-card-art img")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  });

  for (const [title, card] of [["Lands", "Mountain"], ["Sideboard", "Smash to Rubble"]] as const) {
    test(`${title} stays below when it fits and moves right to clear the mana strip`, async ({ page }) => {
      await page.setViewportSize({ width: 1024, height: 720 });
      await page.goto("/overlay");
      const deck = page.getByRole("complementary", { name: "Cinder Aggro" });
      await deck.getByRole("button", { name: new RegExp(`^${title}`) }).hover();
      const menu = page.getByRole("region", { name: title });
      await expect(menu).toContainText(card);
      const placement = () => menu.evaluate(el => {
        const box = el.getBoundingClientRect();
        const deck = document.querySelector(".overlay-panel-deck")!.getBoundingClientRect();
        const mana = document.querySelector(".overlay-panel-mana")!.getBoundingClientRect();
        if (box.bottom > mana.top + 0.5 || box.top < 0 || box.right > innerWidth) return "clipped";
        if (box.top >= deck.bottom) return "below";
        return box.left >= deck.right ? "right" : "overlap";
      });
      await expect.poll(placement).toBe("below");
      await page.setViewportSize({ width: 1024, height: 600 });
      await expect.poll(placement).toBe("right");
      await page.setViewportSize({ width: 1024, height: 720 });
      await expect.poll(placement).toBe("below");
    });
  }

  test("a tall sideboard compresses beside the deck and returns to full rows when space opens up", async ({ page, browserName }) => {
    test.fixme(browserName === "webkit", "IXN-239: the last row is slightly clipped");
    await page.route("**/api/live", async route => {
      const response = await route.fetch();
      const { live } = await response.json();
      const main = live.deck.filter((card: { section: string }) => card.section === "main");
      const sideboard = [...live.deck, ...live.opponentObservedCards].map(card => ({ ...card, section: "sideboard", quantity: 1 }));
      await route.fulfill({ json: { live: { ...live, deck: [...main, ...sideboard] } } });
    });
    await page.setViewportSize({ width: 1024, height: 540 });
    await page.goto("/overlay");
    await page.getByRole("button", { name: /^Sideboard/ }).hover();
    const side = page.getByRole("region", { name: "Sideboard" });
    await expect(side.getByRole("list")).toHaveClass(/is-fitted/);
    await expect(side.getByRole("listitem").last()).toBeInViewport({ ratio: 0.99 });
    const box = await side.evaluate(el => el.getBoundingClientRect().toJSON());
    expect(box.top).toBe(0);
    expect(box.left).toBeGreaterThanOrEqual(await page.locator(".overlay-panel-deck").evaluate(el => el.getBoundingClientRect().right));
    expect(box.bottom).toBeLessThanOrEqual(await page.locator(".overlay-panel-mana").evaluate(el => el.getBoundingClientRect().top));
    await page.setViewportSize({ width: 1024, height: 1240 });
    await expect(side.getByRole("list")).not.toHaveClass(/is-fitted/);
    await expect.poll(() => side.evaluate(el => el.getBoundingClientRect().left)).toBe(0);
  });

  test("the native cursor can cross Sideboard to reach Lands and still switch menus", async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 600 });
    await page.goto("/overlay?cornerButton=1");
    const pointAt = (element: Element) => {
      const rect = element.getBoundingClientRect();
      window.dispatchEvent(new CustomEvent("ponder:overlay-pointer", {
        detail: { x: (rect.left + rect.width / 2) / innerWidth, y: (rect.top + rect.height / 2) / innerHeight },
      }));
    };
    const lands = page.getByRole("button", { name: /^Lands/ });
    const sideboard = page.getByRole("button", { name: /^Sideboard/ });
    await expect(lands).toContainText(/\d+\/24/);
    await lands.evaluate(pointAt);
    const mountain = page.getByRole("region", { name: "Lands" }).getByRole("listitem");
    await expect(mountain).toContainText("Mountain");
    await expect(mountain.locator(".overlay-card-count")).toContainText("/24");
    await sideboard.evaluate(pointAt);
    await mountain.locator(".overlay-card-art").evaluate(pointAt);
    await expect(page.getByRole("tooltip").getByRole("img", { name: "Mountain" })).toBeVisible();
    await lands.evaluate(pointAt);
    await sideboard.evaluate(pointAt);
    const side = page.getByRole("region", { name: "Sideboard" });
    await expect(side).toContainText("Smash to Rubble");
    await side.locator(".overlay-card-art").evaluate(pointAt);
    await expect(page.getByRole("tooltip").getByRole("img", { name: "Smash to Rubble" })).toBeVisible();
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
    await expect(panel.getByText("Format avg. 56.0%")).toBeVisible();
    await expect(panel.locator(".overlay-card-art img")).toHaveCount(4);
    await expect(panel.getByRole("listitem").first()).toContainText("62.4%");
    await expect(panel.getByRole("listitem")).toContainText(["Ember Duelist", "Grove Caller", "Wildroot Surge", "The Hollow King"]);
  });

  test("the list leaves room for on-card ratings in a full pack", async ({ page }) => {
    // The fixture has no Arena installation to supply the visual order.
    await page.route("**/api/live/draft", async route => {
      const response = await route.fetch();
      const { draft } = await response.json();
      const pack = Array.from({ length: 15 }, (_, i) => draft.pack[i % draft.pack.length]);
      await route.fulfill({ json: { draft: { ...draft, pack, displayPack: pack } } });
    });
    await page.goto("/overlay?cornerButton=1");
    const panel = page.getByRole("complementary", { name: "Pack 1 · Pick 2" });
    const badges = page.locator(".draft-card-badge");
    await expect(badges).toHaveCount(15);
    await expect(badges.first()).toContainText("62.4%");
    // A 16:9 window, and Arena on a laptop screen.
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1512, height: 945 }]) {
      await page.setViewportSize(viewport);
      const right = await panel.evaluate(el => el.getBoundingClientRect().right);
      expect(right).toBeLessThan(await badges.first().evaluate(el => el.getBoundingClientRect().left));
      await expect(panel.getByRole("listitem").last()).toBeInViewport({ ratio: 0.99 });
    }
  });
});

test("the overlay is empty between games", async ({ page }) => {
  await page.goto("/overlay");
  await expect(page.getByRole("main", { name: "Ponder game overlay" })).toBeAttached();
  await expect(page.getByRole("complementary")).toHaveCount(0);
});
