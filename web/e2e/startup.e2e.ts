import { expect, test, type Page } from "./support/test";

// `ponder serve` exits when it can't start, so these stand in for the desktop
// app, which stays open and answers as internal/api/startup.go does.
test.use({ allowedErrors: /status of 503|status of 502/ });

type Failure = Record<string, unknown>;

const base: Failure = {
  kind: "damaged",
  message: "open database: ping sqlite: file is not a database (26)",
  databasePath: "/Users/testmage/Library/Application Support/ponder/ponder.db",
  databaseExists: true,
  databaseSizeBytes: 104857600,
  backupCount: 2,
  newestBackup: { name: "ponder-v6.db", modifiedAt: "2026-11-02T12:00:00Z", sizeBytes: 52428800 },
  appLogPath: "/Users/testmage/Library/Logs/Ponder/ponder.log",
  version: "0.1.0",
  osVersion: "macOS 15.7.3",
};

/** Fails startup until `fix` is called and startup is run again. */
async function failStartup(page: Page, overrides: Failure = {}) {
  const failure = { ...base, ...overrides };
  const state = { fixed: false, running: false, posts: [] as string[] };
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (state.running) return route.fallback();
    if (request.method() === "POST" && pathname.startsWith("/api/startup/")) {
      state.posts.push(`${pathname.slice("/api/startup/".length)} ${request.postData() ?? ""}`.trim());
      if (pathname.endsWith("/retry")) state.running = state.fixed;
      return route.fulfill({ status: 202, json: { ok: true } });
    }
    return route.fulfill({ status: 503, json: { status: "failed", error: failure.message, failure } });
  });
  return { posts: state.posts, fix: () => (state.fixed = true) };
}

test("a failed startup is run again, not just checked again", async ({ page }) => {
  const startup = await failStartup(page);
  await page.goto("/decks");
  await expect(page.getByRole("heading", { name: "Ponder’s database is damaged" })).toBeVisible();
  await expect(page.getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("listitem").last()).toContainText("Your newest backup is from Nov 2");

  const retry = page.getByRole("button", { name: "Try again" });
  await retry.click();
  await expect(page.getByText("Still not working after 2 tries.")).toBeVisible();
  expect(startup.posts).toEqual(["retry"]);

  startup.fix();
  await retry.click();
  await expect(page.getByText("4 decks", { exact: true })).toBeVisible();
});

test("a newer version's database asks for an update", async ({ page }) => {
  const startup = await failStartup(page, { kind: "newer", backupCount: 0, newestBackup: undefined });
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Update Ponder to open your data");
  await expect(page.getByRole("alert")).toContainText("This one (0.1.0) can’t read it, and hasn’t changed it.");
  await expect(page.getByRole("button", { name: "Show backups" })).toHaveCount(0);
  await page.getByRole("button", { name: "Get the latest version" }).click();
  await page.getByRole("button", { name: "Quit Ponder" }).click();
  await expect.poll(() => startup.posts).toEqual(['open {"target":"update"}', "quit"]);
});

test("the data folder, backups and log can be opened", async ({ page }) => {
  const startup = await failStartup(page, { kind: "storage" });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Ponder can’t use its data folder" })).toBeVisible();
  await expect(page.getByText("2 backups")).toBeVisible();
  for (const name of ["Show data folder", "Show backups", "Show log"]) await page.getByRole("button", { name }).click();
  await expect
    .poll(() => startup.posts)
    .toEqual(['open {"target":"database"}', 'open {"target":"backups"}', 'open {"target":"log"}']);

  await page.route("**/api/startup/open", (route) => route.fulfill({ status: 502, json: { error: "Couldn’t open that." } }));
  await page.getByRole("button", { name: "Show log" }).click();
  await expect(page.getByText("Couldn’t open that.")).toBeVisible();
});

test("diagnostics can be copied without the account name", async ({ page, context, browserName }) => {
  test.fixme(browserName === "webkit", "IXN-239: WebKit has no clipboard permission to grant");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await failStartup(page, {
    kind: "storage",
    message: "create support dir: mkdir /Users/testmage/Library/Application Support/ponder: file exists",
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Copy diagnostics" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain("Startup: failed (storage)");
  expect(copied).toContain("Error: create support dir: mkdir ~/Library/Application Support/ponder: file exists");
  expect(copied).not.toContain("testmage");
});

test("a slow startup keeps waiting without running startup again", async ({ page }) => {
  await page.clock.install();
  let ready = false;
  let retries = 0;
  await page.route("**/api/**", (route) => {
    if (route.request().url().endsWith("/api/startup/retry")) retries++;
    return ready ? route.fallback() : route.fulfill({ status: 503, json: { status: "starting", error: "backend is starting" } });
  });
  await page.goto("/decks");
  await expect(page.getByRole("heading", { name: "Starting Ponder…" })).toBeVisible();
  for (let i = 0; i < 130; i++) await page.clock.runFor(500);
  await expect(page.getByRole("heading", { name: "Ponder is still starting" })).toBeVisible();
  ready = true;
  await page.getByRole("button", { name: "Keep waiting" }).click();
  await page.clock.runFor(1000);
  await expect(page.getByText("4 decks", { exact: true })).toBeVisible();
  expect(retries).toBe(0);
});
