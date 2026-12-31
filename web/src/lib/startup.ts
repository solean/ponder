/** What the desktop app reports when startup fails; see internal/api/startup.go. */
export type StartupFailureDetails = {
  kind: "newer" | "legacy" | "damaged" | "storage" | "full" | "busy" | "unknown";
  message: string;
  databasePath?: string;
  databaseExists: boolean;
  databaseSizeBytes: number;
  backupCount: number;
  newestBackup?: { name: string; modifiedAt: string; sizeBytes: number };
  appLogPath?: string;
  version: string;
  osVersion?: string;
};

/** What the startup screen can open; the app decides which path or page that is. */
export type StartupTarget = "database" | "backups" | "log" | "update";

/**
 * Startup failed, so waiting won't help. `failure` is set when the app itself
 * reported it, and startup can be run again.
 */
export class StartupError extends Error {
  constructor(message: string, readonly failure?: StartupFailureDetails) {
    super(message);
  }
}

/** Nothing has failed yet, but the backend isn't ready. Waiting longer may help. */
export class StartupTimeout extends Error {}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}

// Only readiness blocks the shell. Maintenance continues after health is OK.
// Bound both individual requests and the overall wait so an unavailable
// backend always leads to an actionable error rather than an endless loader.
export async function waitForBackend(
  url: string,
  signal: AbortSignal,
  { timeoutMs = 60_000, pollMs = 500 } = {},
): Promise<true> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const request = new AbortController();
    const abort = () => request.abort(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => request.abort(), Math.min(5_000, deadline - Date.now()));
    try {
      const response = await fetch(url, { signal: request.signal, cache: "no-store" });
      const body = await response.json() as { status?: string; error?: string; failure?: StartupFailureDetails };
      signal.throwIfAborted();
      if (response.ok && body.status === "ok") return true;
      if (response.status === 401 || response.status === 403) {
        throw new StartupError(
          `Ponder’s startup request was rejected (${response.status}): ${body.error || "access denied"}`,
        );
      }
      if (body.status === "failed") {
        throw new StartupError(body.error || "Ponder could not start. Restart the app and try again.", body.failure);
      }
      if (response.ok) {
        throw new StartupError("Ponder received an unexpected response. Restart the app and try again.");
      }
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof StartupError) throw error;
      // A dev server may briefly refuse connections or return non-JSON while
      // its backend starts. These failures are retryable within the deadline.
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
    await pause(Math.max(0, Math.min(pollMs, deadline - Date.now())), signal);
  }
  throw new StartupTimeout("Ponder is taking longer than expected to start.");
}
