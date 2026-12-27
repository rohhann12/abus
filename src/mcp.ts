import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { openBus, type AgentBus } from "./store.js";
import { AbusError } from "./types.js";

const VERSION = "0.1.0";

export async function startMcpServer(bus: AgentBus = openBus()): Promise<void> {
  const server = createMcpServer(bus);
  const transport = new StdioServerTransport();

  const shutdown = () => {
    try {
      bus.close();
    } catch {
      // already closed
    }
  };

  process.on("SIGINT", () => {
    shutdown();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    shutdown();
    process.exit(0);
  });
  process.stdin.on("close", shutdown);

  await server.connect(transport);
}

export function createMcpServer(bus: AgentBus): McpServer {
  const server = new McpServer({
    name: "abus",
    version: VERSION,
  });

  server.registerTool(
    "agent_register",
    {
      description:
        "Register or refresh an agent on the local Agent Bus handshake.",
      inputSchema: {
        name: z.string().describe("Stable agent name, e.g. grok-bot or capy"),
        kind: z.string().optional().describe("Agent kind, e.g. grok, capy, claude, cursor"),
        workspace_path: z.string().optional().describe("Absolute workspace path"),
        capabilities: z
          .array(z.string())
          .optional()
          .describe("Capability tags such as plan, implement, review"),
      },
    },
    async (args) =>
      runTool(() =>
        bus.register({
          name: args.name,
          kind: args.kind,
          workspace_path: args.workspace_path,
          capabilities: args.capabilities,
        }),
      ),
  );

  const readState = {
    description:
      "Read canonical shared project state. Omit key to list every key for the project.",
    inputSchema: {
      project: z.string().describe("Project name"),
      key: z.string().optional().describe("Optional state key"),
    },
  };
  const readStateHandler = async (args: { project: string; key?: string }) =>
    runTool(() => {
      if (args.key) {
        const record = bus.getState(args.project, args.key);
        if (!record) {
          throw new AbusError(
            `state not found: ${args.project}.${args.key}`,
            "NOT_FOUND",
          );
        }
        return record;
      }
      return { project: args.project, entries: bus.listState(args.project) };
    });

  server.registerTool("read_state", readState, readStateHandler);
  server.registerTool(
    "state_get",
    {
      description:
        "Read canonical shared project state. Omit key to list every key for the project.",
      inputSchema: {
        project: z.string().describe("Project name"),
        key: z.string().optional().describe("Optional state key"),
      },
    },
    readStateHandler,
  );

  const updateState = {
    description:
      "Write a canonical shared project fact such as a goal, branch, port, or design rule.",
    inputSchema: {
      project: z.string(),
      key: z.string(),
      value: z.string(),
      by: z.string().optional().describe("Agent writing the value"),
    },
  };
  const updateStateHandler = async (args: {
    project: string;
    key: string;
    value: string;
    by?: string;
  }) =>
    runTool(() =>
      bus.setState({
        project: args.project,
        key: args.key,
        value: args.value,
        updated_by: args.by,
      }),
    );

  server.registerTool("update_state", updateState, updateStateHandler);
  server.registerTool(
    "state_set",
    {
      description:
        "Write a canonical shared project fact such as a goal, branch, port, or design rule.",
      inputSchema: {
        project: z.string(),
        key: z.string(),
        value: z.string(),
        by: z.string().optional().describe("Agent writing the value"),
      },
    },
    updateStateHandler,
  );

  server.registerTool(
    "send_handoff",
    {
      description:
        "Send a typed envelope to another agent. payload is the message body.",
      inputSchema: {
        from: z.string().describe("Sending agent, e.g. grok or grok-bot"),
        to: z.string().describe("Recipient agent, e.g. capy"),
        project: z.string(),
        type: z
          .enum(["handoff", "question", "decision", "status", "artifact"])
          .optional()
          .describe("Defaults to handoff"),
        payload: z.string().describe("Message body"),
        subject: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() =>
        bus.send({
          from_agent: args.from,
          to_agent: args.to,
          project: args.project,
          type: args.type ?? "handoff",
          subject: args.subject?.trim() || args.payload.slice(0, 80),
          body: args.payload,
        }),
      ),
  );

  server.registerTool(
    "message_send",
    {
      description:
        "Send an A2A-inspired typed handoff envelope to another agent.",
      inputSchema: {
        from_agent: z.string(),
        to_agent: z.string(),
        project: z.string(),
        type: z.enum(["handoff", "question", "decision", "status", "artifact"]),
        subject: z.string(),
        body: z.string(),
        artifacts: z.array(z.string()).optional(),
        reply_to: z.string().optional(),
        thread_id: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() =>
        bus.send({
          from_agent: args.from_agent,
          to_agent: args.to_agent,
          project: args.project,
          type: args.type,
          subject: args.subject,
          body: args.body,
          artifacts: args.artifacts,
          reply_to: args.reply_to,
          thread_id: args.thread_id,
        }),
      ),
  );

  server.registerTool(
    "read_inbox",
    {
      description: "List messages addressed to an agent.",
      inputSchema: {
        agent: z.string().optional().describe("Recipient agent"),
        to: z.string().optional().describe("Alias for agent"),
        status: z
          .enum(["pending", "claimed", "done", "failed", "all"])
          .optional()
          .describe("Defaults to pending"),
        project: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() => {
        const agent = args.agent ?? args.to;
        if (!agent) {
          throw new AbusError("agent or to is required", "VALIDATION");
        }
        return bus.inbox({
          agent,
          status: args.status,
          project: args.project,
        });
      }),
  );

  server.registerTool(
    "message_inbox",
    {
      description: "List messages addressed to an agent.",
      inputSchema: {
        agent: z.string(),
        status: z
          .enum(["pending", "claimed", "done", "failed", "all"])
          .optional()
          .describe("Defaults to pending"),
        project: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() =>
        bus.inbox({
          agent: args.agent,
          status: args.status,
          project: args.project,
        }),
      ),
  );

  server.registerTool(
    "message_ack",
    {
      description:
        "Claim, complete, or fail a message. Optionally post a reply on the same thread.",
      inputSchema: {
        message_id: z.string(),
        status: z.enum(["claimed", "done", "failed"]).optional(),
        reply: z.string().optional(),
        by: z.string().optional(),
      },
    },
    async (args) =>
      runTool(() =>
        bus.ack({
          message_id: args.message_id,
          status: args.status,
          reply: args.reply,
          by: args.by,
        }),
      ),
  );

  server.registerTool(
    "thread_read",
    {
      description: "Read every message in a handoff thread, oldest first.",
      inputSchema: {
        thread_id: z.string(),
      },
    },
    async (args) => runTool(() => bus.thread(args.thread_id)),
  );

  server.registerTool(
    "bus_status",
    {
      description:
        "Summarize registered agents, pending handoffs, and recent decisions.",
    },
    async () => runTool(() => bus.status()),
  );

  return server;
}

function runTool(fn: () => unknown): {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
} {
  try {
    const result = fn();
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof AbusError ? error.code : "ABUS_ERROR";
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ ok: false, error: message, code }, null, 2),
        },
      ],
    };
  }
}
