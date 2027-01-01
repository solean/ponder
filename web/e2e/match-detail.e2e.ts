import { expect, test, type Page } from "./support/test";
import { openTab } from "./support/ui";

const playByPlay = (page: Page) => page.getByRole("complementary", { name: "Play-by-play" });
const controls = (page: Page, game = 1) => page.getByRole("group", { name: `Game ${game} replay controls` });
const status = (page: Page) => page.getByRole("region", { name: "Replay status" });

test("the header sums up the match and links to the deck version played", async ({ page }) => {
  await page.goto("/matches/1");
  await expect(page.getByRole("heading", { name: "vs Riverstone" })).toBeVisible();
  const overview = page.getByRole("list", { name: "Match overview" });
  await expect(overview).toContainText("Ranked Ladder");
  await expect(overview).toContainText("4 turns");
  await expect(overview).toContainText("9m 0s");
  await overview.getByRole("link", { name: "Cinder Aggro v1" }).click();
  await expect(page).toHaveURL(/\/decks\/1/);
});

test("saving and tagging here shows up in the match list", async ({ page }) => {
  await page.goto("/matches/12");
  await page.getByRole("button", { name: "Save match" }).click();
  await expect(page.getByRole("button", { name: "Unsave match" })).toBeVisible();
  await page.getByRole("button", { name: "Add tags" }).click();
  const input = page.getByRole("dialog", { name: "Match tags" }).getByRole("combobox");
  await input.fill("close game");
  await input.press("Enter");
  await input.press("Escape");
  await expect(page.getByRole("button", { name: "Edit tags: close game" })).toBeVisible();
  await page.goto("/matches");
  const row = page.getByRole("table").getByRole("link", { name: /Moonbright/ });
  await expect(row.getByRole("button", { name: "Unsave match" })).toBeVisible();
  await expect(row.getByRole("button", { name: "Edit tags: close game" })).toBeVisible();
});

test.describe("unknown match", () => {
  test.use({ allowedErrors: /status of 404 .*\/api\/matches\/9999/ });

  test("says so and links back", async ({ page }) => {
    await page.goto("/matches/9999");
    await expect(page.getByRole("alert")).toContainText("This match doesn't exist.");
    await page.getByRole("link", { name: "Back to matches" }).click();
    await expect(page).toHaveURL("/matches");
  });
});

