import { expect, test, type Page } from "./support/test";

async function openPalette(page: Page) {
  await page.getByRole("button", { name: /^Search and jump to/ }).click();
  const dialog = page.getByRole("dialog", { name: "Search and jump to" });
  await expect(dialog).toBeVisible();
  return { dialog, input: dialog.getByRole("combobox"), options: dialog.getByRole("option") };
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Testmage#12345" })).toBeVisible();
});

test("the keyboard shortcut opens and closes it, and Escape closes it", async ({ page }) => {
  const dialog = page.getByRole("dialog", { name: "Search and jump to" });
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(dialog).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

for (const [kind, query, option, path] of [
  ["page", "economy", /Economy/, "/economy"],
  ["deck", "cinder ag", /Cinder Aggro/, "/decks/1"],
  ["card", "skyfire", /Skyfire Dragon/, "/cards/990015"],
  ["draft", "premier draft", /Premier Draft/, "/drafts/1"],
  ["match by opponent", "moonbright", /Moonbright/, "/matches/12"],
  ["match by deck and event", "tidal ladder", /Saltmarsh/, "/matches/5"],
] as const) {
  test(`jumps to a ${kind}`, async ({ page }) => {
    const { input, options } = await openPalette(page);
    await input.fill(query);
    await options.filter({ hasText: option }).first().click();
    await expect(page).toHaveURL(path);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}

test("arrow keys move the selection and Enter opens it", async ({ page }) => {
  const { input, options } = await openPalette(page);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowUp");
  await input.press("ArrowUp");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await input.fill("drafts");
  await input.press("Enter");
  await expect(page).toHaveURL("/drafts");
});

test("scopes narrow the results to one kind", async ({ page }) => {
  const { dialog, input } = await openPalette(page);
  const scopes = dialog.getByRole("toolbar", { name: "Narrow results" });
  await input.fill("cinder");
  await expect(dialog.getByRole("group", { name: /^Cards/ })).toBeVisible();
  await scopes.getByRole("button", { name: /^Decks/ }).click();
  await expect(dialog.getByRole("group", { name: /^Decks/ })).toBeVisible();
  await expect(dialog.getByRole("group", { name: /^Cards/ })).toHaveCount(0);
  // Tab steps on through the scopes that have results.
  await input.press("Tab");
  await expect(scopes.getByRole("button", { name: /^Cards/ })).toHaveAttribute("aria-pressed", "true");
});

test("says so when nothing matches", async ({ page }) => {
  const { dialog, input, options } = await openPalette(page);
  await input.fill("zzzzzz");
  await expect(dialog.getByText("No results for “zzzzzz”")).toBeVisible();
  await expect(options).toHaveCount(0);
});

test("starts and stops live tracking", async ({ page }) => {
  const { input } = await openPalette(page);
  await input.fill("start live");
  await input.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Testmage#12345/ })).not.toHaveAccessibleName(/live tracker off/);
  const reopened = await openPalette(page);
  await reopened.input.fill("stop live");
  await reopened.input.press("Enter");
  await expect(page.getByRole("link", { name: /live tracker off/ })).toBeVisible();
});

test("switches the theme", async ({ page }) => {
  const { input } = await openPalette(page);
  await input.fill("light mode");
  await input.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});
