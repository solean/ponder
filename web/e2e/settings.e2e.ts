import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "./support/test";
import type { PonderServer } from "./support/server";
import { logHeader, matchWon } from "./support/arenaLog";
import { choose, combobox } from "./support/ui";

const schemeNames = ["Magic", "Bamboo", "Steel", "Island", "Charcoal", "Verdigris", "Solarized", "Tokyo"];
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const savedConfig = (server: PonderServer) =>
  JSON.parse(readFileSync(path.join(server.supportDir, "config.json"), "utf8")) as Record<string, unknown>;

test.beforeEach(async ({ page }) => {
  await page.goto("/settings");
  await expect(page.getByText("All changes saved")).toBeVisible();
});

test("the section list scrolls to each section", async ({ page }) => {
  const nav = page.getByRole("navigation", { name: "Settings sections" });
  await expect(section(page, "Appearance")).not.toBeInViewport();
  await nav.getByRole("button", { name: "Appearance" }).click();
  await expect(section(page, "Appearance")).toBeInViewport();
  await expect(nav.getByRole("button", { name: "Appearance" })).toHaveAttribute("aria-current", "true");
});

test.describe("persistence", () => {
  // Requests fail while the server restarts.
  test.use({ allowedErrors: /ERR_CONNECTION_(REFUSED|RESET)|ERR_EMPTY_RESPONSE/ });

  test("changes are saved to disk and outlive a restart", async ({ page, server }) => {
    const autoStart = page.getByRole("switch", { name: "Start tracking when Ponder opens" });
    await expect(autoStart).not.toBeChecked();
    await autoStart.click();
    await choose(page, "Player group", /Top/);
    await expect.poll(() => savedConfig(server)).toMatchObject({ autoStartLive: true, seventeenLandsUserGroup: "top" });

    await server.restart();
    await page.reload();
    await expect(autoStart).toBeChecked();
    await expect(combobox(page, "Player group")).toContainText("Top players");
    await expect(page.getByRole("button", { name: "Stop tracking" })).toBeVisible();
  });
});

