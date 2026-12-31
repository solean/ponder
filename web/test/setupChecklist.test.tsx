import { expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom";

import { SetupChecklist } from "../src/components/SetupChecklist";
import { currentSetupStep, setupSteps } from "../src/lib/setupChecklist";
import type { ArenaStatus, AutostartStatus, RuntimeStatus } from "../src/lib/types";

function status(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    activeLogPath: "/Users/me/Library/Logs/Wizards Of The Coast/MTGA/Player.log",
    activeLogPathExists: true,
    detailedLogs: "enabled",
    liveRunning: true,
    config: { logPath: "" },
    ...overrides,
  } as RuntimeStatus;
}

const installed: ArenaStatus = { installed: true, appPath: "/Applications/MTGA.app", running: false, canLaunch: true };

function states(runtime?: RuntimeStatus, arena?: ArenaStatus) {
  return setupSteps(runtime, arena).map((step) => step.state);
}

test("a working setup is all done", () => {
  expect(states(status(), installed)).toEqual(["done", "done", "done", "done"]);
  expect(currentSetupStep(setupSteps(status(), installed))).toBeUndefined();
});

test("missing Arena blocks the log and Detailed Logs steps", () => {
  const steps = setupSteps(
    status({ activeLogPathExists: false, detailedLogs: undefined }),
    { installed: false, canLaunch: false },
  );
  expect(steps.map((step) => step.state)).toEqual(["action", "waiting", "waiting", "done"]);
  expect(steps[0].actions?.[0]).toMatchObject({ kind: "link", label: "Get MTG Arena" });
  expect(currentSetupStep(steps)?.id).toBe("arena");
});

test("Detailed Logs links to how to turn it on while waiting for a log", () => {
  const step = setupSteps(status({ activeLogPathExists: false, detailedLogs: undefined }), installed)[2];
  expect(step.state).toBe("waiting");
  expect(step.help?.label).toBe("How to turn on Detailed Logs");
  expect(step.help?.href).toContain("mtgarena-support.wizards.com");
});

test("a log on disk counts as Arena being installed", () => {
  expect(setupSteps(status(), { installed: false, canLaunch: false })[0].state).toBe("done");
});

test("an installed Arena with no log offers to open it", () => {
  const log = setupSteps(status({ activeLogPathExists: false, detailedLogs: undefined }), installed)[1];
  expect(log.state).toBe("action");
  expect(log.actions).toEqual([{ kind: "launchArena", label: "Open Arena" }]);
});

test("a running Arena with no log points at the log setting", () => {
  const log = setupSteps(status({ activeLogPathExists: false, detailedLogs: undefined }), { ...installed, running: true })[1];
  expect(log.actions?.[0]).toMatchObject({ kind: "settings", section: "settings-tracking" });
});

test("a missing custom log path says to fix it in Settings", () => {
  const log = setupSteps(status({ activeLogPath: "/tmp/x.log", activeLogPathExists: false, config: { logPath: "/tmp/x.log" } as RuntimeStatus["config"] }), installed)[1];
  expect(log.summary).toContain("/tmp/x.log");
  expect(log.actions?.[0]).toMatchObject({ kind: "settings", label: "Fix log location" });
});

test("Detailed Logs off explains how to turn it on", () => {
  const step = setupSteps(status({ detailedLogs: "disabled" }), installed)[2];
  expect(step.state).toBe("action");
  expect(step.instructions?.join(" ")).toContain("Detailed Logs (Plugin Support)");
});

test("stopped or failing live tracking needs the user", () => {
  expect(setupSteps(status({ liveRunning: false }), installed)[3].actions?.[0].kind).toBe("startLive");
  const failing = setupSteps(status({ lastError: "log file is unreadable" }), installed)[3];
  expect(failing.state).toBe("action");
  expect(failing.summary).toBe("log file is unreadable");
});

test("no data yet means checking, not failure", () => {
  expect(states(undefined, undefined)).toEqual(["checking", "checking", "checking", "checking"]);
});

async function render(
  runtime: RuntimeStatus,
  arena: ArenaStatus,
  autostart: AutostartStatus = { supported: true, enabled: false },
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["runtime-status"], runtime);
  client.setQueryData(["arena-status"], arena);
  client.setQueryData(["autostart-status"], autostart);
  client.setQueryData(["overlay-settings"], { shortcut: "CmdOrCtrl+Shift+O" });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <StaticRouter location="/">
        <SetupChecklist />
      </StaticRouter>
    </QueryClientProvider>,
  );
}

test("checklist shows progress and the next thing to do", async () => {
  const html = await render(status({ detailedLogs: "disabled" }), installed);
  expect(html).toContain("Let’s get you tracking");
  expect(html).toContain('aria-valuenow="3"');
  expect(html).toContain('aria-current="step"');
  expect(html).toContain("Restart Arena.");
  expect(html).toContain("Launch at login");
});

test("launch at login says when it needs System Settings, and when it can't work", async () => {
  const note = "Turn on Ponder in System Settings.";
  const blocked = await render(status(), installed, { supported: true, enabled: false, requiresApproval: true, note });
  expect(blocked).toContain(note);
  const unsigned = await render(status(), installed, { supported: false, enabled: false });
  expect(unsigned).toContain("Works in release builds.");
});

test("checklist celebrates a finished setup", async () => {
  const html = await render(status(), installed);
  expect(html).toContain("You’re ready to play");
  expect(html).toContain("Waiting for your first match");
  expect(html).not.toContain('aria-current="step"');
});
