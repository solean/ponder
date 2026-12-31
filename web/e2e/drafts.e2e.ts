import { expect, test } from "./support/test";
import { choose, columnTexts, openTab } from "./support/ui";

test.describe("draft list", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/drafts");
    await expect(page.getByText("2 sessions")).toBeVisible();
  });

  test("lists drafts with record and prize balance", async ({ page }) => {
    const table = page.getByRole("table");
    expect(await columnTexts(table, 2)).toEqual(["Quick Draft", "Premier Draft"]);
    expect(await columnTexts(table, 5)).toEqual(["0–1", "3–1"]);
    expect(await columnTexts(table, 7)).toEqual(["+50 gems · −5,000 gold", "−500 gems"]);
  });

  test("opens the draft or its deck", async ({ page }) => {
    await page.getByRole("table").getByRole("link", { name: "Deck", exact: true }).nth(1).click();
    await expect(page).toHaveURL("/decks/5");
    await page.goBack();
    await page.getByRole("cell", { name: "Premier Draft", exact: true }).click();
    await expect(page).toHaveURL("/drafts/1");
  });

  test("the format filter applies to every tab", async ({ page }) => {
    await choose(page, "Format", /Premier/);
    await expect(page.getByText("1 of 2 sessions")).toBeVisible();
    const cards = await openTab(page, "Card Performance");
    await expect(cards.getByText("4 games · 4 matches")).toBeVisible();
    const analytics = await openTab(page, "Analytics");
    await expect(analytics.getByText("4 games · 4 matches")).toBeVisible();
    await expect(analytics.getByRole("button", { name: /^Games 3–1/ })).toBeVisible();
  });

  test("card performance has its own tab, apart from analytics", async ({ page }) => {
    await expect(page.getByRole("tab")).toHaveText(["Overview", "Card Performance", "Analytics", "Matchups"]);
    const cards = await openTab(page, "Card Performance");
    await expect(cards.getByRole("heading", { name: "Card Performance" })).toHaveCount(1);
    await expect(cards.getByRole("searchbox", { name: "Card" })).toBeVisible();
    await expect(cards.getByRole("heading", { name: "Mulligans" })).toHaveCount(0);

    const help = cards.getByText(/^Win rates are game-scoped/);
    await expect(help).toBeHidden();
    await cards.getByRole("button", { name: /games analyzed|Some metrics use fewer games/ }).hover();
    await expect(help).toBeVisible();

    const analytics = await openTab(page, "Analytics");
    await expect(analytics.getByRole("heading", { name: "Mulligans" })).toBeVisible();
    await expect(analytics.getByRole("searchbox", { name: "Card" })).toHaveCount(0);
  });

  test("the card table fills the window, and makes room for a card's games", async ({ page }) => {
    // Enough cards to scroll, with a real one (whose games can load) sixth.
    await page.route(/\/api\/drafts\/analytics(\?|$)/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const [real] = body.analytics.cards;
      body.analytics.cards = Array.from({ length: 40 }, (_, index) => ({
        ...real,
        cardId: index === 5 ? real.cardId : 900000 + index,
        gamesSeen: 100 - index,
      }));
      await route.fulfill({ response, json: body });
    });
    const cards = await openTab(page, "Card Performance");
    const table = page.locator(".deck-analytics-card-scroll");
    const games = page.locator(".deck-analytics-drilldown");
    const height = () => table.evaluate((element) => element.clientHeight);
    const pageOverflow = () =>
      page.locator(".app-scroll").evaluate((element) => element.scrollHeight - element.clientHeight);
    const gapBelow = () =>
      page.locator(".deck-analytics-panel").evaluate((panel) => {
        const last = panel.querySelector(".deck-analytics-card-scroll")!;
        return panel.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom;
      });
    await expect(table).toBeVisible();
    expect(await gapBelow()).toBeLessThan(30);
    expect(await pageOverflow()).toBeLessThanOrEqual(0);
    const full = await height();

    // The lowest row in view would end up behind the drawer without help.
    const row = table.getByRole("row").nth(6);
    await row.getByRole("button").first().click();
    await expect(games.getByRole("table")).toBeVisible();
    await expect.poll(height).toBeLessThan(full * 0.65);
    await expect(games.getByRole("button", { name: "Close" })).toBeInViewport({ ratio: 1 });
    await expect(row).toBeInViewport({ ratio: 1 });
    expect(await pageOverflow()).toBeLessThanOrEqual(0);

    await games.getByRole("button", { name: "Close" }).click();
    await expect(games).toHaveCount(0);
    await expect.poll(height).toBe(full);
    await expect(cards).toBeVisible();
  });

  test("matchups split the record by your colours and theirs", async ({ page }) => {
    const panel = await openTab(page, "Matchups");
    const yours = panel.getByRole("group", { name: /^Record by your deck colors/ });
    const theirs = panel.getByRole("group", { name: /^Record by opponent colors/ });
    await expect(theirs.getByRole("button")).toHaveCount(3);
    await yours.getByRole("button", { name: /^Blue Black 0–1/ }).click();
    await expect(theirs.getByRole("button")).toHaveCount(1);
    await expect(theirs.getByRole("button", { name: /^Green 0–1/ })).toBeVisible();
  });
});