test.describe("replay", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/matches/12");
    await expect(status(page)).toContainText("Opponent went to 0 life.");
  });

  test("steps back and forth through the game", async ({ page }) => {
    const bar = controls(page);
    await expect(bar.getByRole("button", { name: "Next step" })).toBeDisabled();
    await bar.getByRole("button", { name: "Previous step" }).click();
    await expect(status(page)).not.toContainText("Opponent went to 0 life.");
    await expect(bar.getByRole("button", { name: "Next step" })).toBeEnabled();
    await bar.getByRole("button", { name: "Next step" }).click();
    await expect(status(page)).toContainText("Opponent went to 0 life.");
    await bar.getByRole("button", { name: "Previous turn" }).click();
    await bar.getByRole("button", { name: "Previous turn" }).click();
    await expect(status(page)).toContainText(/T2/);
  });

  test("choosing an event shows the board at that point", async ({ page }) => {
    await playByPlay(page).getByRole("button", { name: /^4 Cinder Hound enters the battlefield/ }).click();
    await expect(status(page)).toContainText("T1 · You");
    const board = page.getByRole("region", { name: "You battlefield" });
    await expect(board.getByRole("link", { name: /Open Cinder Hound/ })).toBeVisible();
    await expect(board.getByRole("link", { name: /Open Ember Duelist/ })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Opponent off-board zones" })).toContainText("20");
  });

  test("the keyboard drives it", async ({ page }) => {
    await page.keyboard.press("Home");
    await expect(controls(page).getByRole("button", { name: "Previous step" })).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expect(status(page)).toContainText("You play Mountain");
    await page.keyboard.press("End");
    await expect(controls(page).getByRole("button", { name: "Next step" })).toBeDisabled();
    await page.keyboard.press("l");
    await expect(playByPlay(page).getByRole("searchbox")).toHaveCount(0);
    await page.keyboard.press("l");
    await expect(playByPlay(page).getByRole("searchbox")).toBeVisible();
  });

  test("key moments are separate controls after the slider", async ({ page, browserName }) => {
    const slider = page.getByRole("slider", { name: "Replay step position" });
    const pins = page.getByRole("group", { name: "Key moments" }).getByRole("button");
    await expect(pins).toHaveCount(1);
    await expect(slider.locator("button, a, [tabindex]")).toHaveCount(0);

    await slider.focus();
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuenow", "1");
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveAttribute("aria-valuetext", /^step 2 of 19 — .*you 20 life, opponent 20 life$/);

    // WebKit on macOS skips buttons on Tab unless Option is held.
    await page.keyboard.press(browserName === "webkit" ? "Alt+Tab" : "Tab");
    await expect(pins).toBeFocused();
    await expect(pins).toHaveAccessibleName("Jump to Opponent hit 0 life");
    await page.keyboard.press("Enter");
    await expect(slider).toHaveAttribute("aria-valuenow", "19");
    // A pin keeps focus without costing the replay its arrow keys.
    await page.keyboard.press("ArrowLeft");
    await expect(slider).toHaveAttribute("aria-valuenow", "18");
    await page.keyboard.press("Space");
    await expect(slider).toHaveAttribute("aria-valuenow", "19");
    await page.keyboard.press("Shift+Tab");
    await expect(slider).toBeFocused();
  });

  test("the pointer scrubs, previews and picks key moments", async ({ page }) => {
    const slider = page.getByRole("slider", { name: "Replay step position" });
    const pin = page.getByRole("button", { name: "Jump to Opponent hit 0 life" });
    const preview = page.locator(".match-replay-scrubber-tooltip");
    await page.keyboard.press("Home");
    await expect(slider).toHaveAttribute("aria-valuenow", "1");

    await pin.hover();
    await expect(preview).toContainText("Step 19/19");
    await expect(slider).toHaveAttribute("aria-valuenow", "1");

    // Pressed just under the pin, then dragged to the middle and back onto it.
    const box = (await slider.boundingBox())!;
    const pinBox = (await pin.boundingBox())!;
    const pinX = pinBox.x + pinBox.width / 2;
    await page.mouse.move(pinX - 2, pinBox.y + pinBox.height + 4);
    await page.mouse.down();
    await expect(slider).toHaveAttribute("aria-valuenow", "19");
    await expect(preview).toHaveCount(0);
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 4 });
    await expect(slider).toHaveAttribute("aria-valuenow", "10");
    await page.mouse.move(pinX, pinBox.y + pinBox.height / 2, { steps: 4 });
    await expect(slider).toHaveAttribute("aria-valuenow", "19");
    await page.mouse.move(box.x + 1, box.y + 20, { steps: 4 });
    await page.mouse.up();
    await expect(slider).toHaveAttribute("aria-valuenow", "1");

    // Released, moving only previews again.
    await page.mouse.move(box.x + box.width / 2, box.y + 20);
    await expect(preview).toContainText("Step 10/19");
    await expect(slider).toHaveAttribute("aria-valuenow", "1");

    await pin.click();
    await expect(slider).toHaveAttribute("aria-valuenow", "19");
    await page.mouse.move(5, 5);
    await expect(preview).toHaveCount(0);
  });

  test("the zone panel takes focus only when its zones are cut off", async ({ page }) => {
    const rail = page.getByRole("region", { name: "Opponent off-board zones" });
    const overflow = () => rail.evaluate((element) => element.scrollHeight - element.clientHeight);
    await page.setViewportSize({ width: 1440, height: 1100 });
    await expect.poll(overflow).toBe(0);
    await expect(rail).not.toHaveAttribute("tabindex");

    await page.setViewportSize({ width: 1200, height: 600 });
    await expect.poll(overflow).toBeGreaterThan(0);
    await expect(rail).toHaveAttribute("tabindex", "0");
    await rail.focus();
    await page.keyboard.press("ArrowDown");
    await expect.poll(() => rail.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  });

  test("plays through to the end by itself", async ({ page }) => {
    await page.getByRole("group", { name: "Playback speed" }).getByRole("button", { name: "4×" }).click();
    await page.keyboard.press("Home");
    await expect(status(page)).not.toContainText("Opponent went to 0 life.");
    await controls(page).getByRole("button", { name: /^(Play|Replay)$/ }).click();
    await expect(status(page)).toContainText("Opponent went to 0 life.", { timeout: 25_000 });
  });

  test("searching the play-by-play narrows it to one card", async ({ page }) => {
    const log = playByPlay(page);
    await log.getByRole("searchbox", { name: "Search replay cards" }).fill("night courier");
    await expect(log.getByRole("button", { name: /Opponent casts Night Courier/ })).toBeVisible();
    await expect(log.getByRole("button", { name: /You cast Cinder Hound/ })).toHaveCount(0);
  });

  test("each game has its own replay", async ({ page }) => {
    await page.getByRole("tab", { name: /^Game 2/ }).click();
    await expect(controls(page, 2)).toBeVisible();
    await expect(status(page)).toContainText("You went to 0 life.");
    await expect(controls(page, 1)).toHaveCount(0);
  });

  test("a graveyard opens to show its cards", async ({ page }) => {
    await page.getByRole("button", { name: "View You graveyard, 1 card" }).click();
    await expect(page.getByRole("dialog", { name: "You Graveyard" }).getByRole("link", { name: /^Open Spark Volley/ })).toBeVisible();
  });
});

