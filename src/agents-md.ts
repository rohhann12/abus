export function renderAgentsMd(project?: string): string {
  const projectFlag = project?.trim() || "<project>";
  const projectNote = project?.trim()
    ? `Use project \`${project.trim()}\` for this repository.`
    : "Replace `<project>` with this repository's project name.";

  return `## Agent Bus (\`abus\`)

This repository uses the local Agent Bus so Grok Bot, Capy, Claude Code, Cursor, and other agents share one project state and exchange typed handoffs.

${projectNote}

On every session, before planning or coding:

1. Register yourself: \`abus register <agent-name> --kind <kind> --workspace "$(pwd)"\`
2. Read shared context: \`abus state get ${projectFlag}\`
3. Check for work: \`abus inbox <agent-name> --status pending --project ${projectFlag}\`

When you claim a handoff:

\`\`\`
abus ack <message_id> --status claimed --by <agent-name>
\`\`\`

When you finish, reply on the same thread:

\`\`\`
abus ack <message_id> --status done --reply "<what changed, branch, ports, follow-ups>" --by <agent-name>
\`\`\`

Post decisions and durable facts to shared state instead of leaving them only in chat:

\`\`\`
abus state set ${projectFlag} <key> "<value>" --by <agent-name>
abus send --from <agent-name> --to <other-agent> --project ${projectFlag} --type decision --subject "<subject>" --body "<decision>"
\`\`\`

If \`abus\` is unavailable, use the local MCP server \`abus mcp\` tools: \`read_state\`, \`update_state\`, \`send_handoff\`, \`read_inbox\` (also \`state_get\`, \`state_set\`, \`message_inbox\`, \`message_send\`, \`message_ack\`, \`thread_read\`, \`bus_status\`).

Markdown copies of pending envelopes are also dropped in \`~/.agent-bus/inbox/<agent>/\` so agents that already watch that folder still see the handoff. The receiver moves a handled file to \`~/.agent-bus/done/\`, or \`abus ack\` does that.
`;
}
