import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const cliPath = path.join(repoRoot, "dist", "cli.js");

export function makeTempDb(): { dir: string; dbPath: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "abus-"));
  const dbPath = path.join(dir, "bus.db");
  return {
    dir,
    dbPath,
    cleanup: () => {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export function runCli(
  args: string[],
  dbPath: string,
): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      ABUS_DB_PATH: dbPath,
    },
  });
}

export function parseJsonOutput<T>(result: SpawnSyncReturns<string>): T {
  if (result.status !== 0) {
    throw new Error(
      `CLI failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return JSON.parse(result.stdout) as T;
}

export function stringEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      env[key] = value;
    }
  }
  return { ...env, ...extra };
}
