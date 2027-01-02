import type { Locator } from "@playwright/test";

import { COLOR_SCHEMES } from "../src/lib/theme";
import { textContrast } from "./support/contrast";
import { expect, test, type Page } from "./support/test";

const ART = "https://cards.scryfall.io/";

// Browsers word a failed image differently, but all log its address.
test.use({ allowedErrors: /\(https:\/\/cards\.scryfall\.io\/[^)]*\)$/ });

/** Fails card art requests while `down`, and lists the ones made. */
async function artServer(page: Page, down: boolean) {
  const server = { down, requests: [] as string[] };
  await page.route(`${ART}**`, (route) => {
    server.requests.push(route.request().url());
    return server.down ? route.abort("internetdisconnected") : route.fallback();
  });
  return server;
}

const art = (page: Page) => page.getByRole("complementary", { name: "Card image" });
const tooltip = (page: Page) => page.getByRole("tooltip");
const fire = (page: Page, event: "online" | "focus") => page.evaluate((name) => void window.dispatchEvent(new Event(name)), event);

/** Images on screen that never loaded, which WebKit draws as broken. */
const brokenImages = (page: Page) =>
  page.locator("img").evaluateAll((images) =>
    images.filter((image) => image instanceof HTMLImageElement && image.checkVisibility() && image.complete && image.naturalWidth === 0)
      .map((image) => (image as HTMLImageElement).src),
  );

/**
 * Where an element is laid out on the page, in whole pixels. Unlike its
 * bounding box, this leaves out transforms, so a panel's entrance animation
 * doesn't count as movement.
 */
const layoutBox = (locator: Locator) =>
  locator.evaluate((element: HTMLElement) => {
    const box = { x: 0, y: 0, width: element.offsetWidth, height: element.offsetHeight };
    for (let at: Element | null = element; at instanceof HTMLElement; at = at.offsetParent) {
      box.x += at.offsetLeft;
      box.y += at.offsetTop;
    }
    return box;
  });

async function stubPrintings(page: Page) {
  const printing = (id: string, setName: string, arenaId?: number) => ({
    scryfallId: id, name: "Cinder Hound", setCode: id, setName, collectorNumber: "7", releasedAt: "2025-01-01",
    rarity: "common", lang: "en", games: ["paper"], finishes: ["nonfoil"], promo: false, fullArt: false,
    borderColor: "black", frameEffects: [], arenaId, imageUrl: `${ART}printings/${id}.jpg`,
    scryfallUrl: `https://scryfall.com/card/${id}/7`, prices: { usd: "1.25" },
  });
  await page.route("**/api/cards/990011/printings", (route) =>
    route.fulfill({ json: { cardName: "Cinder Hound", totalPrintings: 2, truncated: false, printings: [printing("one", "First Set", 990011), printing("two", "Second Set")] } }));
}

test("the card page names artwork that can't load, and shows it once back online", async ({ page }) => {
  const server = await artServer(page, true);
  await page.goto("/cards/990011");

  const image = art(page).getByRole("img", { name: "Cinder Hound", exact: true });
  await expect(image).toHaveText("Cinder HoundImage unavailable");
  await expect(image).toHaveCount(1);
  expect(await brokenImages(page)).toEqual([]);
  const missing = await image.boundingBox();
  await expect(page.getByRole("link", { name: "Cinder Aggro", exact: true })).toBeVisible();
  await expect(art(page)).toContainText("Creature — Dog");

  // Still offline: one more request, and the name stays up.
  expect(server.requests).toHaveLength(1);
  await Promise.all([page.waitForEvent("requestfailed"), fire(page, "focus")]);
  await expect(image).toHaveText("Cinder HoundImage unavailable");
  expect(server.requests).toHaveLength(2);

  server.down = false;
  await fire(page, "online");
  await expect(art(page).locator("img")).toBeVisible();
  await expect(art(page)).not.toContainText("Image unavailable");
  expect(server.requests).toHaveLength(3);
  expect(await image.boundingBox()).toEqual(missing);

  // Loaded art isn't requested again.
  await fire(page, "focus");
  await expect(image).toHaveCount(1);
  expect(server.requests).toHaveLength(3);
});

