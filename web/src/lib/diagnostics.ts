import { APP_NAME } from "./branding";
import { formatBytes } from "./format";
import type { StartupFailureDetails } from "./startup";
import type { RuntimeStatus } from "./types";

/**
 * Removes account and drive names from the paths in a message. The app log
 * follows the same rules; see internal/applog/redact.go.
 */
function redactPaths(text: string): string {
  return text
    .replace(/\/users\/([^/\s"'\\:;,)\]}>]+)/gi, (match, name: string) => (name.toLowerCase() === "shared" ? match : "~"))
    .replace(/\/volumes\/(?:[^/\n":]+(\/)|[^/\s"'\\:;,)\]}>]+)/gi, (_match, slash = "") => `/Volumes/<volume>${slash}`);
}

/**
 * Redacts a message that may name the Arena log. The folders in a custom path
 * can be private in themselves, so only the file name is kept.
 */
function redactMessage(text: string, customLogPath: string): string {
  const folder = customLogPath.slice(0, customLogPath.lastIndexOf("/") + 1);
  return redactPaths(folder.length > 1 ? text.split(folder).join("<custom folder>/") : text);
}

function trackingLine(status: RuntimeStatus): string {
  if (!status.liveRunning) return "stopped";
  const parts = ["running"];
  if (status.liveStartedAt) parts.push(`since ${status.liveStartedAt}`);
  if (status.liveLastTickAt) parts.push(`last check ${status.liveLastTickAt}`);
  return parts.join(", ");
}

/**
 * A short plain-text summary for bug reports. It carries versions, tracking
 * state, file locations and sizes, never match data. Paths are redacted because
 * the summary is meant for a public issue.
 */
export function buildDiagnostics(status: RuntimeStatus, now: Date = new Date()): string {
  const customLogPath = status.config?.logPath?.trim() ?? "";
  const redact = (text: string) => redactMessage(text, customLogPath);
  const fileLine = (path: string | undefined, exists: boolean | undefined) =>
    path ? `${redact(path)} (${exists ? "exists" : "missing"})` : "none";
  const lines = [
    `${APP_NAME} diagnostics`,
    `Generated: ${now.toISOString()}`,
    `App version: ${status.version || "unknown"}`,
    `OS: ${status.osVersion || "unknown"}`,
    `Tracking: ${trackingLine(status)}`,
    `Last error: ${redact(status.lastError?.trim() || "none")}`,
    `Arena log: ${fileLine(status.activeLogPath, status.activeLogPathExists)}`,
    `Arena log source: ${customLogPath ? "custom path" : "default"}`,
    `Detailed logs: ${status.detailedLogs ?? "unknown"}`,
    `App log: ${status.appLogPath ? fileLine(status.appLogPath, status.appLogPathExists) : "not written by this build"}`,
    `Database: ${status.dbSizeBytes > 0 ? formatBytes(status.dbSizeBytes) : "not created yet"}`,
  ];
  return `${lines.join("\n")}\n`;
}

/** The same summary for when Ponder can't start, so there is no runtime status to report. */
export function buildStartupDiagnostics(failure: StartupFailureDetails, now: Date = new Date()): string {
  const database = failure.databaseExists ? formatBytes(failure.databaseSizeBytes) : "not found";
  const lines = [
    `${APP_NAME} diagnostics`,
    `Generated: ${now.toISOString()}`,
    `App version: ${failure.version || "unknown"}`,
    `OS: ${failure.osVersion || "unknown"}`,
    `Startup: failed (${failure.kind})`,
    `Error: ${redactPaths(failure.message)}`,
    `Database: ${failure.databasePath ? `${redactPaths(failure.databasePath)} (${database})` : "unknown location"}`,
    `Backups: ${failure.newestBackup ? `${failure.backupCount}, newest ${failure.newestBackup.modifiedAt}` : "none found"}`,
    `App log: ${failure.appLogPath ? redactPaths(failure.appLogPath) : "not written by this build"}`,
  ];
  return `${lines.join("\n")}\n`;
}
