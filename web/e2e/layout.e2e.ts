import type { Locator } from "@playwright/test";

import { expect, test, type Page } from "./support/test";
import { openTab } from "./support/ui";
import { unreachableTargets } from "./support/targets";

// Card art and printings come from Scryfall, which tests can't reach.
test.use({ allowedErrors: /status of 502 .*\/api\/cards\/\d+\/printings/ });

// 1200 × 760 is the smallest window the app allows.
const SIZES = [
  { width: 1200, height: 760 },
  { width: 1280, height: 800 },
  { width: 1600, height: 1000 },
];

/** Live tracking with a recent sync, and an update to announce. */
async function trackWithUpdateNotice(page: Page) {
  await page.route("**/api/runtime/status", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: {
        ...(await response.json()),
        liveRunning: true,
        activeLogPathExists: true,
        detailedLogs: "enabled",
        lastImport: undefined,
        liveLastTickAt: new Date(Date.now() - 12.5 * 60_000).toISOString(),
        updateCheck: {
          currentVersion: "1.20.0",
          latestVersion: "1.21.0",
          updateAvailable: true,
          releaseUrl: "https://github.com/solean/ponder/releases",
        },
      },
    });
  });
}

/** Leaves room for the macOS window buttons, as the desktop app does. */
async function asDesktopWindow(page: Page) {
  await page.evaluate(() => document.documentElement.classList.add("is-mac-desktop"));
  await page.evaluate(() => document.fonts.ready);
}

/** Whether text is cut off, or the titlebar's controls run into each other. */
async function titlebarProblems(page: Page): Promise<string[]> {
  return page.locator(".titlebar").evaluate((titlebar) => {
    const problems = [...titlebar.querySelectorAll<HTMLElement>(".live-status > *")]
      .filter((part) => part.scrollWidth > part.clientWidth)
      .map((part) => `"${part.innerText}" is cut off`);
    const items = [titlebar.querySelector(".tabs")!, ...titlebar.querySelector(".topbar-controls")!.children];
    items.forEach((item, index) => {
      if (index > 0 && item.getBoundingClientRect().left < items[index - 1].getBoundingClientRect().right) {
        problems.push(`${item.className} overlaps ${items[index - 1].className}`);
      }
    });
    return problems;
  });
}

/** How many of a grid's children sit on each row. */
async function rowCounts(grid: Locator): Promise<number[]> {
  return grid.evaluate((element) => {
    const rows = new Map<number, number>();
    for (const child of element.children) {
      const top = Math.round(child.getBoundingClientRect().top);
      rows.set(top, (rows.get(top) ?? 0) + 1);
    }
    return [...rows.values()];
  });
}

async function smallestSide(control: Locator): Promise<number> {
  const box = await control.boundingBox();
  return box ? Math.min(box.width, box.height) : 0;
}

