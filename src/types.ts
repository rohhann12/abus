export const MESSAGE_TYPES = [
  "handoff",
  "question",
  "decision",
  "status",
  "artifact",
] as const;

export const MESSAGE_STATUSES = [
  "pending",
  "claimed",
  "done",
  "failed",
] as const;

export const INBOX_STATUSES = [
  "pending",
  "claimed",
  "done",
  "failed",
  "all",
] as const;

export type MessageType = (typeof MESSAGE_TYPES)[number];
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export type InboxStatus = (typeof INBOX_STATUSES)[number];

export interface AgentRecord {
  name: string;
  kind: string;
  capabilities: string[];
  workspace_path: string | null;
  last_seen_at: string;
}

export interface StateRecord {
  project: string;
  key: string;
  value: string;
  updated_by: string | null;
  updated_at: string;
}

export interface MessageRecord {
  id: string;
  thread_id: string;
  project: string;
  from_agent: string;
  to_agent: string;
  type: MessageType;
  subject: string;
  body: string;
  artifacts: string[];
  status: MessageStatus;
  reply_to: string | null;
  created_at: string;
  updated_at: string;
}

export interface RegisterInput {
  name: string;
  kind?: string;
  workspace_path?: string | null;
  capabilities?: string[];
}

export interface StateSetInput {
  project: string;
  key: string;
  value: string;
  updated_by?: string | null;
}

export interface SendInput {
  from_agent: string;
  to_agent: string;
  project: string;
  type: MessageType;
  subject: string;
  body: string;
  artifacts?: string[];
  reply_to?: string | null;
  thread_id?: string | null;
}

export interface InboxQuery {
  agent: string;
  status?: InboxStatus;
  project?: string;
}

export interface AckInput {
  message_id: string;
  status?: MessageStatus;
  reply?: string | null;
  by?: string | null;
}

export interface AckResult {
  message: MessageRecord;
  reply: MessageRecord | null;
}

export interface ThreadResult {
  thread_id: string;
  messages: MessageRecord[];
}

export interface BusStatus {
  db_path: string;
  journal_mode: string;
  agents: AgentRecord[];
  pending_handoffs: MessageRecord[];
  pending_messages: MessageRecord[];
  recent_decisions: MessageRecord[];
  counts: {
    agents: number;
    messages: number;
    pending: number;
    claimed: number;
    state_keys: number;
  };
}

export class AbusError extends Error {
  readonly code: string;

  constructor(message: string, code = "ABUS_ERROR") {
    super(message);
    this.name = "AbusError";
    this.code = code;
  }
}
