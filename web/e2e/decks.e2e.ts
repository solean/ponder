import { expect, test, type Page } from "./support/test";
import { choose, columnTexts, openTab, tile } from "./support/ui";

const names = async (page: Page) => (await columnTexts(page.getByRole("table"), 0)).map((text) => text.replace(/ v\d+$/, ""));

test.describe("deck list", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/decks");
    await expect(page.getByText("4 decks", { exact: true })).toBeVisible();
  });

  test("shows constructed decks only, last played first", async ({ page }) => {
    expect(await names(page)).toEqual(["Cinder Aggro", "Alt Account Deck", "Tidal Control", "Unplayed Brew"]);
    await expect(tile(page, "Record")).toContainText("6W – 3L");
    await expect(tile(page, "Win Rate")).toContainText("66.7%");
    await expect(tile(page, "Most Played")).toContainText("Cinder Aggro");
  });

  test("columns sort both ways, and the order survives a reload", async ({ page }) => {
    const header = page.getByRole("columnheader", { name: /^Win Rate/ }).getByRole("button");
    await header.click();
    await expect.poll(() => names(page)).toEqual(["Alt Account Deck", "Cinder Aggro", "Tidal Control", "Unplayed Brew"]);
    await page.reload();
    await expect.poll(() => names(page)).toEqual(["Alt Account Deck", "Cinder Aggro", "Tidal Control", "Unplayed Brew"]);
    await header.click();
    await expect.poll(async () => (await names(page)).slice(0, 3)).toEqual(["Tidal Control", "Cinder Aggro", "Alt Account Deck"]);
  });

  test("search, colour and unplayed filters narrow the list and the totals", async ({ page }) => {
    await page.getByRole("button", { name: "Hide Unplayed" }).click();
    await expect.poll(() => names(page)).toEqual(["Cinder Aggro", "Alt Account Deck", "Tidal Control"]);
    await page.getByRole("group", { name: "Filter by deck colors" }).getByRole("button", { name: "{U}" }).click();
    await expect.poll(() => names(page)).toEqual(["Alt Account Deck", "Tidal Control"]);
    await page.getByRole("searchbox", { name: "Deck" }).fill("tidal");
    await expect.poll(() => names(page)).toEqual(["Tidal Control"]);
    await expect(tile(page, "Record")).toContainText("1W – 1L");
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await expect.poll(() => names(page)).toHaveLength(4);
  });

  test("filters by event and by when a deck was played", async ({ page }) => {
    await choose(page, "Event", "Traditional Ladder");
    await expect.poll(() => names(page)).toEqual(["Cinder Aggro"]);
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await choose(page, "Played", /7 days/);
    await expect.poll(() => names(page)).toEqual(["Cinder Aggro"]);
  });

  test("a row opens the deck", async ({ page }) => {
    await page.getByRole("row", { name: /Tidal Control/ }).or(page.getByRole("link", { name: /^Tidal Control Blue Black/ })).click();
    await expect(page).toHaveURL("/decks/2");
  });
});

