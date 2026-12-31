import { COLOR_SCHEMES } from "../src/lib/theme";
import { textContrast } from "./support/contrast";
import { expect, test } from "./support/test";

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

for (const { path, selector } of screens) {
  test(`selected controls and small-sample rates on ${path} are readable in every palette`, async ({ page }) => {
    await page.goto(path);
    for (const part of selector.split(", ").filter((part) => !part.endsWith("*"))) {
      await expect(page.locator(".app-scroll").locator(part).first()).toBeVisible();
    }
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
    expect(failures).toEqual([]);
  });
}