test("an attachment label stays on its card at any size", async ({ page }) => {
  // No seeded card attaches to another, so add it to the final frame of game 1.
  await page.route("**/api/matches/12/replay", async (route) => {
    const response = await route.fetch();
    const replay = await response.json();
    const frame = replay.frames.filter((entry: { gameNumber: number }) => entry.gameNumber === 1).at(-1);
    const idOf = (name: string) =>
      frame.objects
        .map((index: number) => replay.objects[index])
        .find((object: { cardName: string; zoneType: string }) => object.cardName === name && object.zoneType === "battlefield")
        .instanceId;
    const annotations = [
      { type: ["AnnotationType_Attachment"], affectorId: idOf("Mountain"), affectedIds: [idOf("Ember Duelist")] },
    ];
    frame.annotationsJson = JSON.stringify({ annotations });
    await route.fulfill({ response, json: replay });
  });
  await page.goto("/matches/12");

  const labels = page.locator(".match-replay-relationship-pill");
  const measure = () =>
    labels.evaluateAll((pills) =>
      pills.map((pill) => {
        const card = pill.closest(".match-replay-object")!.getBoundingClientRect();
        const text = pill.querySelector(".match-replay-relationship-copy")!.getBoundingClientRect();
        const box = pill.getBoundingClientRect();
        return {
          iconOnly: text.width <= 1,
          onCard: Math.min(box.left, text.left) >= card.left && Math.max(box.right, text.right) <= card.right,
        };
      }),
    );
  for (const [width, height, iconOnly] of [
    [1024, 700, true],
    [1900, 1600, false],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(labels).toHaveCount(2);
    await expect.poll(async () => (await measure()).every((label) => label.onCard)).toBe(true);
    // The creature is the larger of the two cards.
    await expect.poll(async () => (await measure()).some((label) => !label.iconOnly)).toBe(!iconOnly);
  }
  await expect(page.getByTitle("Attached to Ember Duelist", { exact: true })).toHaveCount(1);
});

test("a match without frames falls back to first sightings", async ({ page }) => {
  await page.goto("/matches/1");
  await expect(page.getByText("Game 1 · First-sighting fallback")).toBeVisible();
  await expect(page.getByText("Action 7 of 7")).toBeVisible();
  await controls(page).getByRole("button", { name: "Previous action" }).click();
  await expect(page.getByText("Action 6 of 7")).toBeVisible();
});

test("the summary covers every game, including the mulligan", async ({ page }) => {
  await page.goto("/matches/12");
  const panel = await openTab(page, "Summary");
  const games = panel.getByRole("article");
  await expect(games).toHaveCount(3);
  await expect(games.nth(0)).toContainText("No mulligans");
  await expect(games.nth(1)).toContainText("1 mulligan, kept 7");
  await expect(games.nth(1).getByRole("heading", { name: "Hand 1 · Mulliganed" })).toBeVisible();
  await expect(games.nth(1).getByRole("list", { name: "Cards in opening hand 1" }).getByRole("listitem")).toHaveCount(7);
  await expect(games.nth(1).getByRole("heading", { name: /^Hand 2 · Kept/ })).toBeVisible();
  await expect(games.nth(2)).toContainText("Concede");
});

test("a turn in the summary opens the replay there", async ({ page }) => {
  await page.goto("/matches/12");
  const panel = await openTab(page, "Summary");
  await panel.getByRole("table", { name: "Game 2 turn by turn" }).getByRole("button", { name: "Turn 1, open in replay" }).click();
  await expect(controls(page, 2)).toBeVisible();
  await expect(status(page)).toContainText("T1");
});

test("opponent cards are grouped by type", async ({ page }) => {
  await page.goto("/matches/12");
  const panel = await openTab(page, "Opponent cards");
  await expect(panel.getByText("4 unique cards")).toBeVisible();
  const creatures = panel.getByRole("article").filter({ hasText: "Creatures (2)" });
  await expect(creatures.getByRole("listitem")).toContainText(["Night Courier", "The Hollow King"]);
  await expect(panel.getByRole("article").filter({ hasText: "Lands (2)" }).getByRole("listitem").first()).toContainText("2x");
});

test.describe("AI review", { tag: "@developer" }, () => {
  test("generates a review and keeps it", async ({ page }) => {
    await page.goto("/matches/12");
    let panel = await openTab(page, "AI review");
    await panel.getByRole("button", { name: "Review game" }).click();
    await expect(panel.getByRole("heading", { name: "Game plan" })).toBeVisible();
    await expect(panel).toContainText("Lead with Cinder Hound and finish with Skyfire Dragon.");
    await expect(panel.getByRole("button", { name: "Regenerate" })).toBeVisible();
    await page.reload();
    panel = await openTab(page, "AI review");
    await expect(panel.getByRole("heading", { name: "Game plan" })).toBeVisible();
    // Reviews are per game.
    await panel.getByRole("tab", { name: "Game 2" }).click();
    await expect(page.getByRole("button", { name: "Review game" })).toBeVisible();
  });

  test("needs replay frames", async ({ page }) => {
    await page.goto("/matches/1");
    const panel = await openTab(page, "AI review");
    await expect(panel.getByText("A game review needs recorded replay frames for this game.")).toBeVisible();
    await expect(panel.getByRole("button", { name: "Review game" })).toBeDisabled();
  });
});