test.describe("deck detail", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/decks/1");
    await expect(page.getByRole("heading", { name: "Cinder Aggro" })).toBeVisible();
  });

  test("shows the record and the current list", async ({ page }) => {
    await expect(page.getByText("4–2", { exact: true })).toBeVisible();
    await expect(page.getByText("66.7%", { exact: true })).toBeVisible();
    for (const group of ["Creatures (28)", "Spells (8)", "Lands (24)", "Sideboard (3)"]) {
      await expect(page.getByRole("heading", { name: group })).toBeVisible();
    }
  });

  test("the curve and visual views show the same cards", async ({ page }) => {
    const views = page.getByRole("group", { name: "Deck display mode" });
    for (const [view, name] of [
      ["Curve", "Mainboard arranged by mana value"],
      ["Visual", "Mainboard card gallery"],
    ]) {
      await views.getByRole("button", { name: view }).click();
      await expect(views.getByRole("button", { name: view })).toHaveAttribute("aria-pressed", "true");
      const main = page.getByRole("article", { name });
      await expect(main.getByText("60 cards")).toBeVisible();
      await expect(main.getByRole("link", { name: /Skyfire Dragon/ }).first()).toBeVisible();
    }
  });

  test("the curve view's card size slider resizes the cards and survives a reload", async ({ page }) => {
    const slider = page.getByRole("slider", { name: "Card size" });
    await expect(slider).toHaveCount(0);
    await page.getByRole("group", { name: "Deck display mode" }).getByRole("button", { name: "Curve" }).click();
    await expect(slider).toHaveValue("100");

    const card = page
      .getByRole("article", { name: "Mainboard arranged by mana value" })
      .getByRole("link", { name: /Skyfire Dragon/ })
      .first();
    const width = async () => (await card.boundingBox())?.width ?? 0;
    const initial = await width();
    await slider.fill("150");
    await expect.poll(width).toBeCloseTo(initial * 1.5, 0);

    await page.reload();
    await expect(slider).toHaveValue("150");
    await expect.poll(width).toBeCloseTo(initial * 1.5, 0);
  });

  test("an older version shows its own cards", async ({ page }) => {
    const panel = page.getByRole("tabpanel", { name: "Decklist" });
    await expect(panel.getByRole("link", { name: /Rubble Golem/ })).toHaveCount(0);
    const changes = page.getByRole("group", { name: "Changes in version 2" });
    await changes.getByRole("heading").click();
    await expect(changes.getByRole("listitem").filter({ hasText: "Flame Scholar" })).toContainText("+4x");
    await expect(changes.getByRole("listitem").filter({ hasText: "Rubble Golem" })).toContainText("−4x");

    await page.getByText("Current: v2").click();
    await page.getByRole("list", { name: "Deck version history" }).getByRole("button", { name: /Version 1/ }).click();
    await expect(page.getByText("Viewing: v1")).toBeVisible();
    await expect(panel.getByRole("link", { name: /Rubble Golem/ })).toBeVisible();
    await expect(panel.getByRole("link", { name: /Flame Scholar/ })).toHaveCount(0);
  });

  test("copies the list in Arena's import format", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByRole("button", { name: "Copy to Arena" }).click();
    await expect(page.getByRole("button", { name: "Copied for Arena" })).toBeVisible();
    const text = await page.evaluate(() => navigator.clipboard.readText());
    expect(text).toMatch(/^Deck$/m);
    expect(text).toMatch(/^4 Cinder Hound/m);
    expect(text).toMatch(/^24 Mountain/m);
    expect(text).toMatch(/^Sideboard$[\s\S]*^3 Smash to Rubble/m);
  });

  test("a card links to every deck that runs it", async ({ page }) => {
    await page.getByRole("link", { name: "Cinder Hound: decks that run it" }).click();
    await expect(page).toHaveURL("/cards/990011");
  });

  test("performance counts games, and can be limited to a version", async ({ page }) => {
    const panel = await openTab(page, "Performance");
    await expect(panel.getByText("8 games · 6 matches")).toBeVisible();
    await expect(panel.getByRole("button", { name: /^On the play 5–2/ })).toBeVisible();
    await expect(panel.getByRole("button", { name: /^On the draw 0–1/ })).toBeVisible();
    await choose(panel, "Version", /1/);
    await expect(panel.getByText("2 games · 2 matches")).toBeVisible();
    await expect(panel.getByRole("button", { name: /^Games 1–1/ })).toBeVisible();
  });

  test("card performance can be searched", async ({ page }) => {
    const panel = await openTab(page, "Performance");
    await panel.getByRole("searchbox", { name: "Card" }).fill("duelist");
    await expect(panel.getByRole("link", { name: /^Ember Duelist/ })).toBeVisible();
    await expect(panel.getByRole("link", { name: /^Cinder Hound/ })).toHaveCount(0);
  });

  test("the Matches tab lists this deck's matches and opens them", async ({ page }) => {
    const panel = await openTab(page, "Matches");
    await expect(panel.getByText("6 matches")).toBeVisible();
    expect(await columnTexts(panel.getByRole("table"), 2)).toEqual([
      "Larkspur", "Moonbright", "Copperfield", "Bramblewick", "Quillfeather", "Riverstone",
    ]);
    await panel.getByRole("row", { name: /Copperfield/ }).getByRole("link", { name: "View" }).click();
    await expect(page).toHaveURL("/matches/11");
  });

  test("generates a guide and keeps it", async ({ page }) => {
    let panel = await openTab(page, "Guide");
    await panel.getByRole("button", { name: "Generate primer" }).click();
    await expect(panel.getByRole("heading", { name: "Game plan" })).toBeVisible();
    await expect(panel).toContainText("Lead with Cinder Hound");
    await page.reload();
    panel = await openTab(page, "Guide");
    await expect(panel.getByRole("heading", { name: "Game plan" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Regenerate" })).toBeEnabled();
  });
});

test.describe("deck notes", () => {
  test("write, reload, retype and delete a note", async ({ page }) => {
    await page.goto("/decks/1");
    let panel = await openTab(page, "Notes");
    await panel.getByRole("button", { name: /^New note/ }).click();
    await expect(panel.getByRole("textbox", { name: "Note title" })).toBeFocused();
    await panel.getByRole("textbox", { name: "Note title" }).fill("Mirror plan");
    await panel.getByRole("textbox", { name: "Note text" }).fill("Keep **Spark Volley** for their two-drop.");
    await expect(panel.getByRole("status")).toHaveText("Saved");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("heading", { name: "Mirror plan" })).toBeVisible();

    await page.reload();
    panel = await openTab(page, "Notes");
    const note = panel.getByRole("article", { name: "Mirror plan" });
    await expect(note).toContainText("Keep Spark Volley for their two-drop.");
    await expect(note).toContainText("written for deck v2");

    await note.getByRole("button", { name: "Edit" }).click();
    await panel.getByRole("group", { name: "Note type" }).getByRole("button", { name: "Primer" }).click();
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("navigation", { name: "Notes for this deck" })).toContainText(/Primer/);

    await panel.getByRole("button", { name: "Delete" }).click();
    await panel.getByRole("button", { name: "Keep" }).click();
    await expect(panel.getByRole("heading", { name: "Mirror plan" })).toBeVisible();
    await panel.getByRole("button", { name: "Delete" }).click();
    await expect(panel.getByText("Delete this note?")).toBeVisible();
    await panel.getByRole("button", { name: "Delete" }).click();
    await expect(panel.getByRole("button", { name: /^New primer/ })).toBeVisible();
  });

  test("leaving straight after typing still saves", async ({ page }) => {
    await page.goto("/decks/2");
    const panel = await openTab(page, "Notes");
    await panel.getByRole("button", { name: /^New sideboard guide/ }).click();
    await panel.getByRole("textbox", { name: "Note text" }).fill("Against red: more removal.");
    await page.getByRole("tab", { name: "Decklist" }).click();
    await openTab(page, "Notes");
    await expect(page.getByRole("tabpanel", { name: "Notes" })).toContainText("Against red: more removal.");
  });
});

