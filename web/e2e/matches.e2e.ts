import { expect, test, type Page } from "./support/test";
import { choose, combobox, dayKey, daysAgo } from "./support/ui";

/** Opponents in the order the table lists them. Match rows are links. */
async function expectOpponents(page: Page, names: string[]) {
  const rows = page.getByRole("table").getByRole("link", { name: /^(Save|Unsave) match/ });
  await expect(rows).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(rows.nth(index)).toContainText(name);
}

const row = (page: Page, opponent: string) => page.getByRole("table").getByRole("link", { name: new RegExp(`^(Save|Unsave) match.*${opponent}`) });

test.beforeEach(async ({ page }) => {
  await page.goto("/matches");
  await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
});

test("lists every match, newest first", async ({ page }) => {
  await expectOpponents(page, [
    "Larkspur", "Moonbright", "Copperfield", "Oleander", "Nettlebed", "Marigold", "Juniper", "Hollyhock",
    "Foxglove", "Saltmarsh", "Riverstone", "Bramblewick", "Quillfeather", "Riverstone",
  ]);
});

test("a row opens its match by click or by Enter", async ({ page }) => {
  await row(page, "Copperfield").getByText("Copperfield").click();
  await expect(page).toHaveURL("/matches/11");
  await page.goBack();
  await row(page, "Oleander").focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL("/matches/10");
});

test("grouping gathers each event run under a header", async ({ page }) => {
  const grouping = page.getByRole("button", { name: "Group by Event" });
  await expect(page.getByRole("cell", { name: /Testlands Draft Deck.*3-1 4 matches/ })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Deck" })).toHaveCount(0);
  await grouping.click();
  await expect(grouping).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("cell", { name: /3-1 4 matches/ })).toHaveCount(0);
  for (const column of ["Event", "Format", "Best Of", "Deck"]) {
    await expect(page.getByRole("columnheader", { name: column })).toBeVisible();
  }
});

test.describe("filters", () => {
  test("opponent search ignores case and can come up empty", async ({ page }) => {
    const search = page.getByRole("searchbox", { name: "Opponent" });
    await search.fill("RIVER");
    await expectOpponents(page, ["Riverstone", "Riverstone"]);
    await search.fill("nobody");
    await expect(page.getByText("No matches found for the current filters.")).toBeVisible();
  });

  test("by result", async ({ page }) => {
    await choose(page, "Result", /^(Loss|Losses)$/);
    await expect(page.getByText("5 of 14 matches • 0-5 (0%)")).toBeVisible();
    await expectOpponents(page, ["Larkspur", "Oleander", "Marigold", "Riverstone", "Riverstone"]);
  });

  test("by event", async ({ page }) => {
    await choose(page, "Event", /Premier Draft/);
    await expectOpponents(page, ["Nettlebed", "Marigold", "Juniper", "Hollyhock"]);
  });

  test("by deck", async ({ page }) => {
    await choose(page, "Deck", "Tidal Control");
    await expectOpponents(page, ["Saltmarsh", "Riverstone"]);
  });

  test("by deck colours", async ({ page }) => {
    const colors = page.getByRole("group", { name: "Filter by deck colors" });
    await colors.getByRole("button", { name: "{G}" }).click();
    await expectOpponents(page, ["Nettlebed", "Marigold", "Juniper", "Hollyhock"]);
  });

  test("combine, and clear together", async ({ page }) => {
    await choose(page, "Deck", "Cinder Aggro");
    await choose(page, "Result", /^Wins?$/);
    await page.getByRole("searchbox", { name: "Opponent" }).fill("br");
    await expectOpponents(page, ["Moonbright", "Bramblewick"]);
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
    await expect(page.getByRole("button", { name: "Clear Filters" })).toBeDisabled();
    await expect(page).toHaveURL("/matches");
  });
});

test.describe("filters in the URL", () => {
  test("survive opening a match and going back, and a reload", async ({ page }) => {
    const colors = page.getByRole("group", { name: "Filter by deck colors" });
    const green = colors.getByRole("button", { name: "{G}" });
    const search = page.getByRole("searchbox", { name: "Opponent" });
    const expectFiltered = async () => {
      await expectOpponents(page, ["Marigold"]);
      await expect(combobox(page, "Event")).toContainText("Premier Draft");
      await expect(combobox(page, "Result")).toContainText("Loss");
      await expect(green).toHaveAttribute("aria-pressed", "true");
      await expect(search).toHaveValue("mari");
    };
    await choose(page, "Event", /Premier Draft/);
    await choose(page, "Result", "Loss");
    await green.click();
    await search.pressSequentially("mari");
    await expectFiltered();

    await row(page, "Marigold").getByText("Marigold").click();
    await expect(page.getByRole("heading", { name: "vs Marigold" })).toBeVisible();
    await page.goBack();
    await expectFiltered();
    await page.reload();
    await expectFiltered();
  });

  test("changing filters adds no history entries", async ({ page }) => {
    await page.goto("/decks");
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Matches" }).click();
    await page.getByRole("searchbox", { name: "Opponent" }).pressSequentially("river");
    await choose(page, "Result", "Loss");
    await expect(page).toHaveURL("/matches?opponent=river&result=loss");
    await page.goBack();
    await expect(page).toHaveURL("/decks");
  });
});

