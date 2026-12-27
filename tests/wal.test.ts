import { spawn } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { openBus } from "../src/store.js";
import { makeTempDb } from "./helpers.js";

const workerPath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "wal-worker.js",
);

describe("SQLite WAL concurrent read/write safety", () => {
  it("opens the database in WAL mode", () => {
    const temp = makeTempDb();
    const bus = openBus(temp.dbPath);
    try {
      assert.equal(bus.journalMode().toLowerCase(), "wal");
    } finally {
      bus.close();
      temp.cleanup();
    }
  });

  it("lets concurrent processes write and read without lost updates", async () => {
    const temp = makeTempDb();
    const bootstrap = openBus(temp.dbPath);
    bootstrap.register({ name: "collector", kind: "test" });
    bootstrap.close();

    const workers = 4;
    const writesPerWorker = 40;

    try {
      await Promise.all(
        Array.from({ length: workers }, (_, index) =>
          runWorker(temp.dbPath, String(index), writesPerWorker),
        ),
      );

      const bus = openBus(temp.dbPath);
      try {
        assert.equal(bus.journalMode().toLowerCase(), "wal");
        const state = bus.listState("wal");
        assert.equal(state.length, workers * writesPerWorker);

        const inbox = bus.inbox({
          agent: "collector",
          status: "all",
          project: "wal",
        });
        assert.equal(inbox.length, workers * writesPerWorker);

        const agents = bus.listAgents().map((agent) => agent.name);
        for (let i = 0; i < workers; i += 1) {
          assert.ok(agents.includes(`worker-${i}`));
          for (let n = 0; n < writesPerWorker; n += 1) {
            const record = bus.getState("wal", `w${i}-${n}`);
            assert.equal(record?.value, `value-${i}-${n}`);
          }
        }
      } finally {
        bus.close();
      }
    } finally {
      temp.cleanup();
    }
  });
});

function runWorker(dbPath: string, workerId: string, count: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [workerPath, dbPath, workerId, String(count)],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`wal worker ${workerId} exited ${code}: ${stderr}`));
    });
  });
}
