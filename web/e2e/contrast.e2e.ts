import { COLOR_SCHEMES } from "../src/lib/theme";
import { textContrast } from "./support/contrast";
import { expect, test, type Page } from "./support/test";
import { openTab } from "./support/ui";

// Card art and printings come from Scryfall, which tests can't reach.
test.use({ allowedErrors: /status of 502 .*\/api\/cards\/\d+\/printings/ });

type Screen = {
  name: string;
  path: string;
  open?: (page: Page) => Promise<unknown>;
  /** Text that has been too faint before, and so has to be there to measure. */
  includes: string[];
};

const screens: Screen[] = [
  { name: "overview", path: "/", includes: [".is-active", ".pill.loss"] },
  { name: "matches", path: "/matches", includes: [".is-active", ".match-group-record", ".pill.loss"] },
  {
    name: "a replay",
    path: "/matches/12",
    includes: [
      ".match-game-tab-result",
      ".match-replay-zonerail.is-self .match-replay-zonerail-label",
      ".match-replay-zonerail.is-opponent .match-replay-zonerail-label",
      ".match-replay-zonechip-term",
      ".match-replay-hand-panel-title",
      ".match-replay-hud-chip.is-self",
      ".match-replay-hud-delta.is-down",
      ".match-replay-phase-track .is-current",
      ".match-replay-movelist-turn-life .is-self",
      ".match-replay-movelist-turn-life .is-opponent",
      ".match-replay-movelist-step",
    ],
  },
  {
    name: "a replay on the opponent's turn",
    path: "/matches/12",
    open: (page) => page.getByRole("button", { name: /^\d+ Opponent casts Night Courier/ }).click(),
    includes: [".match-replay-hud-chip.is-opponent"],
  },
  {
    name: "a match summary",
    path: "/matches/12",
    open: (page) => openTab(page, "Summary"),
    includes: [".game-turns .is-self td", ".game-turns .is-opponent td"],
  },
  { name: "a deck", path: "/decks/1", includes: [".is-active", ".breadcrumb-link"] },
  { name: "drafts", path: "/drafts", includes: [".is-active"] },
  {
    name: "draft matchups",
    path: "/drafts",
    open: (page) => openTab(page, "Matchups"),
    includes: [".matchup-tile.is-selected strong"],
  },
  { name: "a draft", path: "/drafts/1", includes: [".draft-report-stats .is-negative", ".draft-deck-cta"] },
  { name: "seasons", path: "/seasons", includes: [".is-active", ".economy-delta--positive"] },
  {
    name: "economy",
    path: "/economy",
    includes: [
      ".economy-metric--gold .metric-value",
      ".economy-metric--gems .metric-value",
      ".economy-delta--positive",
      ".economy-delta--negative",
      ".analytics-confidence.is-derived",
    ],
  },
  { name: "settings", path: "/settings", includes: [".is-active", ".settings-footnote"] },
  { name: "a card", path: "/cards/990011", includes: [".is-active", ".is-small-sample", ".page-header-meta"] },
  {
    name: "decks and the command palette",
    path: "/decks",
    open: async (page) => {
      await page.getByRole("button", { name: /^Search and jump to/ }).click();
      await page.getByRole("dialog", { name: "Search and jump to" }).getByRole("combobox").fill("draft");
    },
    includes: [".is-small-sample", ".command-palette-option-hint.is-win", ".command-palette-option-hint.is-loss", ".command-palette-option mark"],
  },
];

/** Text matching `selector` that is too faint, in any palette. */
async function unreadable(page: Page, selector?: string): Promise<string[]> {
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

async function expectReadable(page: Page, { path, open, includes }: Omit<Screen, "name">) {
  await page.goto(path);
  await open?.(page);
  for (const part of includes) await expect(page.locator(part).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/^(Loading|Checking)/).filter({ visible: true })).toHaveCount(0);
  expect(await unreadable(page)).toEqual([]);
}

for (const screen of screens) {
  test(`all text on ${screen.name} is readable in every palette`, async ({ page }) => expectReadable(page, screen));
}

test.describe("during a match", () => {
  test.use({ serverOptions: { scenario: "live-match" } });

  test("the live status is readable in every palette", async ({ page }) =>
    expectReadable(page, { path: "/matches", includes: [".live-status-badge", ".live-status-detail"] }));
});

test("the selected AI provider is readable while its status loads", { tag: "@developer" }, async ({ page }) => {
  await page.route("**/api/ai/status", () => {}); // Never answers.
  await page.goto("/settings");
  await expect(page.getByRole("radio", { checked: true }).getByText("Checking…")).toBeVisible();
  expect(await unreadable(page, ".is-active, .is-active *")).toEqual([]);
});
