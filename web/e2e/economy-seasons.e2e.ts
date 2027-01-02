import { expect, test } from "./support/test";
import { choose, tile } from "./support/ui";

test.describe("economy", () => {
  test("shows balances and what each event cost", async ({ page }) => {
    await page.goto("/economy");
    await expect(page.getByText("6 snapshots tracked")).toBeVisible();
    await expect(tile(page, "Gold")).toContainText("5,750");
    await expect(tile(page, "Gold")).toContainText("+750 since prior snapshot");
    await expect(tile(page, "Gems")).toContainText("2,550");
    await expect(tile(page, "Vault progress")).toContainText("42.5%");
    await expect(tile(page, "Wildcards")).toContainText(/5\s*Rare\s*1\s*Mythic/);

    const totals = page.getByRole("region", { name: "Totals by event" });
    await expect(totals.getByRole("row", { name: "TST Premier Draft 1 3–1 3.0 — −500" })).toBeVisible();
    await expect(totals.getByRole("row", { name: "TST Quick Draft 1 0–1 0.0 −5,000 +50" })).toBeVisible();
    const runs = page.getByRole("region", { name: "Individual runs" });
    await expect(runs.getByRole("row", { name: /Premier Draft.*−1,500 gems \+1,000 gems — −500/ })).toBeVisible();
  });

  test.describe("in a short window", () => {
    test.use({ viewport: { width: 1280, height: 500 } });

    test("the keyboard can scroll the page, which has no controls", async ({ page }) => {
      await page.goto("/economy");
      await expect(page.getByText("6 snapshots tracked")).toBeVisible();
      const main = page.getByRole("main", { name: "Page content" });
      await expect(main).toHaveAttribute("tabindex", "0");
      await main.focus();
      await page.keyboard.press("PageDown");
      await expect.poll(() => main.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

      // Every other page has something in it to focus.
      await page.getByRole("link", { name: "Overview", exact: true }).click();
      await expect(page.getByRole("grid")).toBeVisible();
      await expect(page.getByRole("main")).not.toHaveAttribute("tabindex");
    });
  });

  test("a long list of runs can be scrolled from the keyboard", async ({ page }) => {
    await page.goto("/economy");
    const scroller = page.getByRole("group", { name: "Individual runs" });
    await expect(page.getByRole("region", { name: "Individual runs" }).getByRole("row")).toHaveCount(3);
    await expect(scroller).toHaveCount(0);

    await page.route("**/api/economy", async (route) => {
      const history = await (await route.fetch()).json();
      const eventRuns = Array.from({ length: 40 }, (_, index) => ({ ...history.eventRuns[0], id: index + 1 }));
      await route.fulfill({ json: { ...history, eventRuns } });
    });
    await page.reload();
    await expect(scroller).toHaveAttribute("tabindex", "0");
    await expect(page.getByRole("main", { name: "Page content" })).toHaveAttribute("tabindex", "0");
    await scroller.focus();
    await page.keyboard.press("PageDown");
    await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  });

  test.describe("before any snapshot", () => {
    test.use({ serverOptions: { scenario: "empty" } });

    test("points to the importer", async ({ page }) => {
      await page.goto("/economy");
      await expect(page.getByRole("heading", { name: "No economy snapshots yet" })).toBeVisible();
      await page.getByRole("link", { name: "Import Arena Logs" }).click();
      await expect(page).toHaveURL("/settings");
    });
  });
});

test.describe("seasons", () => {
  test("breaks the season down by tier and lists earlier ones", async ({ page }) => {
    await page.goto("/seasons?ladder=constructed&season=current");
    const tiers = page.getByRole("region", { name: "Win rate by tier" });
    await expect(tiers.getByRole("row", { name: "Platinum 2 1W–1L 50.0% +1" })).toBeVisible();
    await expect(tiers.getByRole("row", { name: "Gold 4 3W–1L 75.0% +6" })).toBeVisible();
    const history = page.getByRole("region", { name: "Season history" });
    await expect(history.getByRole("row", { name: "Season 91 6 4W–2L 66.7% Platinum 4 +7" })).toBeVisible();
    await expect(history.getByRole("row", { name: "Season 90 2 1W–1L 50.0% Gold 2 +1" })).toBeVisible();
  });

  test("the ladder and season filters live in the address", async ({ page }) => {
    await page.goto("/seasons");
    const filters = page.getByRole("group", { name: "Season details filters" });
    const progress = page.getByRole("region", { name: "Rank progress" });
    await expect(progress).toContainText("Gold 1 to Platinum 4");
    await choose(filters, "Season", /90/);
    await expect(page.getByText("Constructed · season 90")).toBeVisible();
    await expect(progress).toContainText("Season 90 • 2 ranked snapshots");
    await expect(page.getByRole("region", { name: "Win rate by tier" }).getByRole("row", { name: /^Platinum/ })).toHaveCount(0);
    await filters.getByRole("button", { name: "Limited" }).click();
    await expect(page.getByText(/^Limited · (season|all)/)).toBeVisible();
    await expect(progress).toContainText("Limited · Trend");
    await expect(page).toHaveURL(/ladder=limited/);
    await page.reload();
    await expect(filters.getByRole("button", { name: "Limited" })).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("empty database", () => {
  test.use({ serverOptions: { scenario: "empty" } });

  for (const [path, message] of [
    ["/matches", "No matches found for the current filters."],
    ["/decks", "No decks found for the current filters."],
    ["/drafts", "No draft sessions match these filters."],
    ["/seasons", "No ranked matches tracked for this selection"],
  ]) {
    test(`${path} says there is nothing yet`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByText(message)).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    });
  }
});
