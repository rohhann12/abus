import type {
  AckResult,
  AgentRecord,
  BusStatus,
  MessageRecord,
  StateRecord,
  ThreadResult,
} from "./types.js";

export function printJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function formatAgent(agent: AgentRecord): string {
  const caps = agent.capabilities.length > 0 ? agent.capabilities.join(",") : "-";
  const workspace = agent.workspace_path ?? "-";
  return `${agent.name}\tkind=${agent.kind}\tcaps=${caps}\tworkspace=${workspace}\tlast_seen=${agent.last_seen_at}`;
}

export function formatState(record: StateRecord): string {
  const by = record.updated_by ?? "-";
  return `${record.project}.${record.key} = ${record.value}  (by ${by} at ${record.updated_at})`;
}

export function formatStateList(project: string, records: StateRecord[]): string {
  if (records.length === 0) {
    return `No state for project ${project}`;
  }
  return records.map(formatState).join("\n");
}

export function formatMessage(message: MessageRecord): string {
  const artifacts =
    message.artifacts.length > 0 ? ` artifacts=${message.artifacts.join(",")}` : "";
  const reply = message.reply_to ? ` reply_to=${message.reply_to}` : "";
  return [
    `${message.id} [${message.status}] ${message.type} ${message.from_agent} -> ${message.to_agent}`,
    `  thread=${message.thread_id} project=${message.project}${reply}${artifacts}`,
    `  ${message.subject}`,
    `  ${message.body}`,
  ].join("\n");
}

export function formatInbox(messages: MessageRecord[]): string {
  if (messages.length === 0) {
    return "Inbox empty";
  }
  return messages.map(formatMessage).join("\n\n");
}

export function formatAck(result: AckResult): string {
  const lines = [`Acked ${result.message.id} as ${result.message.status}`];
  if (result.reply) {
    lines.push(`Reply ${result.reply.id} -> ${result.reply.to_agent}`);
  }
  return lines.join("\n");
}

export function formatThread(thread: ThreadResult): string {
  return [`Thread ${thread.thread_id}`, "", formatInbox(thread.messages)].join("\n");
}

export function formatStatus(status: BusStatus): string {
  const lines = [
    `Agent Bus  db=${status.db_path}  journal=${status.journal_mode}`,
    `agents=${status.counts.agents}  messages=${status.counts.messages}  pending=${status.counts.pending}  claimed=${status.counts.claimed}  state_keys=${status.counts.state_keys}`,
    "",
    "Agents:",
  ];
  if (status.agents.length === 0) {
    lines.push("  (none)");
  } else {
    for (const agent of status.agents) {
      lines.push(`  ${formatAgent(agent)}`);
    }
  }
  lines.push("", "Pending handoffs:");
  if (status.pending_handoffs.length === 0) {
    lines.push("  (none)");
  } else {
    for (const message of status.pending_handoffs) {
      lines.push(
        `  ${message.id} ${message.from_agent} -> ${message.to_agent} [${message.project}] ${message.subject}`,
      );
    }
  }
  lines.push("", "Recent decisions:");
  if (status.recent_decisions.length === 0) {
    lines.push("  (none)");
  } else {
    for (const message of status.recent_decisions) {
      lines.push(
        `  ${message.id} ${message.from_agent} -> ${message.to_agent} [${message.project}] ${message.subject}`,
      );
    }
  }
  return lines.join("\n");
}
