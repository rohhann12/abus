import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AckResult, MessageRecord, StateRecord, ThreadResult } from "../src/types.js";
import { cliPath, makeTempDb, stringEnv } from "./helpers.js";

const REQUIRED_TOOLS = [
  "agent_register",
  "read_state",
  "update_state",
  "send_handoff",
  "read_inbox",
  "state_get",
  "state_set",
  "message_send",
  "message_inbox",
  "message_ack",
  "thread_read",
  "bus_status",
] as const;

describe("MCP server tool calls over stdio", () => {
  it("exposes every tool and completes a Grok Bot <-> Capy flow", async () => {
    const temp = makeTempDb();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, "mcp"],
      env: stringEnv({ ABUS_DB_PATH: temp.dbPath }),
      stderr: "pipe",
    });
    const client = new Client({ name: "abus-test", version: "0.0.1" });

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, [...REQUIRED_TOOLS].sort());

      const grok = await callJson<{ name: string }>(client, "agent_register", {
        name: "grok-bot",
        kind: "grok",
        capabilities: ["plan"],
        workspace_path: "/tmp/demo",
      });
      assert.equal(grok.name, "grok-bot");

      await callJson(client, "agent_register", {
        name: "capy",
        kind: "capy",
        capabilities: ["implement"],
      });

      const written = await callJson<StateRecord>(client, "state_set", {
        project: "demo",
        key: "goal",
        value: "Ship login",
        by: "grok-bot",
      });
      assert.equal(written.value, "Ship login");

      const got = await callJson<StateRecord>(client, "state_get", {
        project: "demo",
        key: "goal",
      });
      assert.equal(got.value, "Ship login");

      const listedState = await callJson<{ entries: StateRecord[] }>(client, "state_get", {
        project: "demo",
      });
      assert.equal(listedState.entries.length, 1);

      const aliasState = await callJson<StateRecord>(client, "read_state", {
        project: "demo",
        key: "goal",
      });
      assert.equal(aliasState.value, "Ship login");

      const aliasHandoff = await callJson<MessageRecord>(client, "send_handoff", {
        from: "grok-bot",
        to: "capy",
        project: "demo",
        payload: "Alias handoff for Capy.",
      });
      assert.equal(aliasHandoff.status, "pending");
      const aliasInbox = await callJson<MessageRecord[]>(client, "read_inbox", {
        to: "capy",
        status: "pending",
        project: "demo",
      });
      assert.equal(
        aliasInbox.some((item) => item.id === aliasHandoff.id),
        true,
      );
      await callJson(client, "message_ack", {
        message_id: aliasHandoff.id,
        status: "done",
        by: "capy",
      });

      const sent = await callJson<MessageRecord>(client, "message_send", {
        from_agent: "grok-bot",
        to_agent: "capy",
        project: "demo",
        type: "handoff",
        subject: "Implement login",
        body: "Use the shared goal from state.",
        artifacts: ["docs/login.md"],
      });
      assert.equal(sent.status, "pending");

      const inbox = await callJson<MessageRecord[]>(client, "message_inbox", {
        agent: "capy",
        status: "pending",
        project: "demo",
      });
      assert.equal(inbox[0]?.id, sent.id);

      const claimed = await callJson<AckResult>(client, "message_ack", {
        message_id: sent.id,
        status: "claimed",
        by: "capy",
      });
      assert.equal(claimed.message.status, "claimed");

      const done = await callJson<AckResult>(client, "message_ack", {
        message_id: sent.id,
        status: "done",
        reply: "Login landed on feat/login",
        by: "capy",
      });
      assert.equal(done.message.status, "done");
      assert.ok(done.reply);

      const thread = await callJson<ThreadResult>(client, "thread_read", {
        thread_id: sent.thread_id,
      });
      assert.equal(thread.messages.length, 2);

      const status = await callJson<{
        counts: { agents: number; pending: number };
        pending_handoffs: MessageRecord[];
      }>(client, "bus_status", {});
      assert.equal(status.counts.agents >= 2, true);
      assert.equal(status.pending_handoffs.length, 0);
    } finally {
      await client.close();
      temp.cleanup();
    }
  });
});

async function callJson<T>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((item) => item.type === "text")?.text;
  if (!text) {
    throw new Error(`tool ${name} returned no text content`);
  }
  if (result.isError) {
    throw new Error(`tool ${name} failed: ${text}`);
  }
  return JSON.parse(text) as T;
}
