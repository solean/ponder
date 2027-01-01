import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { distDir, fakeCliDir, seedDir, serverBinary } from "./paths";

/** Which seeded database a test starts from; see e2e/seed. */
export type Scenario = "empty" | "base" | "live-match" | "live-draft";

export type PonderServer = {
  baseURL: string;
  /** Stands in for the user's home folder: config, logs and login items land here. */
  home: string;
  supportDir: string;
  /** Where Arena would write Player.log. */
  arenaLogPath: string;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
};

export type ServerOptions = {
  scenario: Scenario;
  config?: Record<string, unknown>;
  /** Raw config.json contents, for testing files that don't parse. */
  rawConfig?: string;
  arenaLog?: string;
};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() => (address && typeof address === "object" ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/**
 * Starts a Ponder server on its own copy of a seeded database. HOME, SHELL,
 * PATH and the proxy are all redirected, so it can't read the developer's
 * Arena logs or settings, run their AI tools, or reach the internet.
 */
export async function startServer(options: ServerOptions): Promise<PonderServer> {
  const home = mkdtempSync(path.join(tmpdir(), "ponder-e2e-"));
  const supportDir = path.join(home, "Library/Application Support/ponder");
  const logDir = path.join(home, "Library/Logs/Wizards Of The Coast/MTGA");
  const arenaLogPath = path.join(logDir, "Player.log");
  const dbPath = path.join(supportDir, "ponder.db");
  mkdirSync(supportDir, { recursive: true });
  mkdirSync(logDir, { recursive: true });
  copyFileSync(path.join(seedDir, `${options.scenario}.db`), dbPath);
  const config = { autoStartLive: false, autoCheckUpdates: false, pollIntervalSeconds: 1, ...options.config };
  writeFileSync(path.join(supportDir, "config.json"), options.rawConfig ?? JSON.stringify(config));
  if (options.arenaLog != null) writeFileSync(arenaLogPath, options.arenaLog);

  const port = await freePort();
  const baseURL = `http://127.0.0.1:${port}`;
  let child: ChildProcess | undefined;
  let output = "";

  const start = async () => {
    const proc = spawn(serverBinary, ["serve", "-db", dbPath, "-addr", `127.0.0.1:${port}`, "-web-dist", distDir], {
      cwd: home,
      env: {
        HOME: home,
        // Linux keeps settings elsewhere by default.
        XDG_CONFIG_HOME: path.dirname(supportDir),
        TMPDIR: tmpdir(),
        PATH: `${fakeCliDir}:/usr/bin:/bin`,
        SHELL: path.join(fakeCliDir, "login-shell"),
        E2E_BIN_DIR: fakeCliDir,
        // Nothing listens on port 1, so outbound requests fail at once.
        HTTP_PROXY: "http://127.0.0.1:1",
        HTTPS_PROXY: "http://127.0.0.1:1",
        NO_PROXY: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = proc;
    proc.stdout.on("data", (chunk) => (output += chunk));
    proc.stderr.on("data", (chunk) => (output += chunk));

    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      if (proc.exitCode != null) break;
      const healthy = await fetch(`${baseURL}/api/health`).then((res) => res.ok, () => false);
      if (healthy) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Ponder server did not start:\n${output}`);
  };

  const kill = async () => {
    const proc = child;
    child = undefined;
    if (!proc || proc.exitCode != null) return;
    const exited = new Promise((resolve) => proc.once("exit", resolve));
    proc.kill("SIGTERM");
    const timer = setTimeout(() => proc.kill("SIGKILL"), 5_000);
    await exited;
    clearTimeout(timer);
  };

  await start();
  return {
    baseURL,
    home,
    supportDir,
    arenaLogPath,
    stop: async () => {
      await kill();
      rmSync(home, { recursive: true, force: true });
    },
    restart: async () => {
      await kill();
      await start();
    },
  };
}
