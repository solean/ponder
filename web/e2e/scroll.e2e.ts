import { expect, test, type Page } from "./support/test";
import { expectFullyVisible } from "./support/ui";

// Short enough that every page here scrolls.
test.use({ viewport: { width: 1280, height: 500 } });

const PANE = ".app-scroll";
const MATCH_TABLE = ".match-table-scroll";

const scrollTop = (page: Page, selector: string) =>
  page.locator(selector).evaluate((element) => Math.round(element.scrollTop));

async function wheelTo(page: Page, selector: string, distance: number): Promise<number> {
  await page.locator(selector).hover();
  await page.mouse.wheel(0, distance);
  // Some browsers animate the wheel, so wait for where it ends up.
  const stopped = () =>
    page.locator(selector).evaluate((element, distance) => {
      const end = Math.min(distance, element.scrollHeight - element.clientHeight);
      return Math.abs(end - element.scrollTop) < 1;
    }, distance);
  await expect.poll(stopped).toBe(true);
  return scrollTop(page, selector);
}

const openSection = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name, exact: true }).click();

test("Back and Forward return to where Overview and Decks were left", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Testmage#12345" })).toBeVisible();
  const overview = await wheelTo(page, PANE, 400);

  await openSection(page, "Decks");
  await expect(page.getByRole("heading", { name: "Decks", level: 2 })).toBeVisible();
  expect(await scrollTop(page, PANE)).toBe(0);
  const decks = await wheelTo(page, PANE, 100);

  await page.goBack();
  await expect.poll(() => scrollTop(page, PANE)).toBe(overview);
  await page.goForward();
  await expect.poll(() => scrollTop(page, PANE)).toBe(decks);
});

// WebKit can leave a page before it sends the scroll event for the last
// movement. Scrolling and leaving in one task always does.
for (const { section, selector, ready } of [
  { section: "Decks", selector: PANE, ready: (page: Page) => page.getByRole("table") },
  { section: "Matches", selector: MATCH_TABLE, ready: (page: Page) => page.getByText("14 matches • 9-5 (64%)") },
]) {
  test(`Forward returns to where ${section} was left right after scrolling`, async ({ page }) => {
    const overview = page.getByRole("heading", { name: "Testmage#12345" });
    await page.goto("/");
    await expect(overview).toBeVisible();
    await openSection(page, section);
    await expect(ready(page)).toBeVisible();
    await page.locator(selector).evaluate((element) => {
      element.scrollTop = 100;
      history.back();
    });
    await expect(overview).toBeVisible();
    await page.goForward();
    await expect(ready(page)).toBeVisible();
    await expect.poll(() => scrollTop(page, selector)).toBe(100);
  });
}

test("Back waits for a page that has to load again", async ({ page }) => {
  await page.clock.install();
  await page.goto("/decks");
  await expect(page.getByRole("table")).toBeVisible();
  const decks = await wheelTo(page, PANE, 100);
  await openSection(page, "Economy");
  await expect(page.getByRole("heading", { name: "Economy", level: 2 })).toBeVisible();

  // Unused query results are dropped after five minutes.
  await page.clock.fastForward("06:00");
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/decks*", async (route) => {
    await held;
    await route.fallback();
  });
  await page.goBack();
  await expect(page.getByText("Loading decks…")).toBeVisible();
  expect(await scrollTop(page, PANE)).toBeLessThan(decks);
  release();
  await expect.poll(() => scrollTop(page, PANE)).toBe(decks);
});

test("scrolling after Back is not undone", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Testmage#12345" })).toBeVisible();
  const overview = await wheelTo(page, PANE, 400);
  await openSection(page, "Decks");
  await page.goBack();
  await expect.poll(() => scrollTop(page, PANE)).toBe(overview);
  await page.locator(PANE).hover();
  await page.mouse.wheel(0, -200);
  await expect.poll(() => scrollTop(page, PANE)).toBe(overview - 200);
  // A change in height is what would reapply the old position.
  await page.setViewportSize({ width: 1100, height: 500 });
  await page.waitForTimeout(300);
  expect(await scrollTop(page, PANE)).toBeLessThan(overview - 100);
});

test("Back returns to the same rows of the match table", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/matches");
  await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
  // Far enough to show the row clicked below. Playwright would otherwise scroll
  // to it, and change the position to return to.
  const table = await wheelTo(page, MATCH_TABLE, 450);
  const row = page.getByRole("table").getByRole("link", { name: /^(Save|Unsave) match.*Foxglove/ });
  // Relative to the table, which slides in when the app first loads.
  const rowTop = () =>
    row.evaluate((element, selector) => {
      const top = element.closest(selector)!.getBoundingClientRect().top;
      return Math.round(element.getBoundingClientRect().top - top);
    }, MATCH_TABLE);
  await expectFullyVisible(row);
  const before = await rowTop();

  await row.getByText("Foxglove").click();
  await expect(page.getByRole("heading", { name: "vs Foxglove" })).toBeVisible();
  await page.goBack();
  await expect.poll(() => scrollTop(page, MATCH_TABLE)).toBe(table);
  expect(await rowTop()).toBe(before);

  // A fresh visit starts at the top.
  await openSection(page, "Decks");
  await openSection(page, "Matches");
  await expect.poll(() => scrollTop(page, MATCH_TABLE)).toBe(0);
});