test.describe("tracking", () => {
  test("starts and stops", async ({ page }) => {
    await page.getByRole("button", { name: "Start tracking" }).click();
    await expect(section(page, "Tracking").getByText("Waiting for MTGA log")).toBeVisible();
    await expect(page.getByRole("button", { name: "Check now" }).first()).toBeDisabled();
    await page.getByRole("button", { name: "Stop tracking" }).click();
    await expect(section(page, "Tracking").getByText("Tracking is stopped")).toBeVisible();
  });

  test("a custom log path is saved, and can be reset", async ({ page, server }) => {
    await page.getByRole("button", { name: "Change…" }).click();
    const input = page.getByRole("textbox", { name: "Custom log file path" });
    const custom = path.join(server.home, "Elsewhere.log");
    await input.fill(custom);
    await input.press("Enter");
    await expect.poll(() => savedConfig(server).logPath).toBe(custom);
    await expect(section(page, "Tracking").getByText("Custom", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Use default" }).click();
    await expect.poll(() => savedConfig(server).logPath ?? "").toBe("");
  });

  test("the account picker limits every page to one account", async ({ page }) => {
    await choose(page, "Arena account", /Altmage/);
    await expect(page.getByText("All changes saved")).toBeVisible();
    await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Matches" }).click();
    await expect(page.getByText("1 match • 1-0 (100%)", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: /Foxglove/ })).toBeVisible();
  });
});

test.describe("one-off log check", () => {
  test.use({ serverOptions: { arenaLog: logHeader() + matchWon("import-1", "Thistledown") } });

  test("imports matches from the log, once", async ({ page }) => {
    const check = section(page, "Tracking").getByRole("button", { name: "Check now" });
    await page.getByText("Advanced", { exact: true }).click();
    await expect(page.getByText("No manual checks yet.")).toBeVisible();
    await check.click();
    await expect(page.getByText(/Last checked/)).toBeVisible();
    await check.click();
    await expect(check).toBeEnabled();
    await page.goto("/matches");
    await expect(page.getByText("15 matches • 10-5 (67%)")).toBeVisible();
    await expect(page.getByRole("link", { name: /Thistledown win/ })).toHaveCount(1);
  });
});

test.describe("overlay", () => {
  test("hidden panels leave the preview, and Reset can be undone", async ({ page }) => {
    const overlay = section(page, "Overlay");
    const mana = overlay.getByRole("switch", { name: "Mana summary" });
    await expect(overlay.getByRole("complementary", { name: "Your mana" })).toBeVisible();
    await mana.click();
    await expect(overlay.getByRole("complementary", { name: "Your mana" })).toHaveCount(0);
    await overlay.getByRole("radio", { name: "Large" }).click();
    await page.reload();
    await expect(mana).not.toBeChecked();
    await expect(overlay.getByRole("radio", { name: "Large" })).toBeChecked();
    await overlay.getByRole("button", { name: "Reset to defaults" }).click();
    await expect(mana).toBeChecked();
    await overlay.getByRole("button", { name: "Undo reset" }).click();
    await expect(mana).not.toBeChecked();
    await expect(overlay.getByRole("radio", { name: "Large" })).toBeChecked();
  });

  test("records a new shortcut, and needs a modifier", async ({ page }) => {
    const overlay = section(page, "Overlay");
    await overlay.getByRole("button", { name: /^Change shortcut/ }).click();
    await page.keyboard.press("j");
    await expect(overlay.getByText("Add a modifier key…")).toBeVisible();
    await page.keyboard.press("Alt+Shift+j");
    await expect(overlay.getByRole("button", { name: "Change shortcut, currently Alt Shift J" })).toBeVisible();
    await page.reload();
    await expect(overlay.getByRole("button", { name: "Change shortcut, currently Alt Shift J" })).toBeVisible();
  });

  test("records and cancels a shortcut when clicks don't focus buttons, as in WebKit", async ({ page }) => {
    // The desktop app runs in WebKit, where pressing the mouse on a button
    // moves focus to the page instead.
    await page.addInitScript(() =>
      window.addEventListener("mousedown", (event) => {
        if (event.defaultPrevented || !(event.target as Element).closest("button")) return;
        event.preventDefault();
        (document.activeElement as HTMLElement).blur();
      }),
    );
    await page.reload();
    const overlay = section(page, "Overlay");
    const idle = overlay.getByRole("button", { name: /^Change shortcut/ });
    const recording = overlay.getByRole("button", { name: /^Press a new shortcut/ });

    await idle.click();
    await expect(recording).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(idle).toBeVisible();

    await idle.click();
    // Near the right edge, which stays put when the label changes width.
    const box = (await recording.boundingBox())!;
    await page.mouse.click(box.x + box.width - 4, box.y + box.height / 2);
    await expect(idle).toBeVisible();

    await idle.click();
    await overlay.getByText("Live preview").click();
    await expect(idle).toBeVisible();

    await idle.click();
    await page.keyboard.press("Alt+Shift+j");
    await expect(overlay.getByRole("button", { name: "Change shortcut, currently Alt Shift J" })).toBeVisible();
  });

  test("the opacity slider saves when released", async ({ page }) => {
    const slider = section(page, "Overlay").getByRole("slider", { name: "Background opacity" });
    await slider.focus();
    await slider.press("ArrowLeft");
    await expect(slider).toHaveValue("85");
    await expect(page.getByText("Release slider to save")).toHaveCount(0);
    await page.reload();
    await expect(slider).toHaveValue("85");
  });
});

test.describe("AI", { tag: "@developer" }, () => {
  test("shows which providers are ready and remembers the model", async ({ page }) => {
    const ai = section(page, "AI");
    await expect(ai.getByRole("radio", { name: /^Claude Code/ })).toContainText("Ready");
    await expect(ai.getByRole("radio", { name: /^OpenAI/ })).toContainText("CLI error");
    await choose(ai, "Model", "Sonnet");
    await expect(page.getByText("All changes saved")).toBeVisible();
    await page.reload();
    await expect(combobox(ai, "Model")).toContainText("Sonnet");
  });

  test("a provider that isn't ready turns generation off", async ({ page }) => {
    await section(page, "AI").getByRole("radio", { name: /^OpenAI/ }).click();
    await expect(page.getByText(/AI generation stays off until the selected provider is ready/)).toBeVisible();
    await expect(page.getByText("All changes saved")).toBeVisible();
    await page.goto("/matches/12");
    await page.getByRole("tab", { name: "AI review" }).click();
    await expect(page.getByRole("button", { name: "Review game" })).toBeDisabled();
  });
});

test.describe("diagnostics", () => {
  // A folder can't be tracked, so startup fails with an error that names it.
  test.use({ serverOptions: { config: { autoStartLive: true, logPath: "/usr/share" } } });

  test("leave out a custom log folder that Settings still shows", async ({ page, context, browserName }) => {
    test.fixme(browserName === "webkit", "IXN-239: WebKit has no clipboard permission to grant");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await expect(page.getByLabel("Tracking", { exact: true }).getByText("log path is a directory: /usr/share")).toBeVisible();
    await page.getByRole("button", { name: "Copy diagnostics" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toContain("Last error: log path is a directory: <custom folder>/share\n");
    expect(copied).toContain("Arena log: <custom folder>/share (");
    expect(copied).not.toContain("/usr");
  });
});

test("appearance changes at once and is remembered", async ({ page }) => {
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-scheme", "ember");
  const appearance = section(page, "Appearance");
  const schemes = appearance.getByRole("radiogroup", { name: "Colour scheme" });
  await expect(schemes.getByRole("radio")).toHaveText(schemeNames);
  await appearance.getByRole("radio", { name: "Light" }).click();
  await appearance.getByRole("radio", { name: "Bamboo" }).click();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-scheme", "bamboo");
  await page.reload();
  await expect(root).toHaveAttribute("data-scheme", "bamboo");
  await appearance.getByRole("radio", { name: "System" }).click();
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
});

test.describe("opening at login", () => {
  const atLogin = (page: Page) => page.getByRole("switch", { name: "Open Ponder at login" });
  const hidden = (page: Page) => page.getByRole("switch", { name: "Start hidden in the menu bar" });
  const off = { supported: true, enabled: false };
  const on = { supported: true, enabled: true };

  /** Stands in for macOS, which only gives signed app bundles a login item. */
  async function stubLoginItem(page: Page, change: (enabled: boolean) => object | null) {
    const macOS = { status: off as object };
    await page.route("**/api/runtime/autostart", async (route) => {
      if (route.request().method() === "POST") {
        const next = change((route.request().postDataJSON() as { enabled: boolean }).enabled);
        if (!next) return route.fulfill({ status: 500, json: { error: "add login item: not permitted" } });
        macOS.status = next;
      }
      return route.fulfill({ json: macOS.status });
    });
    await page.reload();
    await expect(atLogin(page)).toBeEnabled();
    return macOS;
  }

  test("isn't offered by a build that can't hold a login item", async ({ page }) => {
    await expect(page.getByText("Not available in this build. It works in release builds.")).toBeVisible();
    await expect(atLogin(page)).toBeDisabled();
    await expect(hidden(page)).toBeDisabled();
  });

  test("turns on and off, and unlocks starting hidden", async ({ page }) => {
    await stubLoginItem(page, (enabled) => (enabled ? on : off));
    await expect(hidden(page)).toBeDisabled();
    await atLogin(page).click();
    await expect(atLogin(page)).toBeChecked();
    await expect(hidden(page)).toBeEnabled();
    await atLogin(page).click();
    await expect(atLogin(page)).not.toBeChecked();
    await expect(hidden(page)).toBeDisabled();
  });

  test("follows changes made in System Settings", async ({ page }) => {
    const note = "Turn on Ponder in System Settings → General → Login Items.";
    const blocked = { ...off, requiresApproval: true, note };
    const macOS = await stubLoginItem(page, () => blocked);
    await atLogin(page).click();
    await expect(page.getByText(note)).toBeVisible();
    await expect(atLogin(page)).not.toBeChecked();
    macOS.status = on;
    await expect(atLogin(page)).toBeChecked();
    await expect(page.getByText(note)).toBeHidden();
    macOS.status = blocked;
    await expect(atLogin(page)).not.toBeChecked();
  });

  test.describe("when macOS refuses", () => {
    test.use({ allowedErrors: /status of 500 .*\/api\/runtime\/autostart/ });

    test("the switch stays off and can be tried again", async ({ page }) => {
      let refuse = true;
      await stubLoginItem(page, (enabled) => (refuse ? null : enabled ? on : off));
      await atLogin(page).click();
      await expect(page.getByText("Couldn't save the open-at-login setting.")).toBeVisible();
      await expect(atLogin(page)).not.toBeChecked();
      refuse = false;
      await page.getByRole("button", { name: "Retry" }).click();
      await expect(atLogin(page)).toBeChecked();
      await expect(page.getByText("Couldn't save the open-at-login setting.")).toBeHidden();
    });
  });
});

test.describe("your data", () => {
  const exportScope = /account IDs from all Arena accounts/;

  test("discloses all accounts before downloading CSV and JSON with one account selected", async ({ page }) => {
    await choose(page, "Arena account", /Altmage/);
    await expect(page.getByText(/Showing Altmage/)).toBeVisible();
    const download = async () => {
      const link = page.getByRole("link", { name: "Download" });
      await expect(page.getByText(exportScope)).toBeVisible();
      await expect(link).toHaveAccessibleDescription(exportScope);
      const event = page.waitForEvent("download");
      await link.click();
      const file = await event;
      return { name: file.suggestedFilename(), text: readFileSync(await file.path(), "utf8") };
    };
    const matches = await download();
    expect(matches.name).toMatch(/^Ponder .*\.csv$/);
    expect(matches.text.trim().split("\n")).toHaveLength(15); // Header and 14 matches.
    expect(matches.text).toContain("Moonbright");
    expect(matches.text).toContain("E2EMAINACCOUNT");
    expect(matches.text).toContain("E2EALTACCOUNT");

    await choose(page, "Export format", "JSON");
    const rows = JSON.parse((await download()).text);
    expect(rows).toHaveLength(14);
    expect(rows).toContainEqual(expect.objectContaining({ arena_account: "E2EMAINACCOUNT", opponent_name: "Moonbright" }));
    expect(rows).toContainEqual(expect.objectContaining({ arena_account: "E2EALTACCOUNT", opponent_name: "Foxglove" }));

    await choose(page, "Export$", /Draft/);
    const drafts = await download();
    expect(drafts.name).toMatch(/\.json$/);
    expect(JSON.parse(drafts.text)).toHaveLength(42 + 39); // One row per pick.
  });

  test("describes the account scope on the desktop Export button before opening the save dialog", async ({ page }) => {
    await page.route("**/api/runtime/status", async (route) => {
      const response = await route.fetch();
      const status = await response.json();
      await route.fulfill({ response, json: { ...status, capabilities: { ...status.capabilities, pickFile: true } } });
    });
    await page.reload();
    await choose(page, "Export$", "Economy");
    await expect(page.getByText(exportScope)).toBeVisible();
    await expect(page.getByRole("button", { name: "Export…", exact: true })).toHaveAccessibleDescription(exportScope);
  });

  test("deleting asks first, keeps a copy and empties the app", async ({ page, server }) => {
    await page.getByRole("button", { name: "Delete all data…" }).click();
    const confirm = page.getByRole("group", { name: "Delete all tracked data?" });
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);

    await page.getByRole("button", { name: "Delete all data…" }).click();
    await confirm.getByRole("button", { name: "Delete all data" }).click();
    await expect(page.getByText("Data deleted. A copy was saved to")).toBeVisible();
    expect(readdirSync(path.join(server.supportDir, "backups"))).toHaveLength(1);
    await page.goto("/matches");
    await expect(page.getByText("0 matches • 0-0 (-)")).toBeVisible();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Let.s get you tracking/ })).toBeVisible();
  });
});