test.describe("dates", () => {
  test("a preset limits the list to recent days", async ({ page }) => {
    await page.getByRole("button", { name: /^Date/ }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Last 7 days" }).click();
    await expect(page).toHaveURL(`/matches?from=${dayKey(daysAgo(6))}&to=${dayKey(daysAgo(0))}`);
    await expectOpponents(page, ["Larkspur", "Moonbright", "Copperfield", "Oleander"]);
    await expect(page.getByRole("button", { name: /^Date/ })).toContainText("Last 7 days");
  });

  test("two clicks in the calendar pick a range, and Clear drops it", async ({ page }) => {
    const [from, to] = [daysAgo(12), daysAgo(10)];
    await page.getByRole("button", { name: /^Date/ }).click();
    const dialog = page.getByRole("dialog");
    const pick = async (day: Date) => {
      const label = day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
      const button = dialog.getByRole("button", { name: new RegExp(label) });
      if ((await button.count()) === 0) await dialog.getByRole("button", { name: "Previous month" }).click();
      await button.click();
    };
    // Newest first: the calendar opens on the current month and only pages back.
    await pick(to);
    await pick(from);
    await expect(page).toHaveURL(`/matches?from=${dayKey(from)}&to=${dayKey(to)}`);
    await expectOpponents(page, ["Saltmarsh", "Riverstone", "Bramblewick"]);
    await page.getByRole("button", { name: /^Date/ }).click();
    await dialog.getByRole("button", { name: "Any date" }).click();
    await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
  });

  test("Escape closes the calendar without filtering", async ({ page }) => {
    await page.getByRole("button", { name: /^Date/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page).toHaveURL("/matches");
  });
});

test.describe("saved matches", () => {
  test("saving a match keeps it in the saved filter after a reload", async ({ page }) => {
    await row(page, "Copperfield").getByRole("button", { name: "Save match" }).click();
    await expect(row(page, "Copperfield").getByRole("button", { name: "Unsave match" })).toBeVisible();
    await expect(page).toHaveURL("/matches"); // The row itself wasn't opened.
    await page.reload();
    await page.getByRole("button", { name: "Show saved matches only" }).click();
    await expectOpponents(page, ["Copperfield"]);
    await page.reload();
    await expectOpponents(page, ["Copperfield"]);
    await row(page, "Copperfield").getByRole("button", { name: "Unsave match" }).click();
    await expect(page.getByText("No matches found for the current filters.")).toBeVisible();
  });
});

test.describe("tags", () => {
  test("add, filter by and remove a tag", async ({ page }) => {
    await expect(combobox(page, "Filter by tag")).toBeDisabled();
    await row(page, "Larkspur").getByRole("button", { name: "Add tags" }).click();
    const editor = page.getByRole("dialog", { name: "Match tags" });
    await editor.getByRole("combobox").fill("Misplay");
    await editor.getByRole("combobox").press("Enter");
    await expect(editor.getByRole("button", { name: "Remove tag misplay" })).toBeVisible();
    await editor.getByRole("combobox").press("Escape");
    await expect(editor).toHaveCount(0);

    await page.reload();
    await choose(page, "Filter by tag", /^misplay/);
    await expectOpponents(page, ["Larkspur"]);
    await page.reload();
    await expectOpponents(page, ["Larkspur"]);
    await page.getByRole("button", { name: "Remove tag filter misplay" }).click();
    await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();

    await row(page, "Larkspur").getByRole("button", { name: "Edit tags: misplay" }).click();
    await editor.getByRole("combobox").press("Backspace");
    await expect(editor.getByRole("button", { name: "Remove tag misplay" })).toHaveCount(0);
    await editor.getByRole("combobox").press("Escape");
    await expect(row(page, "Larkspur").getByRole("button", { name: "Add tags" })).toBeVisible();
  });
});

test.describe("a history longer than one page", () => {
  // Shrinks the server's page to four matches, so these 14 take four requests.
  test.beforeEach(async ({ page }) => {
    await page.route(/\/api\/matches\?/, (route) => {
      const url = new URL(route.request().url());
      url.searchParams.set("limit", "4");
      return route.continue({ url: url.href });
    });
    await page.reload();
    await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
  });

  test("filters and calendar links reach the oldest matches", async ({ page }) => {
    await page.getByRole("searchbox", { name: "Opponent" }).fill("quill");
    await expectOpponents(page, ["Quillfeather"]);
    await expect(page.getByText("1 of 14 matches • 1-0 (100%)")).toBeVisible();
    await page.getByRole("button", { name: "Clear Filters" }).click();
    await choose(page, "Deck", "Tidal Control");
    await expectOpponents(page, ["Saltmarsh", "Riverstone"]);

    const day = dayKey(daysAgo(12));
    await page.goto(`/matches?from=${day}&to=${day}`);
    await expectOpponents(page, ["Bramblewick"]);
  });

  test("saved games and tags on old matches can be filtered", async ({ page }) => {
    const oldest = row(page, "Quillfeather");
    await oldest.getByRole("button", { name: "Save match" }).click();
    await oldest.getByRole("button", { name: "Add tags" }).click();
    const editor = page.getByRole("dialog", { name: "Match tags" });
    await editor.getByRole("combobox").fill("comeback");
    await editor.getByRole("combobox").press("Enter");
    await expect(editor.getByRole("button", { name: "Remove tag comeback" })).toBeVisible();
    await editor.getByRole("combobox").press("Escape");

    await page.goto("/matches?saved=1");
    await expectOpponents(page, ["Quillfeather"]);
    await page.goto("/matches");
    await choose(page, "Filter by tag", /^comeback/);
    await expectOpponents(page, ["Quillfeather"]);
  });
});
