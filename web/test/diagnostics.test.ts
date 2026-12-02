import { expect, test } from "bun:test";

import { buildDiagnostics } from "../src/lib/diagnostics";
import type { RuntimeStatus } from "../src/lib/types";

const now = new Date("2026-12-02T12:00:00Z");

function status(overrides: Partial<RuntimeStatus> = {}): RuntimeStatus {
  return {
    version: "1.4.0",
    osVersion: "macOS 15.6.1",
    dbPath: "/Users/me/Library/Application Support/ponder/ponder.db",
    dbSizeBytes: 12 * 1024 * 1024,
    activeLogPath: "/Users/me/Library/Logs/Wizards Of The Coast/MTGA/Player.log",
    activeLogPathExists: true,
    detailedLogs: "enabled",
    appLogDir: "/Users/me/Library/Logs/Ponder",
    appLogPath: "/Users/me/Library/Logs/Ponder/ponder.log",
    appLogPathExists: true,
    liveRunning: true,
    liveStartedAt: "2026-12-02T11:00:00Z",
    liveLastTickAt: "2026-12-02T11:59:58Z",
    config: { logPath: "" },
    ...overrides,
  } as RuntimeStatus;
}

test("summarizes a healthy install", () => {
  expect(buildDiagnostics(status(), now)).toBe(
    [
      "Ponder diagnostics",
      "Generated: 2026-12-02T12:00:00.000Z",
      "App version: 1.4.0",
      "OS: macOS 15.6.1",
      "Tracking: running, since 2026-12-02T11:00:00Z, last check 2026-12-02T11:59:58Z",
      "Last error: none",
      "Arena log: ~/Library/Logs/Wizards Of The Coast/MTGA/Player.log (exists)",
      "Arena log source: default",
      "Detailed logs: enabled",
      "App log: ~/Library/Logs/Ponder/ponder.log (exists)",
      "Database: 12 MB",
      "",
    ].join("\n"),
  );
});

test("reports problems and missing pieces", () => {
  const text = buildDiagnostics(
    status({
      osVersion: undefined,
      liveRunning: false,
      lastError: "open Player.log: permission denied",
      activeLogPath: "/Volumes/Games/Player.log",
      activeLogPathExists: false,
      detailedLogs: undefined,
      appLogDir: undefined,
      appLogPath: undefined,
      appLogPathExists: undefined,
      dbSizeBytes: 0,
      config: { logPath: "/Volumes/Games/Player.log" } as RuntimeStatus["config"],
    }),
    now,
  );
  expect(text).toContain("OS: unknown\n");
  expect(text).toContain("Tracking: stopped\n");
  expect(text).toContain("Last error: open Player.log: permission denied\n");
  expect(text).toContain("Arena log: /Volumes/Games/Player.log (missing)\n");
  expect(text).toContain("Arena log source: custom path\n");
  expect(text).toContain("Detailed logs: unknown\n");
  expect(text).toContain("App log: not written by this build\n");
  expect(text).toContain("Database: not created yet\n");
});

test("carries no match data", () => {
  const text = buildDiagnostics(
    status({
      lastImport: {
        kind: "import",
        files: ["/Users/me/Library/Logs/Wizards Of The Coast/MTGA/Player.log"],
        matchesUpserted: 42,
        decksUpserted: 3,
      } as RuntimeStatus["lastImport"],
    }),
    now,
  );
  expect(text).not.toContain("42");
  expect(text).not.toMatch(/match|deck/i);
  expect(text).not.toContain("/Users/me");
});