for (const [name, dark, light] of [
  ["Verdigris", "#57e0cf", "#006c65"],
  ["Solarized", "#5db7ee", "#11659b"],
  ["Tokyo", "#7aa2f7", "#254ca9"],
]) {
  test(`${name} persists and uses the matching palette in both modes`, async ({ page }) => {
    const appearance = section(page, "Appearance");
    const scheme = appearance.getByRole("radiogroup", { name: "Colour scheme" });
    await scheme.getByRole("radio", { name, exact: true }).click();
    await page.reload();
    await expect(scheme.getByRole("radio", { name, exact: true })).toBeChecked();
    const accent = () => page.locator("html").evaluate(root => getComputedStyle(root).getPropertyValue("--accent").trim());
    await expect.poll(accent).toBe(dark);
    await appearance.getByRole("radio", { name: "Light", exact: true }).click();
    await expect.poll(accent).toBe(light);
  });
}

test("the macOS icon picker offers only light and dark icons for each scheme", async ({ page }) => {
  // The browser server has no native Dock. Simulate that capability and its saved selection.
  let appIcon = "blue";
  const status = await (await page.request.get("/api/runtime/status")).json();
  status.capabilities = { ...status.capabilities, appIcon: true };
  await page.route("**/api/runtime/{status,config}", async route => {
    if (route.request().method() === "POST") appIcon = route.request().postDataJSON().appIcon;
    status.config.appIcon = appIcon;
    await route.fulfill({ json: status });
  });
  await page.reload();
  const picker = page.getByRole("radiogroup", { name: "App icon" });
  await expect(picker.getByText("Classic")).toHaveCount(0);
  await expect(picker.getByRole("radio")).toHaveCount(schemeNames.length * 2);
  await expect(picker.locator("img")).toHaveCount(schemeNames.length * 2);
  await expect.poll(() => picker.locator("img").evaluateAll(images =>
    images.every(image => image instanceof HTMLImageElement && image.naturalWidth === 128))).toBe(true);
  for (const mode of ["Light", "Dark"]) {
    for (const scheme of schemeNames) {
      await expect(picker.getByRole("radio", { name: `${scheme} ${mode}` })).toBeVisible();
    }
  }
  await picker.getByRole("radio", { name: "Verdigris Dark" }).click();
  await expect.poll(() => appIcon).toBe("verdigris-dark");
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(picker.getByRole("radio", { name: "Verdigris Dark" })).toBeChecked();
});

