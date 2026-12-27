import fs from "node:fs";
import path from "node:path";
import type { MessageRecord } from "./types.js";

/** Existing Capy/Grok markdown protocol uses inbox/grok, not inbox/grok-bot. */
export function mailboxAgentDir(agent: string): string {
  if (agent === "grok-bot" || agent === "grok") {
    return "grok";
  }
  return agent;
}

/** Every agent name that shares one mailbox with `agent`. */
export function agentAliases(agent: string): string[] {
  return mailboxAgentDir(agent) === "grok" ? ["grok", "grok-bot"] : [agent];
}

export function mailboxRoot(dbPath: string): string {
  return path.dirname(dbPath);
}

export function writeInboxDrop(dbPath: string, message: MessageRecord): string {
  const root = mailboxRoot(dbPath);
  const dir = path.join(root, "inbox", mailboxAgentDir(message.to_agent));
  fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, "done"), { recursive: true });

  const stamp = formatStamp(message.created_at);
  const file = path.join(dir, `${stamp}-${message.id}.md`);
  const artifacts =
    message.artifacts.length > 0
      ? message.artifacts.map((item) => `- ${item}`).join("\n")
      : "(none)";

  const body = [
    `from: ${message.from_agent}`,
    `to: ${message.to_agent}`,
    `project: ${message.project}`,
    `type: ${message.type}`,
    `id: ${message.id}`,
    `thread_id: ${message.thread_id}`,
    `status: ${message.status}`,
    `created_at: ${message.created_at}`,
    "",
    message.subject,
    "",
    message.body,
    "",
    "artifacts:",
    artifacts,
    "",
    "Read with: abus inbox " + message.to_agent,
    "Ack with: abus ack " + message.id + " --status done --by " + message.to_agent,
    "",
  ].join("\n");

  fs.writeFileSync(file, body, "utf8");
  return file;
}

export function archiveInboxDrop(
  dbPath: string,
  message: MessageRecord,
): string | null {
  const root = mailboxRoot(dbPath);
  const inboxDir = path.join(root, "inbox", mailboxAgentDir(message.to_agent));
  if (!fs.existsSync(inboxDir)) {
    return null;
  }

  const match = fs
    .readdirSync(inboxDir)
    .find((name) => name.includes(message.id) && name.endsWith(".md"));
  if (!match) {
    return null;
  }

  const doneDir = path.join(root, "done");
  fs.mkdirSync(doneDir, { recursive: true });
  const from = path.join(inboxDir, match);
  const to = path.join(doneDir, match);
  fs.renameSync(from, to);
  return to;
}

function formatStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "unknown";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}`
  );
}
