import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { openBus } from "../src/store.js";
import { makeTempDb } from "./helpers.js";

describe("Grok Bot <-> Capy round-trip handoff", () => {
  it("completes send -> inbox -> ack claimed -> ack done --reply -> thread", () => {
    const temp = makeTempDb();
    const bus = openBus(temp.dbPath);
    try {
      bus.register({
        name: "grok-bot",
        kind: "grok",
        capabilities: ["plan", "design"],
        workspace_path: "/tmp/demo",
      });
      bus.register({
        name: "capy",
        kind: "capy",
        capabilities: ["implement", "test"],
        workspace_path: "/tmp/demo",
      });

      bus.setState({
        project: "demo",
        key: "goal",
        value: "Ship a login page",
        updated_by: "grok-bot",
      });

      const sent = bus.send({
        from_agent: "grok-bot",
        to_agent: "capy",
        project: "demo",
        type: "handoff",
        subject: "Implement login",
        body: "Build email/password login using the shared design rules.",
        artifacts: ["docs/login.md"],
      });

      assert.equal(sent.status, "pending");
      assert.equal(sent.type, "handoff");
      assert.ok(sent.thread_id.startsWith("thr_"));

      const pending = bus.inbox({ agent: "capy", status: "pending", project: "demo" });
      assert.equal(pending.length, 1);
      assert.equal(pending[0]?.id, sent.id);

      const claimed = bus.ack({
        message_id: sent.id,
        status: "claimed",
        by: "capy",
      });
      assert.equal(claimed.message.status, "claimed");
      assert.equal(claimed.reply, null);

      const done = bus.ack({
        message_id: sent.id,
        status: "done",
        reply: "Login implemented on branch feat/login, port 5173.",
        by: "capy",
      });
      assert.equal(done.message.status, "done");
      assert.ok(done.reply);
      assert.equal(done.reply?.from_agent, "capy");
      assert.equal(done.reply?.to_agent, "grok-bot");
      assert.equal(done.reply?.thread_id, sent.thread_id);
      assert.equal(done.reply?.reply_to, sent.id);
      assert.equal(done.reply?.status, "pending");

      const thread = bus.thread(sent.thread_id);
      assert.equal(thread.messages.length, 2);
      assert.equal(thread.messages[0]?.id, sent.id);
      assert.equal(thread.messages[1]?.id, done.reply?.id);

      const grokInbox = bus.inbox({ agent: "grok-bot", status: "pending" });
      assert.equal(grokInbox.length, 1);
      assert.equal(grokInbox[0]?.id, done.reply?.id);
      assert.match(grokInbox[0]?.body ?? "", /feat\/login/);
    } finally {
      bus.close();
      temp.cleanup();
    }
  });
});