test("artwork that is still loading isn't called unavailable", async ({ page }) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(`${ART}**`, async (route) => {
    await held;
    await route.fallback();
  });
  await Promise.all([page.waitForRequest(`${ART}**`), page.goto("/cards/990011", { waitUntil: "commit" })]);
  await expect(art(page).locator("img")).toBeVisible();
  await expect(art(page)).not.toContainText("unavailable");
  answer();
  await expect.poll(() => art(page).locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(art(page)).not.toContainText("unavailable");
});

test("printings keep their links, prices and size without images", async ({ page }) => {
  const server = await artServer(page, true);
  await stubPrintings(page);
  await page.goto("/cards/990011?tab=printings");

  const link = page.getByRole("link", { name: "Cinder Hound (First Set)", exact: true });
  await expect(link).toHaveText("Cinder HoundImage unavailable");
  await expect(page.getByRole("link", { name: "Cinder Hound (Second Set)", exact: true })).toHaveText("Cinder HoundImage unavailable");
  await expect(link).toHaveAttribute("href", "https://scryfall.com/card/one/7");
  await expect(page.getByRole("listitem").filter({ has: link })).toContainText("$1.25");
  expect(await brokenImages(page)).toEqual([]);
  const missing = await layoutBox(link.getByRole("img"));

  server.down = false;
  await fire(page, "focus");
  await expect(link.locator("img")).toBeVisible();
  await expect(page.getByText("Image unavailable")).toHaveCount(0);
  expect(await layoutBox(link.getByRole("img"))).toEqual(missing);
});

test("a hover preview names a card whose image can't load, and tries again on the next hover", async ({ page }) => {
  const server = await artServer(page, true);
  await page.goto("/decks/1");
  const name = page.getByRole("link", { name: "Cinder Hound: decks that run it" });
  await name.hover();
  const image = tooltip(page).getByRole("img", { name: "Cinder Hound", exact: true });
  await expect(image).toHaveText("Cinder HoundImage unavailable");
  expect(await brokenImages(page)).toEqual([]);
  // offset sizes leave out the popover's entrance animation.
  const size = () => image.evaluate((element: HTMLElement) => [element.offsetWidth, element.offsetHeight]);
  const missing = await size();

  await page.mouse.move(0, 0);
  await expect(tooltip(page)).toHaveCount(0);
  server.down = false;
  await name.hover();
  await expect(tooltip(page).locator("img")).toBeVisible();
  await expect(tooltip(page)).not.toContainText("Image unavailable");
  expect(await size()).toEqual(missing);
});

test("deck, replay and opponent card previews name artwork that can't load too", async ({ page }) => {
  await artServer(page, true);
  await page.goto("/decks/1");
  await page.getByRole("group", { name: "Deck display mode" }).getByRole("button", { name: "Curve" }).click();
  await page.getByRole("link", { name: /Skyfire Dragon/ }).last().hover();
  await expect(tooltip(page)).toHaveText("Skyfire DragonImage unavailable");

  await page.goto("/matches/12");
  await page.locator(".match-replay-card-shell").getByRole("link", { name: "Open Cinder Hound on Scryfall" }).first().hover();
  await expect(tooltip(page)).toHaveText("Cinder HoundImage unavailable");

  await page.getByRole("tab", { name: "Opponent cards" }).click();
  await page.getByRole("tabpanel").getByRole("link", { name: "Open Night Courier on Scryfall" }).first().hover();
  await expect(tooltip(page)).toHaveText("Night CourierImage unavailable");
});

test("the name in place of missing artwork is readable in every palette", async ({ page }) => {
  await artServer(page, true);
  await page.goto("/cards/990011");
  await expect(art(page)).toContainText("Image unavailable");
  await page.addStyleTag({ content: "*, ::before, ::after { transition: none !important; animation: none !important; }" });

  const failures: string[] = [];
  for (const mode of ["light", "dark"]) {
    for (const scheme of COLOR_SCHEMES) {
      await page.evaluate(([mode, scheme]) => Object.assign(document.documentElement.dataset, { theme: mode, scheme }), [mode, scheme]);
      const texts = await textContrast(page, ".card-image-fallback *");
      expect(texts).toHaveLength(2);
      for (const { text, ratio } of texts) if (ratio < 4.5) failures.push(`${mode} ${scheme}: "${text}" ${ratio}:1`);
    }
  }
  expect(failures).toEqual([]);
});
