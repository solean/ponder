import { COLOR_SCHEMES } from "../src/lib/theme";
import { textContrast } from "./support/contrast";
import { expect, test, type Page } from "./support/test";

// Card art and printings come from Scryfall, which tests can't reach.
test.use({ allowedErrors: /status of 502 .*\/api\/cards\/\d+\/printings/ });

const SELECTED = ".is-active, .is-active *";
const SMALL_SAMPLE = ".is-small-sample";

const screens = [
  { path: "/", selector: SELECTED },
  { path: "/matches", selector: SELECTED },
  { path: "/matches/12", selector: `${SELECTED}, .match-game-tab-result` },
  { path: "/decks", selector: SMALL_SAMPLE },
  { path: "/decks/1", selector: SELECTED },
  { path: "/drafts", selector: SELECTED },
  { path: "/seasons", selector: SELECTED },
  { path: "/settings", selector: SELECTED },
  { path: "/cards/990011", selector: `${SELECTED}, ${SMALL_SAMPLE}` },
];

/** Text matching `selector` that is too faint, in any palette. */
async function unreadable(page: Page, selector: string): Promise<string[]> {
  await page.addStyleTag({ content: "*, ::before, ::after { transition: none !important; animation: none !important; }" });
  const failures: string[] = [];
  for (const mode of ["light", "dark"]) {
    for (const scheme of COLOR_SCHEMES) {
      await page.evaluate(([mode, scheme]) => Object.assign(document.documentElement.dataset, { theme: mode, scheme }), [mode, scheme]);
      for (const { element, text, ratio, required } of await textContrast(page, selector)) {
        if (ratio < required) failures.push(`${mode} ${scheme}: ${element} "${text}" ${ratio}:1`);
      }
    }
  }
  return failures;
}

for (const { path, selector } of screens) {
  test(`selected controls and small-sample rates on ${path} are readable in every palette`, async ({ page }) => {
    await page.goto(path);
    for (const part of selector.split(", ").filter((part) => !part.endsWith("*"))) {
      await expect(page.locator(".app-scroll").locator(part).first()).toBeVisible();
    }
    expect(await unreadable(page, selector)).toEqual([]);
  });
}

test("the selected AI provider is readable while its status loads", { tag: "@developer" }, async ({ page }) => {
  await page.route("**/api/ai/status", () => {}); // Never answers.
  await page.goto("/settings");
  await expect(page.getByRole("radio", { checked: true }).getByText("Checking…")).toBeVisible();
  expect(await unreadable(page, SELECTED)).toEqual([]);
});
