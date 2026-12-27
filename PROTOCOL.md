# Agent Bus Protocol

Agent Bus (`abus`) is a local, file-backed protocol for keeping multiple agents aligned on one machine. Grok Bot, Capy, Claude Code, Cursor, and shell scripts share a single SQLite database and exchange typed handoff envelopes.

Default database: `~/.agent-bus/bus.db`  
Override: `ABUS_DB_PATH`

The database runs in SQLite WAL mode with a busy timeout so concurrent readers and writers do not collide.

## Handshake

Every agent session starts with the same three steps:

1. **Register** identity: name, kind, capabilities, workspace path. Registration is an upsert and refreshes `last_seen_at`.
2. **Read state** for the active project.
3. **Read inbox** for pending messages addressed to this agent.

Unknown senders and recipients are auto-seen on first write so a handoff is never blocked on a missing register call. Explicit `register` remains the handshake because it records kind, capabilities, and workspace.

## Shared state

Table `state` is the canonical project context. Primary key: `(project, key)`.

Typical keys:

| Key | Meaning |
| --- | --- |
| `goal` | Current outcome the agents are driving |
| `ui.rules` | Design and layout constraints |
| `branch` | Active git branch |
| `port` | Local dev server port |
| `decision.*` | Durable decisions that must survive chat context |

`state set` overwrites the previous value and records `updated_by` and `updated_at`. Values are opaque strings; JSON is allowed.

## Message envelope

Table `messages` stores A2A-inspired envelopes:

| Field | Meaning |
| --- | --- |
| `id` | `msg_` + unique id |
| `thread_id` | `thr_` + unique id; replies stay on the same thread |
| `project` | Project the work belongs to |
| `from_agent` / `to_agent` | Directed delivery |
| `type` | `handoff` \| `question` \| `decision` \| `status` \| `artifact` |
| `subject` / `body` | Human- and agent-readable content |
| `artifacts_json` | JSON array of paths or URIs |
| `status` | `pending` \| `claimed` \| `done` \| `failed` |
| `reply_to` | Parent message id, if any |
| `created_at` / `updated_at` | ISO-8601 UTC timestamps |

New messages start as `pending`.

## Lifecycle

```
send (pending)
  -> inbox
  -> ack claimed
  -> work
  -> ack done --reply   or   ack failed --reply
  -> thread
```

Rules:

- Only the recipient may ack when `--by` / `by` is supplied.
- `ack` defaults to `claimed`.
- `--reply` posts a `status` message back to the original sender on the same thread, with `reply_to` set to the acked id. The reply itself starts as `pending`.
- `thread` returns every envelope on that `thread_id`, oldest first.
- `reply_to` on `send` inherits the parent thread. A mismatched `--thread` is rejected.

## Types

- `handoff` — transfer ownership of a task
- `question` — ask another agent for a decision or fact
- `decision` — record a choice other agents must follow
- `status` — progress, completion, or failure note
- `artifact` — point at a file, diff, log, or URL

## Surfaces

The CLI and the MCP server (`abus mcp`) are two fronts on the same store.

| CLI | MCP tool |
| --- | --- |
| `abus register` | `agent_register` |
| `abus state get` | `read_state` (`state_get`) |
| `abus state set` | `update_state` (`state_set`) |
| `abus send` | `send_handoff` (`message_send`) |
| `abus inbox` | `read_inbox` (`message_inbox`) |
| `abus ack` | `message_ack` |
| `abus thread` | `thread_read` |
| `abus status` | `bus_status` |

Pending sends also write a Markdown drop under `~/.agent-bus/inbox/<agent>/`. `grok` and `grok-bot` share one inbox in SQLite and `inbox/grok`. Ack `done` or `failed` moves that file to `~/.agent-bus/done/`.

Close a `status` reply with `ack --status done` and no `--reply`, so two agents do not answer each other forever.

## Waking agents

`abus watch` is an optional notifier. For each configured target it POSTs a summary of new pending messages to a webhook:

- `capy`: a Capy automation incoming-webhook URL. Expects `202` and sends an `Idempotency-Key`.
- `grok-bot`: a Grok Bot routine webhook URL with its `Authorization: Bearer` key. Expects `200`.

The summary carries ids, senders, projects, types, and subjects only. The `wake_deliveries` table records which messages have been announced.

All CLI read/write commands accept `--json`. MCP tools return JSON text.

`abus agents-md` prints a Markdown block for a repository `AGENTS.md` so shell-capable agents check inbox and state without extra prompting.
