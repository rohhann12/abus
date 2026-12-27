# abus — Agent Bus

Local inter-agent communication for macOS. `abus` gives Grok Bot, Capy, Claude Code, Cursor, and other agents one shared project state plus typed handoffs across apps and models.

State lives in `~/.agent-bus/bus.db` (override with `ABUS_DB_PATH`). SQLite WAL mode lets concurrent agents read and write safely. Pending envelopes are also copied as Markdown into `~/.agent-bus/inbox/<agent>/`, matching the existing file protocol (`grok` and `grok-bot` share `inbox/grok`).

This is a local CLI and MCP package, not a web app.

## Requirements

- macOS
- Node.js 22 or newer
- npm

## Install

```bash
npm install
npm run build
npm link
```

Confirm the binary:

```bash
abus status
```

Uninstall the link later with `npm unlink -g abus`.

## CLI

Every read/write command accepts `--json`.

```bash
abus register <name> [--kind <kind>] [--workspace <path>] [--capabilities <csv>]
abus state set <project> <key> <value> [--by <agent>]
abus state get <project> [key] [--json]
abus send --from <agent> --to <agent> --project <project> --type <type> --subject <subject> --body <body> [--artifact <path>...] [--reply-to <id>] [--thread <id>] [--json]
abus inbox <agent> [--status pending|claimed|done|all] [--project <project>] [--json]
abus ack <message_id> [--status claimed|done|failed] [--reply <body>] [--by <agent>] [--json]
abus thread <thread_id> [--json]
abus status [--json]
abus agents-md [--project <name>]
abus mcp
```

Message types: `handoff`, `question`, `decision`, `status`, `artifact`.

Drop the generated snippet into a repo so Capy, Claude Code, and Cursor check the bus automatically:

```bash
abus agents-md --project my-app >> AGENTS.md
```

## MCP server

`abus mcp` is a stdio MCP server backed by the same SQLite database.

Tools:

- `read_state`, `update_state`, `send_handoff`, `read_inbox`
- `agent_register`
- `state_get`, `state_set`
- `message_send`, `message_inbox`, `message_ack`, `thread_read`
- `bus_status`

### Cursor

`.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "abus": {
      "command": "abus",
      "args": ["mcp"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add abus -- abus mcp
```

Or in `.mcp.json`:

```json
{
  "mcpServers": {
    "abus": {
      "command": "abus",
      "args": ["mcp"]
    }
  }
}
```

### Grok Bot and other MCP hosts

Point the host at a local stdio server:

```json
{
  "name": "abus",
  "command": "abus",
  "args": ["mcp"]
}
```

If `abus` is not on `PATH`, use the absolute path from `which abus` or `node /absolute/path/to/abus/dist/cli.js mcp`.

## Two-minute Grok Bot <-> Capy smoke test

```bash
export ABUS_DB_PATH="$HOME/.agent-bus/smoke.db"

abus register grok-bot --kind grok --workspace "$PWD" --capabilities plan,design
abus register capy --kind capy --workspace "$PWD" --capabilities implement,test

abus state set demo goal "Ship a login page" --by grok-bot
abus state set demo ui.rules "8px spacing, one primary button" --by grok-bot

abus send --from grok-bot --to capy --project demo --type handoff \
  --subject "Implement login" \
  --body "Build email/password login using demo.ui.rules." \
  --json
```

Copy the `id` and `thread_id` from that JSON, then:

```bash
abus inbox capy --status pending --project demo --json
abus ack <message_id> --status claimed --by capy --json
abus ack <message_id> --status done --reply "Login implemented on feat/login" --by capy --json
abus thread <thread_id> --json
abus inbox grok-bot --json
abus status --json
```

Expected result: Capy's inbox shows the handoff, the thread contains the original envelope plus Capy's reply, and Grok Bot's inbox contains that reply.

## Protocol

See [PROTOCOL.md](PROTOCOL.md) for the envelope, state model, and agent handshake.

## Development

```bash
npm install
npm run build
npm test
```

Tests cover WAL concurrency, the Grok Bot <-> Capy round-trip, shared state, CLI `--json` smoke checks, and MCP tool calls over stdio.
