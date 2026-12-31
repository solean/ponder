import { expect, test } from "./support/test";
import { choose, dayKey, daysAgo, tile } from "./support/ui";

test.describe("with matches", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Testmage#12345" })).toBeVisible();
  });

  test("summarises recent form, the last session and the all-time record", async ({ page }) => {
    await expect(tile(page, "Last 10 matches")).toContainText("7–3");
    await expect(tile(page, "All time")).toContainText("9–5");
    await expect(tile(page, "All time")).toContainText("64.3% · 14 matches");
    const session = page.getByRole("article").filter({ hasText: "Last session" });
    await expect(session).toContainText("0–1");
    await expect(session).toContainText("Cinder Aggro");
  });

  test("lists the newest matches first and links to them", async ({ page }) => {
    const recent = page.getByRole("link", { name: /^(win|loss) / });
    await expect(recent).toHaveCount(8);
    await expect(recent.first()).toHaveAccessibleName(/^loss Larkspur Cinder Aggro Ranked Ladder/);
    await recent.nth(1).click();
    await expect(page).toHaveURL("/matches/12");
  });

  test("the activity calendar opens a day's matches", async ({ page }) => {
    const label = daysAgo(7).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });
    const day = page.getByRole("gridcell", { name: `${label}: 4 matches, 3 wins, 1 losses` });
    await day.focus();
    await day.press("Enter");
    const key = dayKey(daysAgo(7));
    await expect(page).toHaveURL(`/matches?from=${key}&to=${key}`);
    await expect(page.getByText("4 of 14 matches • 3-1 (75%)")).toBeVisible();
  });

  test("activity can be coloured by win rate", async ({ page }) => {
    const group = page.getByRole("group", { name: "Color activity by" });
    await group.getByRole("button", { name: "Win Rate" }).click();
    await expect(group.getByRole("button", { name: "Win Rate" })).toHaveAttribute("aria-pressed", "true");
    await expect(group.getByRole("button", { name: "Matches" })).toHaveAttribute("aria-pressed", "false");
  });

  test("rank progress follows the ladder and season filters", async ({ page }) => {
    const filters = page.getByRole("group", { name: "Rank trend filters" });
    await expect(page.getByText("Gold 1 to Platinum 4")).toBeVisible();
    await choose(filters, "Season", /90/);
    await expect(page.getByText("Season 90 • 2 ranked snapshots")).toBeVisible();
    await filters.getByRole("button", { name: "Limited" }).click();
    await expect(page.getByText("Limited · Trend")).toBeVisible();
    await filters.getByRole("link", { name: "Season details" }).click();
    await expect(page).toHaveURL(/\/seasons\?ladder=limited/);
  });

  test("top decks and drafts link to their pages", async ({ page }) => {
    await page.getByRole("link", { name: /^Cinder Aggro Ranked Ladder · 6 matches 66\.7% 4W – 2L/ }).click();
    await expect(page).toHaveURL("/decks/1");
    await page.goBack();
    await page.getByRole("link", { name: /^Premier Draft · Testlands Reborn .*42 picks 3W–1L/ }).click();
    await expect(page).toHaveURL("/drafts/1");
  });

  test("splits add up to every match", async ({ page }) => {
    // They cover the newest 500 matches, so the panel names its sample.
    await expect(page.getByRole("main")).toContainText(/Performance Splits\s*last 14 matches · 14 decided/);
    for (const split of [
      /Constructed\s*6W–3L/, /Limited\s*3W–2L/, /On the play\s*9W–2L/, /On the draw\s*0W–3L/,
      /Best of one\s*8W–5L/, /Best of three\s*1W–0L/,
    ]) {
      await expect(page.getByRole("main")).toContainText(split);
    }
  });
});

test.describe("first run", () => {
  test.use({ serverOptions: { scenario: "empty" } });

  test("walks through setup and starts tracking", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Let.s get you tracking/ })).toBeVisible();
    const progress = page.getByRole("progressbar", { name: "Setup progress" });
    await expect(progress).toHaveAttribute("aria-valuenow", "1");
    await page.getByRole("button", { name: "Start live tracking" }).click();
    await expect(page.getByRole("listitem", { name: "Live tracking is running" })).toContainText("Done");
    await expect(progress).toHaveAttribute("aria-valuenow", "2");
  });

  test("offers to open Arena when it has no log yet", async ({ page }) => {
    await page.goto("/");
    const step = page.getByRole("listitem", { name: /log file was found/ });
    const launched = page.waitForRequest("**/api/runtime/arena/launch");
    await step.getByRole("button", { name: "Open Arena" }).click();
    await launched;
  });
});
