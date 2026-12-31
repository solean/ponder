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

  test("copies the list in Arena's import format", async ({ page, context, browserName }) => {
    test.fixme(browserName === "webkit", "IXN-239: WebKit has no clipboard permission to grant");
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

  test("the Matches tab lists this deck's matches, and a row opens its match", async ({ page }) => {
    const panel = await openTab(page, "Matches");
    await expect(panel.getByText("6 matches")).toBeVisible();
    const opponent = (await panel.getByRole("columnheader").allInnerTexts()).findIndex((text) => /^opponent$/i.test(text));
    expect(await columnTexts(panel.getByRole("table"), opponent)).toEqual([
      "Larkspur", "Moonbright", "Copperfield", "Bramblewick", "Quillfeather", "Riverstone",
    ]);
    await expect(panel.getByRole("columnheader", { name: "Deck" })).toHaveCount(0);

    await panel.getByText("Copperfield").click();
    await expect(page).toHaveURL("/matches/11");
    await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Cinder Aggro" })).toBeVisible();
    await page.goBack();
    await panel.getByRole("link", { name: /Moonbright/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "vs Moonbright" })).toBeVisible();
  });

  test("matches can be saved and tagged from the Matches tab", async ({ page }) => {
    const panel = await openTab(page, "Matches");
    const row = panel.getByRole("link", { name: /Copperfield/ });
    await row.getByRole("button", { name: "Save match" }).click();
    await expect(row.getByRole("button", { name: "Unsave match" })).toBeVisible();
    await row.getByRole("button", { name: "Add tags" }).click();
    const editor = page.getByRole("dialog", { name: "Match tags" });
    await editor.getByRole("combobox").fill("misplay");
    await editor.getByRole("combobox").press("Enter");
    await expect(row.getByRole("button", { name: "Edit tags: misplay" })).toBeVisible();
    await editor.getByRole("combobox").press("Escape");
    await expect(page).toHaveURL("/decks/1?tab=matches"); // The row itself wasn't opened.

    await page.reload();
    await expect(row.getByRole("button", { name: "Unsave match" })).toBeVisible();
    await expect(row.getByRole("button", { name: "Edit tags: misplay" })).toBeVisible();
  });

  test("a long match list scrolls inside the window, and Back returns to the same place", async ({ page }) => {
    await page.route("**/api/decks/1", async (route) => {
      const response = await route.fetch();
      const deck = await response.json();
      const matches = Array.from({ length: 80 }, (_, index) => ({
        ...deck.matches[index % deck.matches.length],
        id: index < deck.matches.length ? deck.matches[index].id : 1000 + index,
        opponent: `Opponent ${index + 1}`,
      }));
      // A real match far down the list, so opening it works.
      [matches[0], matches[60]] = [matches[60], matches[0]];
      await route.fulfill({ response, json: { ...deck, matches } });
    });
    await page.goto("/decks/1?tab=matches");
    await expect(page.getByText("80 matches")).toBeVisible();

    const pane = page.locator(".app-scroll");
    expect(await pane.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(0);

    const table = page.locator(".match-table-scroll");
    await table.hover();
    await page.mouse.wheel(0, 2300);
    const row = table.getByRole("link", { name: /Opponent 1 / });
    await expect(row).toBeInViewport({ ratio: 1 });
    const position = await table.evaluate((element) => element.scrollTop);
    await row.getByText("Opponent 1", { exact: true }).click();
    await expect(page).toHaveURL(/\/matches\/\d+$/);
    await page.goBack();
    await expect.poll(() => table.evaluate((element) => element.scrollTop)).toBe(position);
    await expect(row).toBeInViewport({ ratio: 1 });
  });

  test("generates a guide and keeps it", { tag: "@developer" }, async ({ page }) => {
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

test.describe("deck notes that can't be saved", () => {
  // The browser logs each failed request; these tests cause them on purpose.
  test.use({ allowedErrors: /status of (400|500) .*\/api\/decks\/2\/notes/ });

  const SAVE_URL = /\/api\/decks\/2\/notes\/\d+$/;
  const failure = { status: 500, json: { error: "Couldn't save the note." } };
  const SAVE_ERROR = "Couldn't save this note. Your text is still here.";

  const editor = (page: Page) => page.getByRole("textbox", { name: "Note text" });
  const railItem = (page: Page, title: string) =>
    page.getByRole("navigation", { name: "Notes for this deck" }).getByRole("button", { name: title });
  const notice = (page: Page) => page.getByRole("alert").filter({ hasText: "deck note couldn’t be saved" });

  /** Opens deck 2 with one saved note, "Plan", whose text is "First version." */
  async function openWithNote(page: Page, server: { baseURL: string }) {
    const response = await page.request.post(`${server.baseURL}/api/decks/2/notes`, {
      data: { kind: "general", title: "Plan", content: "First version." },
      headers: { Origin: server.baseURL },
    });
    expect(response.ok()).toBe(true);
    await page.goto("/decks/2");
    return openTab(page, "Notes");
  }

  /** Makes saves fail until the returned function is called. */
  async function breakSaves(page: Page) {
    let broken = true;
    await page.route(SAVE_URL, (route) => (broken ? route.fulfill(failure) : route.fallback()));
    return () => void (broken = false);
  }

  test("Done keeps the editor open with the text, and Retry saves it", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    const repair = await breakSaves(page);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("alert")).toContainText(SAVE_ERROR);
    await expect(editor(page)).toHaveValue("Second version.");
    await expect(panel.getByRole("status")).toHaveText("Not saved");
    // The panel already says so; the app-wide notice is for other pages.
    await expect(notice(page)).toHaveCount(0);

    repair();
    await panel.getByRole("button", { name: "Retry" }).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(panel.getByRole("article", { name: "Plan" })).toContainText("Second version.");
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("article", { name: "Plan" })).toContainText("Second version.");
  });

  test("Cmd+Enter keeps the text too, and only a confirmed discard drops it", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    await breakSaves(page);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await editor(page).press("ControlOrMeta+Enter");
    await expect(panel.getByRole("alert")).toContainText(SAVE_ERROR);
    await panel.getByRole("button", { name: "Discard changes" }).click();
    await panel.getByRole("button", { name: "Keep" }).click();
    await expect(editor(page)).toHaveValue("Second version.");
    await panel.getByRole("button", { name: "Discard changes" }).click();
    await panel.getByRole("button", { name: "Discard", exact: true }).click();
    await expect(editor(page)).toHaveCount(0);
    await expect(panel.getByRole("article", { name: "Plan" })).toContainText("First version.");
  });

  test("switching notes keeps the unsaved one, and its error stays with it", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    const repair = await breakSaves(page);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await panel.getByRole("button", { name: "New note" }).click();
    await panel.getByRole("menuitem", { name: /^Primer/ }).click();
    await expect(panel.getByRole("textbox", { name: "Note title" })).toHaveValue("Primer");
    await expect(railItem(page, "Plan")).toContainText("Not saved");
    await expect(railItem(page, "Primer")).not.toContainText("Not saved");
    await expect(panel.getByRole("alert")).toHaveCount(0);

    await railItem(page, "Plan").click();
    await expect(editor(page)).toHaveValue("Second version.");
    repair();
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("article", { name: "Plan" })).toContainText("Second version.");
    await expect(railItem(page, "Plan")).not.toContainText("Not saved");
  });

  test("leaving the page shows a notice that leads back or retries", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    const repair = await breakSaves(page);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await page.getByRole("tab", { name: "Decklist" }).click();
    await expect(notice(page)).toContainText("Plan");
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Matches" }).click();
    await expect(page).toHaveURL("/matches");
    await notice(page).getByRole("link", { name: "Plan" }).click();
    await expect(editor(page)).toHaveValue("Second version.");
    await expect(notice(page)).toHaveCount(0);

    await editor(page).fill("Third version.");
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Decks" }).click();
    await expect(notice(page)).toBeVisible();
    repair();
    await notice(page).getByRole("button", { name: "Retry" }).click();
    await expect(notice(page)).toHaveCount(0);
    await page.goto("/decks/2?tab=notes");
    await expect(page.getByRole("article", { name: "Plan" })).toContainText("Third version.");
  });

  test("a slow save never brings the old text back", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(SAVE_URL, async (route) => {
      await held;
      await route.fallback();
    });
    // Coming back to the tab reloads the list; this answer predates the save.
    const listURL = `${server.baseURL}/api/decks/2/notes`;
    const stale = await (await page.request.get(listURL)).json();
    let lists = 0;
    await page.route(listURL, async (route) => {
      if (route.request().method() !== "GET" || lists++ > 0) return route.fallback();
      await held;
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fulfill({ json: stale }).catch(() => {});
    });

    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("status")).toHaveText("Saving…");
    await page.getByRole("tab", { name: "Decklist" }).click();
    await openTab(page, "Notes");
    await expect(editor(page)).toHaveValue("Second version.");
    expect(lists).toBe(1);
    release();
    await expect(editor(page)).toHaveCount(0);
    await expect(page.getByRole("article", { name: "Plan" })).toContainText("Second version.");
    await page.waitForTimeout(600);
    await expect(page.getByRole("article", { name: "Plan" })).toContainText("Second version.");
  });

  test("a note that's too long says why and can be shortened", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("x".repeat(100_001));
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("alert")).toContainText("longer than 100000 characters");
    await expect(panel.getByRole("button", { name: "Retry" })).toHaveCount(0);
    expect((await editor(page).inputValue()).length).toBe(100_001);
    await editor(page).fill("Short again.");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("article", { name: "Plan" })).toContainText("Short again.");
  });

  test("a list that can't refresh leaves the editor alone", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    const repair = await breakSaves(page);
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).fill("Second version.");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("alert")).toContainText(SAVE_ERROR);
    let failedLists = 0;
    await page.route(/\/api\/decks\/2\/notes$/, (route) => {
      failedLists++;
      return route.fulfill({ status: 400, json: { error: "no" } });
    });
    await page.getByRole("tab", { name: "Decklist" }).click();
    await openTab(page, "Notes");
    await expect.poll(() => failedLists).toBeGreaterThan(0);
    await expect(editor(page)).toHaveValue("Second version.");
    repair();
    await panel.getByRole("button", { name: "Retry" }).click();
    await expect(editor(page)).toHaveCount(0);
  });

  test("reloading with unsaved text asks first", async ({ page, server }) => {
    const panel = await openWithNote(page, server);
    const repair = await breakSaves(page);
    const dialogs: string[] = [];
    page.on("dialog", (dialog) => {
      dialogs.push(dialog.type());
      void dialog.accept();
    });
    await panel.getByRole("button", { name: "Edit" }).click();
    await editor(page).click();
    await page.keyboard.type("More. ");
    await panel.getByRole("button", { name: "Done" }).click();
    await expect(panel.getByRole("alert")).toContainText(SAVE_ERROR);
    await page.reload();
    expect(dialogs).toEqual(["beforeunload"]);
    repair();
    await page.reload();
    expect(dialogs).toHaveLength(1);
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
