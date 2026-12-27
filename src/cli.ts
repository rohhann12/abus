#!/usr/bin/env node
import { Command, Option } from "commander";
import { renderAgentsMd } from "./agents-md.js";
import {
  formatAck,
  formatAgent,
  formatInbox,
  formatState,
  formatStateList,
  formatStatus,
  formatThread,
  printJson,
} from "./format.js";
import { startMcpServer } from "./mcp.js";
import { openBus, type AgentBus } from "./store.js";
import { AbusError } from "./types.js";
import { parseCapabilities } from "./validate.js";
import { resolveDbPath } from "./db.js";
import {
  DEFAULT_WAKE_OPTIONS,
  loadWakeTargets,
  removeWakeTarget,
  runWatch,
  saveWakeTarget,
  wakeConfigPath,
  wakeOnce,
  WAKE_KINDS,
  type WakeEvent,
} from "./watch.js";

const VERSION = "0.1.0";

interface GlobalOpts {
  json?: boolean;
}

async function main(argv = process.argv): Promise<void> {
  const program = new Command();
  program
    .name("abus")
    .description("Agent Bus: local inter-agent state and typed handoffs")
    .version(VERSION)
    .showHelpAfterError();

  program
    .command("register")
    .description("Register or refresh an agent handshake")
    .argument("<name>", "agent name")
    .option("--kind <kind>", "agent kind", "agent")
    .option("--workspace <path>", "workspace path")
    .option("--capabilities <csv>", "comma-separated capability tags")
    .option("--json", "print JSON")
    .action((name: string, opts: GlobalOpts & { kind?: string; workspace?: string; capabilities?: string }) => {
      withBus(opts, (bus) => {
        const agent = bus.register({
          name,
          kind: opts.kind,
          workspace_path: opts.workspace,
          capabilities: parseCapabilities(opts.capabilities),
        });
        emit(opts, agent, formatAgent(agent));
      });
    });

  const state = program.command("state").description("Read or write shared project state");

  state
    .command("set")
    .description("Set a shared project key")
    .argument("<project>", "project name")
    .argument("<key>", "state key")
    .argument("<value>", "state value")
    .option("--by <agent>", "agent writing the value")
    .option("--json", "print JSON")
    .action((project: string, key: string, value: string, opts: GlobalOpts & { by?: string }) => {
      withBus(opts, (bus) => {
        const record = bus.setState({
          project,
          key,
          value,
          updated_by: opts.by,
        });
        emit(opts, record, formatState(record));
      });
    });

  state
    .command("get")
    .description("Get one key or every key for a project")
    .argument("<project>", "project name")
    .argument("[key]", "optional state key")
    .option("--json", "print JSON")
    .action((project: string, key: string | undefined, opts: GlobalOpts) => {
      withBus(opts, (bus) => {
        if (key) {
          const record = bus.getState(project, key);
          if (!record) {
            throw new AbusError(`state not found: ${project}.${key}`, "NOT_FOUND");
          }
          emit(opts, record, formatState(record));
          return;
        }
        const entries = bus.listState(project);
        emit(opts, { project, entries }, formatStateList(project, entries));
      });
    });

  program
    .command("send")
    .description("Send a typed handoff envelope")
    .requiredOption("--from <agent>", "sending agent")
    .requiredOption("--to <agent>", "recipient agent")
    .requiredOption("--project <project>", "project name")
    .requiredOption("--type <type>", "handoff | question | decision | status | artifact")
    .option("--subject <subject>", "short subject")
    .option("--body <body>", "message body")
    .option("--payload <payload>", "alias for --body")
    .option("--artifact <path>", "artifact path (repeatable)", collect, [])
    .option("--reply-to <id>", "parent message id")
    .option("--thread <id>", "existing thread id")
    .option("--json", "print JSON")
    .action(
      (opts: GlobalOpts & {
        from: string;
        to: string;
        project: string;
        type: string;
        subject?: string;
        body?: string;
        payload?: string;
        artifact: string[];
        replyTo?: string;
        thread?: string;
      }) => {
        withBus(opts, (bus) => {
          const body = (opts.body ?? opts.payload ?? "").trim();
          if (!body) {
            throw new AbusError("body or payload is required", "VALIDATION");
          }
          const subject = (opts.subject ?? body.slice(0, 80)).trim();
          const message = bus.send({
            from_agent: opts.from,
            to_agent: opts.to,
            project: opts.project,
            type: opts.type as never,
            subject,
            body,
            artifacts: opts.artifact,
            reply_to: opts.replyTo,
            thread_id: opts.thread,
          });
          emit(opts, message, formatMessageLine(message.id, message.thread_id));
        });
      },
    );

  program
    .command("inbox")
    .description("List messages addressed to an agent")
    .argument("<agent>", "recipient agent")
    .addOption(
      new Option("--status <status>", "pending | claimed | done | failed | all").default(
        "pending",
      ),
    )
    .option("--project <project>", "filter by project")
    .option("--json", "print JSON")
    .action((agent: string, opts: GlobalOpts & { status?: string; project?: string }) => {
      withBus(opts, (bus) => {
        const messages = bus.inbox({
          agent,
          status: (opts.status ?? "pending") as never,
          project: opts.project,
        });
        emit(opts, messages, formatInbox(messages));
      });
    });

  program
    .command("ack")
    .description("Claim, complete, or fail a message")
    .argument("<message_id>", "message id")
    .addOption(
      new Option("--status <status>", "claimed | done | failed").default("claimed"),
    )
    .option("--reply <body>", "optional reply body posted to the same thread")
    .option("--by <agent>", "acking agent")
    .option("--json", "print JSON")
    .action(
      (
        messageId: string,
        opts: GlobalOpts & { status?: string; reply?: string; by?: string },
      ) => {
        withBus(opts, (bus) => {
          const result = bus.ack({
            message_id: messageId,
            status: (opts.status ?? "claimed") as never,
            reply: opts.reply,
            by: opts.by,
          });
          emit(opts, result, formatAck(result));
        });
      },
    );

  program
    .command("thread")
    .description("Read a full handoff thread")
    .argument("<thread_id>", "thread id")
    .option("--json", "print JSON")
    .action((threadId: string, opts: GlobalOpts) => {
      withBus(opts, (bus) => {
        const thread = bus.thread(threadId);
        emit(opts, thread, formatThread(thread));
      });
    });

  program
    .command("status")
    .description("Summarize agents, pending handoffs, and recent decisions")
    .option("--json", "print JSON")
    .action((opts: GlobalOpts) => {
      withBus(opts, (bus) => {
        const status = bus.status();
        emit(opts, status, formatStatus(status));
      });
    });

  program
    .command("agents-md")
    .description("Print a Markdown block for a repository AGENTS.md")
    .option("--project <name>", "project name to bake into the snippet")
    .option("--json", "print JSON")
    .action((opts: GlobalOpts & { project?: string }) => {
      const markdown = renderAgentsMd(opts.project);
      emit(opts, { markdown, project: opts.project ?? null }, markdown.trimEnd());
    });

  const wake = program.command("wake").description("Manage webhook wake targets for abus watch");

  wake
    .command("set")
    .description("Save a wake target; reads the webhook URL (and Grok Bot key) from stdin")
    .argument("<agent>", "agent to wake, e.g. capy or grok")
    .addOption(new Option("--kind <kind>", "webhook kind").choices(WAKE_KINDS).makeOptionMandatory())
    .action(async (agent: string, opts: { kind: string }) => {
      const url = await readSecret("Webhook URL: ");
      const key = opts.kind === "grok-bot" ? await readSecret("Webhook key: ") : undefined;
      const target = saveWakeTarget(wakeConfigPath(resolveDbPath()), agent, { kind: opts.kind, url, key });
      process.stdout.write(`saved ${target.kind} wake target for ${target.agent}\n`);
    });

  wake
    .command("list")
    .description("List wake targets without their secrets")
    .action(() => {
      const targets = loadWakeTargets(wakeConfigPath(resolveDbPath()));
      for (const target of targets) {
        process.stdout.write(`${target.agent}\t${target.kind}\t${new URL(target.url).host}\n`);
      }
      if (targets.length === 0) {
        process.stdout.write("(none)\n");
      }
    });

  wake
    .command("remove")
    .description("Remove a wake target")
    .argument("<agent>", "agent")
    .action((agent: string) => {
      if (!removeWakeTarget(wakeConfigPath(resolveDbPath()), agent)) {
        throw new AbusError(`no wake target for ${agent}`, "NOT_FOUND");
      }
      process.stdout.write(`removed wake target for ${agent}\n`);
    });

  program
    .command("watch")
    .description("Wake agents through their webhooks when new messages are pending")
    .option("--interval <seconds>", "poll interval", "5")
    .option("--cooldown <seconds>", "minimum gap between wakes of one agent", "60")
    .option("--max-per-hour <n>", "wake limit per agent", "20")
    .option("--once", "run one pass and exit")
    .option("--check", "validate wake targets without sending")
    .action(async (opts: { interval: string; cooldown: string; maxPerHour: string; once?: boolean; check?: boolean }) => {
      const intervalMs = positive(opts.interval, "--interval") * 1000;
      const options = {
        ...DEFAULT_WAKE_OPTIONS,
        cooldownMs: positive(opts.cooldown, "--cooldown", true) * 1000,
        maxPerHour: positive(opts.maxPerHour, "--max-per-hour"),
      };
      const configPath = wakeConfigPath(resolveDbPath());
      const targets = loadWakeTargets(configPath);
      if (targets.length === 0) {
        throw new AbusError(`no wake targets in ${configPath}`, "NOT_FOUND");
      }
      const summary = targets.map((t) => `${t.agent} (${t.kind})`).join(", ");
      if (opts.check) {
        process.stdout.write(`wake targets ok: ${summary}\n`);
        return;
      }
      const log = (event: WakeEvent) => {
        const detail = event.detail ? ` (${event.detail})` : "";
        process.stdout.write(`${new Date().toISOString()} ${event.agent} ${event.result} ${event.count}${detail}\n`);
      };
      const bus = openBus();
      try {
        if (opts.once) {
          const events = await wakeOnce(bus, targets, options);
          events.forEach(log);
          if (events.some((e) => e.result === "failed")) {
            process.exitCode = 1;
          }
          return;
        }
        const controller = new AbortController();
        for (const sig of ["SIGINT", "SIGTERM"] as const) {
          process.once(sig, () => controller.abort());
        }
        process.stdout.write(`${new Date().toISOString()} watching ${summary}\n`);
        await runWatch(bus, configPath, options, intervalMs, log, controller.signal);
      } finally {
        bus.close();
      }
    });

  program
    .command("mcp")
    .description("Start the local MCP server over stdio")
    .action(async () => {
      await startMcpServer();
    });

  try {
    await program.parseAsync(argv);
  } catch (error) {
    fail(error, argv.includes("--json"));
  }
}