for (const size of SIZES) {
  test.describe(`at ${size.width}px`, () => {
    test.use({ viewport: size });

    test("the titlebar shows the player and last sync beside an update notice", async ({ page }) => {
      await trackWithUpdateNotice(page);
      await page.goto("/");
      await asDesktopWindow(page);
      const status = page.getByRole("link", { name: /^Testmage#12345\W+live tracker on\W+12m ago/ });
      await expect(status.getByText("Testmage#12345")).toBeVisible();
      await expect(status.getByText("12m ago")).toBeVisible();
      await expect(status).toHaveAttribute("title", /Testmage#12345 · live tracker on · 12m ago/);
      await expect(page.getByRole("link", { name: /Ponder 1\.21\.0 is available/ })).toContainText("Update");
      await expect.poll(() => titlebarProblems(page)).toEqual([]);
    });

    test("the titlebar shows a match in progress beside an update notice", async ({ page }) => {
      await trackWithUpdateNotice(page);
      await page.route("**/api/live?view=titlebar", (route) =>
        route.fulfill({
          json: {
            live: { match: { id: 1, eventName: "Ladder", opponent: "Thistledown", deckName: "" }, gameNumber: 1, turnNumber: 12 },
            historyRevision: 0,
          },
        }),
      );
      await page.goto("/");
      await asDesktopWindow(page);
      const live = page.getByRole("link", { name: "Open live match against Thistledown" });
      await expect(live).toContainText("vs Thistledown");
      await expect(live).toHaveAttribute("title", /Game 1 · Turn 12/);
      await expect.poll(() => titlebarProblems(page)).toEqual([]);
    });

    test("metrics fill their rows evenly", async ({ page }) => {
      // Polled because panels slide in one after another.
      await page.goto("/");
      await expect.poll(() => rowCounts(page.locator(".stat-strip"))).toEqual([7]);
      await page.goto("/drafts");
      await expect.poll(() => rowCounts(page.locator(".draft-rate-summary"))).toEqual([6]);
    });

    test("nothing on the Overview spills out of its panel", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("grid")).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const spilling = () =>
        page.locator(".stat-tile, .dense-table, .activity-heatmap, .split-row-label").evaluateAll((elements) =>
          elements.filter((element) => element.scrollWidth > element.clientWidth).map((element) => element.className));
      await expect.poll(spilling).toEqual([]);
    });

    test("card usage tables fit their panels", async ({ page }) => {
      await page.goto("/cards/990011");
      await expect(page.getByRole("columnheader", { name: "Last Played" })).toHaveCount(2);
      await page.evaluate(() => document.fonts.ready);
      for (const wrap of await page.locator(".table-wrap").all()) {
        await expect.poll(() => wrap.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
      }
    });
  });
}

test("the event win rate leads with a rate that has a value", async ({ page }) => {
  await page.goto("/drafts");
  // The seed has two finished events, too few for either rolling window.
  const chips = page.locator(".draft-rate-summary > *");
  await expect(chips.first()).toHaveClass(/rank-chip--selected/);
  await expect(chips.first()).toHaveText("All events60.0%");
  await expect(page.locator(".draft-rate-summary .rank-chip--selected")).toHaveCount(1);
  await expect(chips.nth(4)).toHaveText("Last 10 events—");
  await expect(chips.nth(5)).toHaveText("Last 50 events—");
});

test("a long deck name leaves room for five colors in the card usage table", async ({ page }) => {
  await page.setViewportSize(SIZES[0]);
  await page.route(/\/api\/cards\/990011$/, async (route) => {
    const response = await route.fetch();
    const card = await response.json();
    Object.assign(card.decks.find((deck: { isDraft: boolean }) => !deck.isDraft), {
      deckName: "Five-Color Legends of the Ancient Testlands (Companion)",
      colors: ["W", "U", "B", "R", "G"],
      inMainboard: false,
    });
    await route.fulfill({ response, json: card });
  });
  await page.goto("/cards/990011");
  const colors = page.locator(".card-usage-table tbody tr").first().locator("td").nth(1);
  await expect(colors.locator("img")).toHaveCount(5);
  await expect
    .poll(() => colors.evaluate((cell) => cell.getBoundingClientRect().right - cell.querySelector("img:last-child")!.getBoundingClientRect().right))
    .toBeGreaterThanOrEqual(0);
  const wrap = page.locator(".table-wrap").first();
  expect(await wrap.evaluate((element) => element.scrollWidth - element.clientWidth)).toBe(0);
});

test.describe("targets at the smallest window", () => {
  test.use({ viewport: SIZES[0] });

  test("controls in Matches are at least 24px or well spaced", async ({ page }) => {
    await page.goto("/matches");
    await expect.poll(() => smallestSide(page.getByRole("button", { name: "Save match" }).first())).toBeGreaterThanOrEqual(24);
    await expect.poll(() => smallestSide(page.getByRole("button", { name: "Add tags" }).first())).toBeGreaterThanOrEqual(24);
    // The larger targets must not make rows taller.
    const row = page.getByRole("table").getByRole("link", { name: /Larkspur/ });
    await expect.poll(async () => (await row.boundingBox())?.height).toBeLessThan(47);
    await expect.poll(() => unreachableTargets(page)).toEqual([]);
  });

  test("controls in Drafts are at least 24px or well spaced", async ({ page }) => {
    await page.goto("/drafts");
    await expect(page.getByText("2 sessions")).toBeVisible();
    await expect.poll(() => unreachableTargets(page)).toEqual([]);
    for (const tab of ["Card Performance", "Analytics", "Matchups"]) {
      await openTab(page, tab);
      await expect(page.locator(".loading-page")).toHaveCount(0);
      await expect.poll(() => unreachableTargets(page), tab).toEqual([]);
    }
  });

  test("controls in a replay are at least 24px or well spaced", async ({ page }) => {
    await page.goto("/matches/12");
    const pin = page.getByRole("button", { name: "Jump to Opponent hit 0 life" });
    await expect.poll(() => smallestSide(pin)).toBeGreaterThanOrEqual(24);
    await expect.poll(() => unreachableTargets(page)).toEqual([]);
  });

  test("crowded scrubber pins each stay clickable on their diamond", async ({ page }) => {
    await page.goto("/matches/12");
    const pin = page.locator(".match-replay-scrubber-pin");
    await expect(pin).toHaveCount(1);
    // The seeded game is too short to bring two key moments this close.
    const hits = await pin.evaluate((original) => {
      const pins = [0, 10, 20].map((offset) => {
        const copy = original.cloneNode() as HTMLElement;
        copy.style.left = `calc(50% + ${offset}px)`;
        original.parentElement!.append(copy);
        return copy;
      });
      const top = original.parentElement!.getBoundingClientRect().top;
      return pins.map((copy) => {
        const box = copy.getBoundingClientRect();
        return document.elementFromPoint(box.left + box.width / 2, top + 1) === copy;
      });
    });
    expect(hits).toEqual([true, true, true]);
  });
});
