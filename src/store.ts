import type Database from "better-sqlite3";
import { journalMode, openDatabase, resolveDbPath } from "./db.js";
import { newMessageId, newThreadId, nowIso } from "./ids.js";
import { agentAliases, archiveInboxDrop, mailboxAgentDir, writeInboxDrop } from "./mailbox.js";
import {
  AbusError,
  type AckInput,
  type AckResult,
  type AgentRecord,
  type BusStatus,
  type InboxQuery,
  type MessageRecord,
  type RegisterInput,
  type SendInput,
  type StateRecord,
  type StateSetInput,
  type ThreadResult,
} from "./types.js";
import {
  parseArtifacts,
  parseCapabilities,
  parseInboxStatus,
  parseMessageStatus,
  parseMessageType,
  parseJsonArray,
  requireKey,
  requireName,
  requireNonEmpty,
} from "./validate.js";

interface AgentRow {
  name: string;
  kind: string;
  capabilities_json: string;
  workspace_path: string | null;
  last_seen_at: string;
}

interface StateRow {
  project: string;
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string;
}

interface MessageRow {
  id: string;
  thread_id: string;
  project: string;
  from_agent: string;
  to_agent: string;
  type: MessageRecord["type"];
  subject: string;
  body: string;
  artifacts_json: string;
  status: MessageRecord["status"];
  reply_to: string | null;
  created_at: string;
  updated_at: string;
}

export class AgentBus {
  readonly dbPath: string;
  private readonly db: Database.Database;

  constructor(dbPath = resolveDbPath()) {
    this.dbPath = dbPath;
    this.db = openDatabase(dbPath);
  }

  close(): void {
    this.db.close();
  }

  journalMode(): string {
    return journalMode(this.db);
  }

