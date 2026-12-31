import { expect, test } from "./support/test";

// The browser logs each failed request; these tests cause them on purpose.
test.use({ allowedErrors: /status of (409|500) |ERR_CONNECTION_REFUSED/ });

const failure = { status: 500, json: { error: "database is locked" } };
// Only a 4xx carries a reason meant for the user.
const refusal = { status: 409, json: { error: "an import is running" } };

test("a page that can't load offers a retry, which recovers", async ({ page }) => {
  let broken = true;
  await page.route(/\/api\/matches(\?|$)/, (route) => (broken ? route.fulfill(failure) : route.fallback()));
  await page.goto("/matches");
  const alert = page.getByRole("alert");
  // The app retries on its own before it gives up.
  await expect(alert).toBeVisible({ timeout: 20_000 });
  broken = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
  await expect(alert).toHaveCount(0);
});

test("a setting that can't be saved says so, and saves on retry", async ({ page }) => {
  let broken = true;
  await page.route("**/api/runtime/config", (route) => (broken ? route.fulfill(failure) : route.fallback()));
  await page.goto("/settings");
  await page.getByRole("switch", { name: "Start tracking when Ponder opens" }).click();
  await expect(page.getByText("Some changes were not saved")).toBeVisible();
  const alert = page.getByRole("alert").filter({ hasText: "Couldn't save settings." });
  broken = false;
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("switch", { name: "Start tracking when Ponder opens" })).toBeChecked();
});

test("a failed bookmark is rolled back", async ({ page }) => {
  await page.goto("/matches/12");
  await page.route(/\/api\/matches\/12\/(bookmark|saved?)/, (route) => route.fulfill(failure));
  await page.getByRole("button", { name: "Save match" }).click();
  await expect(page.getByRole("button", { name: "Save match" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Save match", exact: true })).toBeVisible();
});

test("a failed action in the command palette explains itself", async ({ page }) => {
  await page.route("**/api/runtime/live/start", (route) => route.fulfill(refusal));
  await page.goto("/");
  await page.getByRole("button", { name: /^Search and jump to/ }).click();
  const dialog = page.getByRole("dialog", { name: "Search and jump to" });
  await dialog.getByRole("combobox").fill("start live");
  await dialog.getByRole("combobox").press("Enter");
  await expect(dialog).toContainText("Couldn’t start live tracking: an import is running");
});

test("a generation that fails shows the reason and can be retried", { tag: "@developer" }, async ({ page }) => {
  let broken = true;
  await page.route("**/api/decks/1/primer", (route) =>
    broken && route.request().method() === "POST" ? route.fulfill(failure) : route.fallback(),
  );
  await page.goto("/decks/1");
  await page.getByRole("tab", { name: "Guide" }).click();
  await page.getByRole("button", { name: "Generate primer" }).click();
  await expect(page.getByText("database is locked")).toBeVisible();
  broken = false;
  await page.getByRole("button", { name: "Generate primer" }).click();
  await expect(page.getByRole("heading", { name: "Game plan" })).toBeVisible();
});

test("the app waits for the server at startup, then opens", async ({ page, server }) => {
  await page.goto("/matches");
  await expect(page.getByText("14 matches • 9-5 (64%)")).toBeVisible();
  let calls = 0;
  await page.route("**/api/**", (route) => (calls++ < 3 ? route.abort("connectionrefused") : route.fallback()));
  await page.goto(`${server.baseURL}/decks`);
  await expect(page.getByText("4 decks", { exact: true })).toBeVisible({ timeout: 20_000 });
});