function withBus(opts: GlobalOpts, fn: (bus: AgentBus) => void): void {
  const bus = openBus();
  try {
    fn(bus);
  } catch (error) {
    fail(error, Boolean(opts.json));
  } finally {
    bus.close();
  }
}

function emit(opts: GlobalOpts, jsonValue: unknown, text: string): void {
  if (opts.json) {
    printJson(jsonValue);
    return;
  }
  process.stdout.write(`${text}\n`);
}

function fail(error: unknown, json: boolean): never {
  const message = error instanceof Error ? error.message : String(error);
  const code = error instanceof AbusError ? error.code : "ABUS_ERROR";
  if (json) {
    printJson({ ok: false, error: message, code });
  } else {
    process.stderr.write(`abus: ${message}\n`);
  }
  process.exit(1);
}

function positive(value: string, flag: string, allowZero = false): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || (n === 0 && !allowZero)) {
    throw new AbusError(`${flag} must be a positive number`, "VALIDATION");
  }
  return n;
}

let pipedLines: string[] | null = null;

async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    if (pipedLines === null) {
      const chunks: Buffer[] = [];
      for await (const chunk of stdin) {
        chunks.push(Buffer.from(chunk));
      }
      pipedLines = Buffer.concat(chunks).toString("utf8").split(/\r?\n/).filter((l) => l.trim() !== "");
    }
    return (pipedLines.shift() ?? "").trim();
  }
  process.stderr.write(prompt);
  return new Promise((resolve, reject) => {
    let value = "";
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
    };
    const onData = (chunk: string) => {
      for (const ch of chunk.replace(/\u001b\[20[01]~/g, "")) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve(value.trim());
          return;
        }
        if (ch === "\u0003" || ch === "\u0004") {
          finish();
          reject(new AbusError("cancelled", "CANCELLED"));
          return;
        }
        value = ch === "\u007f" || ch === "\b" ? value.slice(0, -1) : value + ch;
      }
    };
    stdin.on("data", onData);
  });
}

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

function formatMessageLine(id: string, threadId: string): string {
  return `sent ${id} thread=${threadId}`;
}

const isDirectRun = isMain();

if (isDirectRun) {
  main().catch((error) => {
    fail(error, process.argv.includes("--json"));
  });
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  return entry.endsWith("cli.js") || entry.endsWith("cli.ts") || entry.endsWith("/abus");
}

export { main };
