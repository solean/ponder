import { expect, test } from "./support/test";
import { dayKey, daysAgo, tile } from "./support/ui";

/** The date as the activity calendar announces it. */
const longDate = (ago: number) =>
  daysAgo(ago).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" });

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
    await expect(tile(page, "Streak")).toContainText("L1");
    await expect(tile(page, "Drafts")).toContainText(/^Drafts2/);
  });

  test("lists the newest matches first and links to them", async ({ page }) => {
    const recent = page.getByRole("link", { name: /^(win|loss) / });
    await expect(recent).toHaveCount(14);
    await expect(recent.first()).toHaveAccessibleName(/^loss Larkspur Cinder Aggro Ranked Ladder/);
    await recent.nth(1).click();
    await expect(page).toHaveURL("/matches/12");
  });

  test("the activity calendar opens a day's matches", async ({ page }) => {
    const day = page.getByRole("gridcell", { name: `${longDate(7)}: 4 matches, 3 wins, 1 loss`, exact: true });
    await day.focus();
    await day.press("Enter");
    const key = dayKey(daysAgo(7));
    await expect(page).toHaveURL(`/matches?from=${key}&to=${key}`);
    await expect(page.getByText("4 of 14 matches • 3-1 (75%)")).toBeVisible();
  });

  test("the activity calendar has a row for each weekday", async ({ page }) => {
    const calendar = page.getByRole("grid", { name: /14 matches played over the last 365 days/ });
    const rows = calendar.getByRole("row");
    await expect(rows).toHaveCount(7);
    await expect(calendar.getByRole("gridcell")).toHaveCount(365);
    for (const [index, weekday] of ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].entries()) {
      const cells = rows.nth(index).getByRole("gridcell");
      const names = await cells.evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));
      expect(names.length).toBeGreaterThanOrEqual(52);
      expect(names.filter((name) => !name?.startsWith(`${weekday}, `))).toEqual([]);
      // The first and last weeks can be cut short, so each cell names its week.
      const columns = await cells.evaluateAll((elements) => elements.map((element) => Number(element.getAttribute("aria-colindex"))));
      expect(columns).toEqual(columns.map((_, week) => columns[0]! + week));
    }
  });

  test("the keyboard moves through the activity calendar by week and day", async ({ page }) => {
    const day = (ago: number) => page.getByRole("gridcell", { name: `${longDate(ago)}: ` });
    await page.getByRole("group", { name: "Color activity by" }).getByRole("button", { name: "Win Rate" }).focus();
    await page.keyboard.press("Tab");
    await expect(day(0)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(day(0)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(day(7)).toBeFocused();
    await expect(page.getByRole("tooltip")).toContainText("3W – 1L");
    await page.keyboard.press("ArrowLeft");
    await expect(day(14)).toBeFocused();

    // Up and down stop at the ends of the week.
    const weekday = daysAgo(14).getDay();
    for (let row = weekday - 1; row >= 0; row -= 1) await page.keyboard.press("ArrowUp");
    await expect(day(14 + weekday)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(day(14 + weekday)).toBeFocused();
    for (let row = 0; row < 6; row += 1) await page.keyboard.press("ArrowDown");
    await expect(day(8 + weekday)).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(day(8 + weekday)).toBeFocused();

    // The calendar is one tab stop, and keeps its place.
    await page.keyboard.press("Tab");
    await expect(page.getByRole("gridcell").and(page.locator(":focus"))).toHaveCount(0);
    await page.keyboard.press("Shift+Tab");
    await expect(day(8 + weekday)).toBeFocused();
  });

  test("the activity calendar counts one win or loss in the singular", async ({ page }) => {
    await expect(page.getByRole("gridcell", { name: `${longDate(3)}: 1 match, 1 win, 0 losses`, exact: true })).toBeAttached();
    await expect(page.getByRole("gridcell", { name: `${longDate(1)}: 1 match, 0 wins, 1 loss`, exact: true })).toBeAttached();
  });

  test("activity can be coloured by win rate", async ({ page }) => {
    const group = page.getByRole("group", { name: "Color activity by" });
    await group.getByRole("button", { name: "Win Rate" }).click();
    await expect(group.getByRole("button", { name: "Win Rate" })).toHaveAttribute("aria-pressed", "true");
    await expect(group.getByRole("button", { name: "Matches" })).toHaveAttribute("aria-pressed", "false");
  });

  test("the current rank opens its season", async ({ page }) => {
    const rank = tile(page, "Constructed rank · S91");
    await expect(rank).toContainText("Platinum 4");
    await expect(rank).toContainText("from Gold 1");
    await rank.getByRole("link").click();
    await expect(page).toHaveURL("/seasons?ladder=constructed&season=current");
    await expect(page.getByRole("region", { name: "Rank progress" })).toContainText("Gold 1 to Platinum 4");
  });

  test("top decks and drafts link to their pages", async ({ page }) => {
    await page.getByRole("link", { name: /Cinder Aggro .*6 4W–2L 66\.7%/ }).click();
    await expect(page).toHaveURL("/decks/1");
    await page.goBack();
    await page.getByRole("link", { name: /Premier Draft · Testlands Reborn .*3W–1L/ }).click();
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

test.describe("when ranks can't load", () => {
  test.use({ allowedErrors: /status of 400 .*\/api\/rank-history/ });

  test("only the rank is missing", async ({ page }) => {
    await page.route("**/api/rank-history", (route) => route.fulfill({ status: 400, json: { error: "no ranks" } }));
    await page.goto("/");
    await expect(tile(page, "Constructed rank")).toContainText("couldn’t load rank");
    await expect(page.getByRole("link", { name: /^(win|loss) / })).toHaveCount(14);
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