test.describe("Back after switching Arena accounts", () => {
  test.use({ allowedErrors: /status of 404 .*\/api\/(matches\/12|decks\/1|drafts\/1\/picks)/ });

  for (const [path, heading, list] of [
    ["/matches/12", "vs Moonbright", "matches"],
    ["/decks/1", "Cinder Aggro", "decks"],
    ["/drafts/1", "Premier Draft · Testlands Reborn", "drafts"],
  ]) {
    test(`drops the previous account's cached ${list}`, async ({ page }) => {
      await page.goto(path);
      const oldHeading = page.getByRole("heading", { name: heading });
      await expect(oldHeading).toBeVisible();
      await page.getByRole("navigation", { name: "Primary" }).getByRole("link", { name: "Settings" }).click();
      await choose(page, "Arena account", /Altmage/);
      await expect(page.getByText(/Showing Altmage/)).toBeVisible();

      // Hold the response to catch cached content even before the 404 arrives.
      const endpoint = `**/api${path}${list === "drafts" ? "/picks" : ""}`;
      let resume!: () => void;
      const gate = new Promise<void>((resolve) => { resume = resolve; });
      await page.route(endpoint, async (route) => {
        await gate;
        await route.continue();
      });
      const requested = page.waitForRequest(endpoint);
      await page.goBack();
      await requested;
      try {
        await expect(oldHeading).toHaveCount(0);
      } finally {
        resume();
      }
      await expect(page.getByRole("alert")).toContainText("isn’t available for this account");
      await page.getByRole("link", { name: `Back to ${list}` }).click();
      await expect(page).toHaveURL(`/${list}`);
    });
  }
});
