import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { distDir, production, repoDir, seedDir, serverBinary, webDir } from "./paths";

function run(command: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = "";
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.once("error", reject);
    child.once("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(" ")} failed:\n${output}`));
    });
  });
}

/**
 * Builds the real frontend and server, and seeds fresh fixture databases.
 * Output goes to e2e/.tmp, so web/dist and data/ponder.db are never touched.
 *
 * E2E_REUSE_BUILD=1 keeps the last frontend and server builds, for rerunning
 * while only specs change. Databases are always reseeded: their dates are
 * relative to now.
 */
export default async function globalSetup() {
  rmSync(seedDir, { recursive: true, force: true });
  mkdirSync(seedDir, { recursive: true });

  const steps = [run("go", ["run", "./web/e2e/seed", "-out", seedDir], repoDir)];
  if (!process.env.E2E_REUSE_BUILD || !existsSync(distDir) || !existsSync(serverBinary)) {
    const vite = path.join(webDir, "node_modules/.bin/vite");
    steps.push(run(vite, ["build", "--outDir", distDir, "--emptyOutDir"], webDir));
    const tags = production ? ["-tags", "production"] : [];
    steps.push(run("go", ["build", ...tags, "-o", serverBinary, "./cmd/ponder"], repoDir));
  }
  await Promise.all(steps);
}
