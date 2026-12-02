import { APP_NAME } from "./branding";
import { formatBytes, shortenHomePath } from "./format";
import type { RuntimeStatus } from "./types";

function fileLine(path: string | undefined, exists: boolean | undefined): string {
  if (!path) return "none";
  return `${shortenHomePath(path)} (${exists ? "exists" : "missing"})`;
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
 * state, file locations and sizes, never match data. Home folders are shortened
 * to "~" so the summary doesn't carry the user's account name.
 */
export function buildDiagnostics(status: RuntimeStatus, now: Date = new Date()): string {
  const lines = [
    `${APP_NAME} diagnostics`,
    `Generated: ${now.toISOString()}`,
    `App version: ${status.version || "unknown"}`,
    `OS: ${status.osVersion || "unknown"}`,
    `Tracking: ${trackingLine(status)}`,
    `Last error: ${status.lastError?.trim() || "none"}`,
    `Arena log: ${fileLine(status.activeLogPath, status.activeLogPathExists)}`,
    `Arena log source: ${status.config?.logPath?.trim() ? "custom path" : "default"}`,
    `Detailed logs: ${status.detailedLogs ?? "unknown"}`,
    `App log: ${status.appLogPath ? fileLine(status.appLogPath, status.appLogPathExists) : "not written by this build"}`,
    `Database: ${status.dbSizeBytes > 0 ? formatBytes(status.dbSizeBytes) : "not created yet"}`,
  ];
  return `${lines.join("\n")}\n`;
}
