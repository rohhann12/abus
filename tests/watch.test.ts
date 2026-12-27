import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { spawnSync } from "node:child_process";
import { AgentBus } from "../src/store.js";
import {
  DEFAULT_WAKE_OPTIONS,
  loadWakeTargets,
  saveWakeTarget,
  wakeConfigPath,
  wakeOnce,
} from "../src/watch.js";
import { cliPath, makeTempDb, runCli, stringEnv } from "./helpers.js";

async function receiver(status: number) {
  const calls: { headers: Record<string, unknown>; body: any }[] = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      calls.push({ headers: req.headers, body: JSON.parse(raw) });
      res.statusCode = status;
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    calls,
    url: `http://127.0.0.1:${port}/hook`,
    close: () => new Promise((r) => server.close(r)),
  };
}

const send = (bus: AgentBus, from: string, to: string) =>
  bus.send({ from_agent: from, to_agent: to, project: "demo", type: "handoff", subject: "hi", body: "private body" });

describe("watch", () => {
  it("wakes each agent once per batch and keeps bodies local", async () => {
    const temp = makeTempDb();
    const bus = new AgentBus(temp.dbPath);
    const capy = await receiver(202);
    const grok = await receiver(200);
    try {
      const config = wakeConfigPath(temp.dbPath);
      saveWakeTarget(config, "capy", { kind: "capy", url: capy.url });
      saveWakeTarget(config, "grok-bot", { kind: "grok-bot", url: grok.url, key: "Bearer k1" });
      assert.equal(statSync(config).mode & 0o777, 0o600);
      const targets = loadWakeTargets(config);

      const first = send(bus, "grok-bot", "capy");
      send(bus, "grok", "capy");
      const events = await wakeOnce(bus, targets);
      assert.deepEqual(events, [{ agent: "capy", result: "woken", count: 2 }]);
      assert.equal(capy.calls.length, 1);
      assert.ok(capy.calls[0]!.headers["idempotency-key"]);
      assert.equal(capy.calls[0]!.headers.authorization, undefined);
      assert.ok(!JSON.stringify(capy.calls[0]!.body).includes("private body"));

      assert.deepEqual(await wakeOnce(bus, targets), []);

      bus.ack({ message_id: first.id, status: "done", by: "capy", reply: "ok" });
      assert.equal(bus.inbox({ agent: "grok" }).length, 1);
      assert.deepEqual(await wakeOnce(bus, targets), [{ agent: "grok", result: "woken", count: 1 }]);
      assert.equal(grok.calls[0]!.headers.authorization, "Bearer k1");

      send(bus, "grok", "capy");
      const [held] = await wakeOnce(bus, targets);
      assert.equal(held?.result, "waiting");
      const [later] = await wakeOnce(bus, targets, { ...DEFAULT_WAKE_OPTIONS, cooldownMs: 0 });
      assert.equal(later?.result, "woken");
    } finally {
      bus.close();
      temp.cleanup();
      await capy.close();
      await grok.close();
    }
  });

  it("retries failed wakes and skips reply loops", async () => {
    const temp = makeTempDb();
    const bus = new AgentBus(temp.dbPath);
    const bad = await receiver(500);
    try {
      const config = wakeConfigPath(temp.dbPath);
      saveWakeTarget(config, "capy", { kind: "capy", url: bad.url });
      const targets = loadWakeTargets(config);
      const msg = send(bus, "grok", "capy");
      assert.equal((await wakeOnce(bus, targets))[0]?.detail, "HTTP 500");
      assert.equal(bus.unwoken("capy").length, 1);

      const reply = bus.ack({ message_id: msg.id, status: "done", reply: "a" }).reply!;
      bus.ack({ message_id: reply.id, status: "done", reply: "b" });
      assert.equal((await wakeOnce(bus, targets))[0]?.result, "skipped");
      assert.equal(bus.unwoken("capy").length, 0);
    } finally {
      bus.close();
      temp.cleanup();
      await bad.close();
    }
  });

  it("stores secrets privately and never prints them", () => {
    const temp = makeTempDb();
    try {
      assert.equal(runCli(["watch", "--check"], temp.dbPath).status, 1);
      const set = spawnSync(process.execPath, [cliPath, "wake", "set", "grok", "--kind", "grok-bot"], {
        encoding: "utf8",
        input: "https://example.com/hook/s3cret\nk3y\n",
        env: stringEnv({ ABUS_DB_PATH: temp.dbPath }),
      });
      assert.equal(set.status, 0, set.stderr);
      const listed = runCli(["wake", "list"], temp.dbPath);
      assert.match(listed.stdout, /grok\tgrok-bot\texample\.com/);
      assert.doesNotMatch(set.stdout + listed.stdout, /s3cret|k3y/);
      assert.equal(runCli(["watch", "--check"], temp.dbPath).status, 0);

      chmodSync(wakeConfigPath(temp.dbPath), 0o644);
      assert.equal(runCli(["watch", "--check"], temp.dbPath).status, 1);
    } finally {
      temp.cleanup();
    }
  });
});