test.describe("draft detail", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/drafts/1");
    await expect(page.getByRole("heading", { name: "Premier Draft · Testlands Reborn" })).toBeVisible();
  });

  test("sums up the run", async ({ page }) => {
    const summary = page.getByRole("region", { name: "Premier Draft · Testlands Reborn" });
    await expect(summary).toContainText("Human pod");
    await expect(summary).toContainText("3–1");
    await expect(summary).toContainText("−500");
    await expect(summary).toContainText("1,500 gems entry · 1,000 gems won");
    await page.getByRole("link", { name: "View deck" }).click();
    await expect(page).toHaveURL("/decks/5");
  });

  test("opens the same deck as the list when a later run submits an identical one", async ({ page }) => {
    await page.route("**/api/decks?scope=draft", async (route) => {
      const response = await route.fetch();
      const decks = await response.json();
      const linked = decks.find((deck: { deckId: number }) => deck.deckId === 5);
      await route.fulfill({ response, json: [{ ...linked, deckId: 777, lastUpdatedAt: "2099-01-01T00:00:00Z" }, ...decks] });
    });
    await page.route("**/api/decks/777", async (route) => {
      const response = await route.fetch({ url: route.request().url().replace("777", "5") });
      await route.fulfill({ response, json: { ...(await response.json()), deckId: 777 } });
    });
    await page.reload();
    await expect(page.getByRole("region", { name: "Draft deck" }).getByRole("list", { name: "1 mana", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "View deck" })).toHaveAttribute("href", "/decks/5");
  });

  test("the draft deck shows every card by cost, as a curve or by type", async ({ page }) => {
    const deck = page.getByRole("region", { name: "Draft deck" });
    const oneDrops = deck.getByRole("list", { name: "1 mana", exact: true });
    await expect(oneDrops.getByRole("listitem")).toHaveCount(5);
    await expect(oneDrops.getByRole("link", { name: /^Cinder Hound/ }).first()).toBeVisible();
    await expect(oneDrops.getByRole("link", { name: /^Thornback Bear/ })).toHaveCount(0);

    await deck.getByRole("button", { name: "By type" }).click();
    const creatures = deck.getByRole("list", { name: "Creatures, 1 mana" });
    await expect(creatures.getByRole("link", { name: /^Cinder Hound/ })).toBeVisible();
    await expect(oneDrops).toHaveCount(0);

    await page.reload();
    await expect(deck.getByRole("button", { name: "By type" })).toHaveAttribute("aria-pressed", "true");
    await expect(creatures).toBeVisible();
  });

  test("the pick log has every pick, as rows or tiles", async ({ page }) => {
    const log = page.getByRole("region", { name: "Pick Log" });
    for (const pack of ["Pack 1", "Pack 2", "Pack 3"]) {
      await expect(log.getByRole("article", { name: pack })).toBeVisible();
    }
    await expect(log.getByRole("article", { name: "Pack 1" }).getByRole("listitem")).toHaveCount(14);
    await expect(log.getByRole("button", { name: /^View pack 1, pick 1: 14 cards/ })).toBeVisible();
    await log.getByRole("button", { name: "Tiles" }).click();
    await expect(log.getByRole("region", { name: "Pack 3" })).toBeVisible();
    await expect(log.getByRole("article", { name: "Pack 1" })).toHaveCount(0);
  });

  test("a pick opens the pack it came from, and arrows walk the draft", async ({ page }) => {
    await page.getByRole("button", { name: /^View pack 1, pick 3/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading")).toHaveText(/Pack 1 . Pick 3/);
    await expect(dialog.getByRole("list", { name: "Cards in this pack" }).getByRole("listitem")).toHaveCount(12);
    await expect(dialog.getByRole("link", { name: "Thornback Bear, your pick. Open on Scryfall" })).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByRole("heading")).toHaveText(/Pack 1 . Pick 4/);
    await dialog.getByRole("button", { name: /Prev/ }).click();
    await dialog.getByRole("button", { name: /Prev/ }).click();
    await expect(dialog.getByRole("heading")).toHaveText(/Pack 1 . Pick 2/);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});

test("Quick Draft packs are numbered from one too", async ({ page }) => {
  await page.goto("/drafts/2");
  await expect(page.getByRole("button", { name: /^View pack 1, pick 1: 13 cards/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^View pack 3, pick 13: 1 card/ })).toBeVisible();
});

test.describe("unknown draft", () => {
  test.use({ allowedErrors: /status of 404 .*\/api\/drafts\/9999/ });

  test("says so", async ({ page }) => {
    await page.goto("/drafts/9999");
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("link", { name: "Back to drafts" }).click();
    await expect(page).toHaveURL("/drafts");
  });
});
