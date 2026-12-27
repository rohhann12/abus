import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { AckResult, MessageRecord, StateRecord, ThreadResult } from "../src/types.js";
import { readdirSync } from "node:fs";
import path from "node:path";
import { makeTempDb, parseJsonOutput, runCli } from "./helpers.js";

describe("CLI smoke tests", () => {
  it("supports register, state, send, inbox, ack, thread, status, and agents-md", () => {
    const temp = makeTempDb();
    try {
      const grok = parseJsonOutput<{ name: string; kind: string }>(
        runCli(
          [
            "register",
            "grok-bot",
            "--kind",
            "grok",
            "--workspace",
            "/tmp/demo",
            "--capabilities",
            "plan,design",
            "--json",
          ],
          temp.dbPath,
        ),
      );
      assert.equal(grok.name, "grok-bot");
      assert.equal(grok.kind, "grok");

      parseJsonOutput(
        runCli(
          ["register", "capy", "--kind", "capy", "--capabilities", "implement,test", "--json"],
          temp.dbPath,
        ),
      );

      const written = parseJsonOutput<StateRecord>(
        runCli(
          ["state", "set", "demo", "goal", "Ship login", "--by", "grok-bot", "--json"],
          temp.dbPath,
        ),
      );
      assert.equal(written.value, "Ship login");

      const got = parseJsonOutput<StateRecord>(
        runCli(["state", "get", "demo", "goal", "--json"], temp.dbPath),
      );
      assert.equal(got.value, "Ship login");

      const listed = parseJsonOutput<{ project: string; entries: StateRecord[] }>(
        runCli(["state", "get", "demo", "--json"], temp.dbPath),
      );
      assert.equal(listed.entries.length, 1);

      const sent = parseJsonOutput<MessageRecord>(
        runCli(
          [
            "send",
            "--from",
            "grok-bot",
            "--to",
            "capy",
            "--project",
            "demo",
            "--type",
            "handoff",
            "--subject",
            "Implement login",
            "--body",
            "Follow the shared UI rules.",
            "--artifact",
            "docs/login.md",
            "--json",
          ],
          temp.dbPath,
        ),
      );
      assert.equal(sent.status, "pending");
      assert.deepEqual(sent.artifacts, ["docs/login.md"]);

      const inbox = parseJsonOutput<MessageRecord[]>(
        runCli(["inbox", "capy", "--status", "pending", "--json"], temp.dbPath),
      );
      assert.equal(inbox.length, 1);
      assert.equal(inbox[0]?.id, sent.id);

      const drops = readdirSync(path.join(temp.dir, "inbox", "capy"));
      assert.equal(drops.some((name) => name.includes(sent.id)), true);

      const claimed = parseJsonOutput<AckResult>(
        runCli(
          ["ack", sent.id, "--status", "claimed", "--by", "capy", "--json"],
          temp.dbPath,
        ),
      );
      assert.equal(claimed.message.status, "claimed");

      const done = parseJsonOutput<AckResult>(
        runCli(
          [
            "ack",
            sent.id,
            "--status",
            "done",
            "--reply",
            "Implemented on feat/login",
            "--by",
            "capy",
            "--json",
          ],
          temp.dbPath,
        ),
      );
      assert.equal(done.message.status, "done");
      assert.ok(done.reply);
      const remaining = readdirSync(path.join(temp.dir, "inbox", "capy"));
      assert.equal(remaining.some((name) => name.includes(sent.id)), false);
      const archived = readdirSync(path.join(temp.dir, "done"));
      assert.equal(archived.some((name) => name.includes(sent.id)), true);

      const thread = parseJsonOutput<ThreadResult>(
        runCli(["thread", sent.thread_id, "--json"], temp.dbPath),
      );
      assert.equal(thread.messages.length, 2);

      const status = parseJsonOutput<{
        counts: { agents: number };
        journal_mode: string;
      }>(runCli(["status", "--json"], temp.dbPath));
      assert.equal(status.counts.agents >= 2, true);
      assert.equal(status.journal_mode.toLowerCase(), "wal");

      const md = runCli(["agents-md", "--project", "demo"], temp.dbPath);
      assert.equal(md.status, 0);
      assert.match(md.stdout, /abus inbox/);
      assert.match(md.stdout, /abus state get demo/);

      const humanInbox = runCli(["inbox", "grok-bot"], temp.dbPath);
      assert.equal(humanInbox.status, 0);
      assert.match(humanInbox.stdout, /Implemented on feat\/login/);
    } finally {
      temp.cleanup();
    }
  });

  it("returns JSON errors for missing state keys", () => {
    const temp = makeTempDb();
    try {
      const result = runCli(["state", "get", "demo", "missing", "--json"], temp.dbPath);
      assert.equal(result.status, 1);
      const payload = JSON.parse(result.stdout) as { ok: boolean; error: string };
      assert.equal(payload.ok, false);
      assert.match(payload.error, /not found/);
    } finally {
      temp.cleanup();
    }
  });
});