test.describe("unknown deck", () => {
  test.use({ allowedErrors: /status of 404 .*\/api\/decks\/9999/ });

  test("says so and links back", async ({ page }) => {
    await page.goto("/decks/9999");
    await expect(page.getByRole("alert")).toContainText("This deck doesn't exist.");
    await page.getByRole("link", { name: "Back to decks" }).click();
    await expect(page).toHaveURL("/decks");
  });
});

test.describe("card page", () => {
  test("shows the decks and drafts that ran a card, with the record", async ({ page }) => {
    await page.goto("/cards/990011");
    await expect(page.getByRole("heading", { name: "Cinder Hound", level: 2 })).toBeVisible();
    await expect(tile(page, "Constructed with it")).toContainText("4W – 2L");
    await expect(tile(page, "Drafts with it")).toContainText("3W – 1L");
    await page.getByRole("link", { name: "Cinder Aggro", exact: true }).click();
    await expect(page).toHaveURL("/decks/1");
  });

  test("a card cut from the deck counts only the matches it was in", async ({ page }) => {
    await page.goto("/cards/990019");
    await expect(page.getByRole("heading", { level: 2 })).toHaveText("Rubble Golem");
    await expect(tile(page, "Constructed with it")).toContainText("1W – 1L");
    await expect(page.getByRole("main")).toContainText("2 of 6 matches");
  });
});
