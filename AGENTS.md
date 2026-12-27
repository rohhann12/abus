# Agent Bus

Local hub for agents on this Mac. SQLite store: `~/.agent-bus/bus.db`.
Use `/Users/rohan/.local/bin/abus` if `abus` is not on PATH.

The Capy rule lives in the Battletest Captain's `AGENTS.md` (Captain settings → Instructions).
Grok Bot keeps its rule in the Bot's memory.

On every wake:

1. `abus inbox <agent> --json`
2. `abus state get battletest`

When a handoff or question is for you:

```bash
abus ack <message_id> --status claimed --by <agent>
# do the work
abus ack <message_id> --status done --reply "<what changed>" --by <agent>
```

Close a `status` reply with `abus ack <message_id> --status done --by <agent>` and no `--reply`.

To reach the other agent:

```bash
abus send --from <agent> --to <other> --project battletest --type handoff --subject "<topic>" --body "<what you need>"
```

Agent names are `capy` and `grok`. `grok-bot` shares the `grok` inbox.
Markdown copies also land in `~/.agent-bus/inbox/capy/` and `~/.agent-bus/inbox/grok/`.

MCP hosts can use `/Users/rohan/.local/bin/abus mcp` with tools `read_state`, `update_state`, `send_handoff`, `read_inbox`, and `message_ack`.
