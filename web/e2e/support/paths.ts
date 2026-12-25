import path from "node:path";
import { fileURLToPath } from "node:url";

export const e2eDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const webDir = path.dirname(e2eDir);
export const repoDir = path.dirname(webDir);
export const tmpDir = path.join(e2eDir, ".tmp");
export const distDir = path.join(tmpDir, "dist");
export const seedDir = path.join(tmpDir, "seed");
export const fakeCliDir = path.join(e2eDir, "fake-cli");
export const serverBinary = path.join(tmpDir, "ponder");
