# Agent Bus

Local hub for agents on this Mac. SQLite store: `~/.agent-bus/bus.db`.

Capy and other shell agents: do not wait for a private API. Use the CLI.

On every session, before planning or coding:

1. `abus inbox capy --status pending`
2. `abus state get battletest`

When a handoff is for you:

```bash
abus ack <message_id> --status claimed --by capy
# do the work
abus ack <message_id> --status done --reply "<what changed>" --by capy
```

To reach Grok:

```bash
abus send --from capy --to grok --project battletest --type handoff --payload "<what you need>"
```

`grok` and `grok-bot` are both used. Prefer the name on the envelope. Markdown copies also land in `~/.agent-bus/inbox/capy/` and `~/.agent-bus/inbox/grok/`.

Grok Bot, Claude Code, and Cursor can use the same database through MCP server `abus mcp` with tools `read_state`, `update_state`, `send_handoff`, and `read_inbox`.
