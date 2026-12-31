import { expect, test } from "./support/test";
import { logHeader } from "./support/arenaLog";
import { dayKey, daysAgo } from "./support/ui";

test.describe("navigation", () => {
  test("the main nav reaches every section and marks the current one", async ({ page }) => {
    await page.goto("/");
    const nav = page.getByRole("navigation", { name: "Primary" });
    for (const [link, path, heading] of [
      ["Matches", "/matches", "Matches"],
      ["Decks", "/decks", "Decks"],
      ["Drafts", "/drafts", "Drafts"],
      ["Economy", "/economy", "Economy"],
    ]) {
      await nav.getByRole("link", { name: link, exact: true }).click();
      await expect(page).toHaveURL(path);
      await expect(page.getByRole("heading", { name: heading, exact: true, level: 2 })).toBeVisible();
      await expect(nav.getByRole("link", { name: link, exact: true })).toHaveAttribute("aria-current", "page");
    }
    await nav.getByRole("link", { name: "Overview", exact: true }).click();
    await expect(page).toHaveURL("/");
  });

  test("an unknown address goes to the Overview", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { name: "Testmage#12345" })).toBeVisible();
  });

  test("back returns to the filtered list a match was opened from", async ({ page }) => {
    const query = `from=${dayKey(daysAgo(1))}&to=${dayKey(daysAgo(0))}`;
    await page.goto(`/matches?${query}`);
    await page.getByRole("link", { name: /Larkspur/ }).click();
    await expect(page.getByRole("heading", { name: "vs Larkspur" })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(`/matches?${query}`);
    await expect(page.getByText(/^1 of 14 matches/)).toBeVisible();
  });

  test("the breadcrumb leads back from a deck to the deck list", async ({ page }) => {
    await page.goto("/decks/1");
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Decks" }).click();
    await expect(page).toHaveURL("/decks");
  });

  test("the header status opens Settings", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: /Testmage#12345.*live tracker off/ }).click();
    await expect(page).toHaveURL("/settings");
  });
});

test.describe("theme", () => {
  test("the header button switches light and dark, and the choice survives a reload", async ({ page }) => {
    await page.goto("/");
    const root = page.locator("html");
    await expect(root).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Switch to light mode" }).click();
    await expect(root).toHaveAttribute("data-theme", "light");
    await page.reload();
    await expect(root).toHaveAttribute("data-theme", "light");
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await expect(root).toHaveAttribute("data-theme", "dark");
  });
});

test.describe("damaged settings file", () => {
  test.use({ serverOptions: { rawConfig: "{ this is not json" } });

  test("says the settings were reset, and stays dismissed", async ({ page }) => {
    await page.goto("/matches");
    const notice = page.getByRole("alert", { name: /Your settings couldn.t be read/ });
    await expect(notice).toContainText("The damaged file was kept as");
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Matches", level: 2 })).toBeVisible();
    await expect(notice).toHaveCount(0);
  });
});

test.describe("Detailed Logs off", () => {
  test.use({ serverOptions: { arenaLog: logHeader({ detailedLogs: false }) } });

  test("asks for the Arena setting on every page", async ({ page }) => {
    for (const path of ["/", "/matches", "/settings"]) {
      await page.goto(path);
      await expect(page.getByRole("alert", { name: "Turn on Detailed Logs in Arena" })).toBeVisible();
    }
  });
});

test.describe("Detailed Logs on", () => {
  test.use({ serverOptions: { arenaLog: logHeader() } });

  test("shows no notice", async ({ page }) => {
    await page.goto("/settings");
    await expect(page.getByText("Arena log found")).toBeVisible();
    await expect(page.getByText("Turn on Detailed Logs in Arena")).toHaveCount(0);
  });
});