  register(input: RegisterInput): AgentRecord {
    const name = requireName(input.name, "name");
    const kind = input.kind?.trim() || "agent";
    const capabilities = parseCapabilities(input.capabilities ?? []);
    const workspace =
      input.workspace_path == null || String(input.workspace_path).trim() === ""
        ? null
        : String(input.workspace_path).trim();
    const seen = nowIso();

    const write = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO agents (name, kind, capabilities_json, workspace_path, last_seen_at)
           VALUES (@name, @kind, @capabilities_json, @workspace_path, @last_seen_at)
           ON CONFLICT(name) DO UPDATE SET
             kind = excluded.kind,
             capabilities_json = excluded.capabilities_json,
             workspace_path = excluded.workspace_path,
             last_seen_at = excluded.last_seen_at`,
        )
        .run({
          name,
          kind,
          capabilities_json: JSON.stringify(capabilities),
          workspace_path: workspace,
          last_seen_at: seen,
        });
    });
    write.immediate();
    return this.getAgent(name)!;
  }

  listAgents(): AgentRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM agents ORDER BY name ASC`)
      .all() as AgentRow[];
    return rows.map(mapAgent);
  }

  getAgent(name: string): AgentRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM agents WHERE name = ?`)
      .get(name) as AgentRow | undefined;
    return row ? mapAgent(row) : null;
  }

  setState(input: StateSetInput): StateRecord {
    const project = requireKey(input.project, "project");
    const key = requireKey(input.key, "key");
    if (typeof input.value !== "string") {
      throw new AbusError("value is required", "VALIDATION");
    }
    const updatedBy = optionalName(input.updated_by, "updated_by");
    const updatedAt = nowIso();

    const write = this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO state (project, key, value, updated_by, updated_at)
           VALUES (@project, @key, @value, @updated_by, @updated_at)
           ON CONFLICT(project, key) DO UPDATE SET
             value = excluded.value,
             updated_by = excluded.updated_by,
             updated_at = excluded.updated_at`,
        )
        .run({
          project,
          key,
          value: input.value,
          updated_by: updatedBy,
          updated_at: updatedAt,
        });
      if (updatedBy) {
        this.touchAgent(updatedBy);
      }
    });
    write.immediate();
    return this.getState(project, key)!;
  }

  getState(project: string, key?: string): StateRecord | null {
    const proj = requireKey(project, "project");
    if (key == null || key === "") {
      throw new AbusError("key is required for a single state lookup", "VALIDATION");
    }
    const stateKey = requireKey(key, "key");
    const row = this.db
      .prepare(`SELECT * FROM state WHERE project = ? AND key = ?`)
      .get(proj, stateKey) as StateRow | undefined;
    return row ? mapState(row) : null;
  }

  listState(project: string): StateRecord[] {
    const proj = requireKey(project, "project");
    const rows = this.db
      .prepare(`SELECT * FROM state WHERE project = ? ORDER BY key ASC`)
      .all(proj) as StateRow[];
    return rows.map(mapState);
  }

  send(input: SendInput): MessageRecord {
    const fromAgent = requireName(input.from_agent, "from_agent");
    const toAgent = requireName(input.to_agent, "to_agent");
    const project = requireKey(input.project, "project");
    const type = parseMessageType(input.type);
    const subject = requireNonEmpty(input.subject, "subject");
    const body = typeof input.body === "string" ? input.body : requireNonEmpty(input.body, "body");
    const artifacts = parseArtifacts(input.artifacts ?? []);
    const replyTo = optionalId(input.reply_to, "reply_to");
    const requestedThread = optionalId(input.thread_id, "thread_id");
    const created = nowIso();
    const id = newMessageId();

    const write = this.db.transaction(() => {
      let threadId = requestedThread;
      if (replyTo) {
        const parent = this.getMessageRow(replyTo);
        if (!parent) {
          throw new AbusError(`reply_to message not found: ${replyTo}`, "NOT_FOUND");
        }
        if (threadId && threadId !== parent.thread_id) {
          throw new AbusError(
            `thread_id ${threadId} does not match reply_to thread ${parent.thread_id}`,
            "VALIDATION",
          );
        }
        threadId = parent.thread_id;
      }
      if (!threadId) {
        threadId = newThreadId();
      }

      this.db
        .prepare(
          `INSERT INTO messages (
             id, thread_id, project, from_agent, to_agent, type, subject, body,
             artifacts_json, status, reply_to, created_at, updated_at
           ) VALUES (
             @id, @thread_id, @project, @from_agent, @to_agent, @type, @subject, @body,
             @artifacts_json, 'pending', @reply_to, @created_at, @updated_at
           )`,
        )
        .run({
          id,
          thread_id: threadId,
          project,
          from_agent: fromAgent,
          to_agent: toAgent,
          type,
          subject,
          body,
          artifacts_json: JSON.stringify(artifacts),
          reply_to: replyTo,
          created_at: created,
          updated_at: created,
        });
      this.touchAgent(fromAgent);
    });
    write.immediate();
    const message = this.getMessage(id)!;
    writeInboxDrop(this.dbPath, message);
    return message;
  }

  inbox(query: InboxQuery): MessageRecord[] {
    const agent = requireName(query.agent, "agent");
    const status = parseInboxStatus(query.status ?? "pending");
    const project = query.project ? requireKey(query.project, "project") : null;

    this.touchAgentIfPresent(agent);

    const params: Record<string, string> = {};
    const names = agentAliases(agent).map((name, index) => {
      params[`agent${index}`] = name;
      return `@agent${index}`;
    });
    const clauses = [`to_agent IN (${names.join(", ")})`];
    if (status !== "all") {
      clauses.push("status = @status");
      params.status = status;
    }
    if (project) {
      clauses.push("project = @project");
      params.project = project;
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE ${clauses.join(" AND ")}
         ORDER BY created_at ASC, id ASC`,
      )
      .all(params) as MessageRow[];
    return rows.map(mapMessage);
  }

  ack(input: AckInput): AckResult {
    const messageId = requireNonEmpty(input.message_id, "message_id");
    const status = parseMessageStatus(input.status ?? "claimed");
    const by = optionalName(input.by, "by");
    const replyBody =
      input.reply == null || String(input.reply).trim() === ""
        ? null
        : String(input.reply);
    const updatedAt = nowIso();

    let replyId: string | null = null;

    const write = this.db.transaction(() => {
      const current = this.getMessageRow(messageId);
      if (!current) {
        throw new AbusError(`message not found: ${messageId}`, "NOT_FOUND");
      }
      if (by && mailboxAgentDir(by) !== mailboxAgentDir(current.to_agent)) {
        throw new AbusError(
          `agent ${by} cannot ack a message addressed to ${current.to_agent}`,
          "FORBIDDEN",
        );
      }

      this.db
        .prepare(
          `UPDATE messages SET status = @status, updated_at = @updated_at WHERE id = @id`,
        )
        .run({ id: messageId, status, updated_at: updatedAt });

      const actor = by ?? current.to_agent;
      this.touchAgent(actor);

      if (replyBody != null) {
        replyId = newMessageId();
        this.db
          .prepare(
            `INSERT INTO messages (
               id, thread_id, project, from_agent, to_agent, type, subject, body,
               artifacts_json, status, reply_to, created_at, updated_at
             ) VALUES (
               @id, @thread_id, @project, @from_agent, @to_agent, @type, @subject, @body,
               '[]', 'pending', @reply_to, @created_at, @updated_at
             )`,
          )
          .run({
            id: replyId,
            thread_id: current.thread_id,
            project: current.project,
            from_agent: actor,
            to_agent: current.from_agent,
            type: "status",
            subject: current.subject.startsWith("Re: ")
              ? current.subject
              : `Re: ${current.subject}`,
            body: replyBody,
            reply_to: current.id,
            created_at: updatedAt,
            updated_at: updatedAt,
          });
      }
    });
    write.immediate();

    const message = this.getMessage(messageId)!;
    if (message.status === "done" || message.status === "failed") {
      archiveInboxDrop(this.dbPath, message);
    }
    const reply = replyId ? this.getMessage(replyId) : null;
    if (reply) {
      writeInboxDrop(this.dbPath, reply);
    }

    return {
      message,
      reply,
    };
  }

  thread(threadId: string): ThreadResult {
    const id = requireNonEmpty(threadId, "thread_id");
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at ASC, id ASC`,
      )
      .all(id) as MessageRow[];
    if (rows.length === 0) {
      throw new AbusError(`thread not found: ${id}`, "NOT_FOUND");
    }
    return { thread_id: id, messages: rows.map(mapMessage) };
  }

  /** Pending messages for `agent` that no wake notification has covered yet. */
  unwoken(agent: string): MessageRecord[] {
    const names = agentAliases(requireName(agent, "agent"));
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m
         LEFT JOIN wake_deliveries w ON w.message_id = m.id
         WHERE m.status = 'pending' AND w.message_id IS NULL
           AND m.to_agent IN (${names.map(() => "?").join(", ")})
         ORDER BY m.created_at ASC, m.id ASC`,
      )
      .all(...names) as MessageRow[];
    return rows.map(mapMessage);
  }

  recordWake(agent: string, messageIds: string[], outcome: string): void {
    const target = mailboxAgentDir(requireName(agent, "agent"));
    const at = nowIso();
    const insert = this.db.prepare(
      `INSERT OR IGNORE INTO wake_deliveries (message_id, target, outcome, delivered_at)
       VALUES (?, ?, ?, ?)`,
    );
    this.db.transaction(() => {
      for (const id of messageIds) {
        insert.run(id, target, outcome, at);
      }
    }).immediate();
  }

  /** Distinct wake times for `agent` since `sinceIso`, oldest first. */
  wakeTimes(agent: string, sinceIso: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT DISTINCT delivered_at FROM wake_deliveries
         WHERE target = ? AND outcome = 'woken' AND delivered_at >= ?
         ORDER BY delivered_at ASC`,
      )
      .all(mailboxAgentDir(requireName(agent, "agent")), sinceIso) as { delivered_at: string }[];
    return rows.map((row) => row.delivered_at);
  }

  getMessage(id: string): MessageRecord | null {
    const row = this.getMessageRow(id);
    return row ? mapMessage(row) : null;
  }

  status(): BusStatus {
    const agents = this.listAgents();
    const pendingHandoffs = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE type = 'handoff' AND status = 'pending'
         ORDER BY created_at ASC`,
      )
      .all() as MessageRow[];
    const pendingMessages = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE status = 'pending'
         ORDER BY created_at ASC`,
      )
      .all() as MessageRow[];
    const recentDecisions = this.db
      .prepare(
        `SELECT * FROM messages
         WHERE type = 'decision'
         ORDER BY created_at DESC
         LIMIT 10`,
      )
      .all() as MessageRow[];

    const counts = this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM agents) AS agents,
           (SELECT COUNT(*) FROM messages) AS messages,
           (SELECT COUNT(*) FROM messages WHERE status = 'pending') AS pending,
           (SELECT COUNT(*) FROM messages WHERE status = 'claimed') AS claimed,
           (SELECT COUNT(*) FROM state) AS state_keys`,
      )
      .get() as BusStatus["counts"];

    return {
      db_path: this.dbPath,
      journal_mode: this.journalMode(),
      agents,
      pending_handoffs: pendingHandoffs.map(mapMessage),
      pending_messages: pendingMessages.map(mapMessage),
      recent_decisions: recentDecisions.map(mapMessage),
      counts,
    };
  }

  private getMessageRow(id: string): MessageRow | undefined {
    return this.db.prepare(`SELECT * FROM messages WHERE id = ?`).get(id) as
      | MessageRow
      | undefined;
  }

  private touchAgent(name: string): void {
    const seen = nowIso();
    const existing = this.getAgent(name);
    if (existing) {
      this.db
        .prepare(`UPDATE agents SET last_seen_at = ? WHERE name = ?`)
        .run(seen, name);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO agents (name, kind, capabilities_json, workspace_path, last_seen_at)
         VALUES (?, 'agent', '[]', NULL, ?)`,
      )
      .run(name, seen);
  }

  private touchAgentIfPresent(name: string): void {
    this.db
      .prepare(`UPDATE agents SET last_seen_at = ? WHERE name = ?`)
      .run(nowIso(), name);
  }
}

export function openBus(dbPath?: string): AgentBus {
  return new AgentBus(resolveDbPath(dbPath));
}

function optionalName(value: string | null | undefined, field: string): string | null {
  if (value == null || String(value).trim() === "") {
    return null;
  }
  return requireName(value, field);
}

function optionalId(value: string | null | undefined, field: string): string | null {
  if (value == null || String(value).trim() === "") {
    return null;
  }
  return requireNonEmpty(value, field);
}

function mapAgent(row: AgentRow): AgentRecord {
  return {
    name: row.name,
    kind: row.kind,
    capabilities: parseJsonArray(row.capabilities_json),
    workspace_path: row.workspace_path,
    last_seen_at: row.last_seen_at,
  };
}

function mapState(row: StateRow): StateRecord {
  return {
    project: row.project,
    key: row.key,
    value: row.value,
    updated_by: row.updated_by,
    updated_at: row.updated_at,
  };
}

function mapMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    thread_id: row.thread_id,
    project: row.project,
    from_agent: row.from_agent,
    to_agent: row.to_agent,
    type: row.type,
    subject: row.subject,
    body: row.body,
    artifacts: parseJsonArray(row.artifacts_json),
    status: row.status,
    reply_to: row.reply_to,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
