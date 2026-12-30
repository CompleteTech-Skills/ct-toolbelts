# Skill delivery

Skill delivery parses skill front matter with `yaml`, the project's only runtime
dependency.

# Skill backend

`src/skill-backend.ts` is the part behind the six tools. It handles skills from
search to status. Belts are not connected yet.
`ct-toolbelts serve` starts it, from `packages/adapters/src/program.ts`.

Questions go to the person through the agent's own MCP question form. When an
agent has no such form, nothing is searched or loaded.

# Tools from other servers

**By default, search lists MCP tools as paused.** Loading stops before the
person is asked for approval. Without a `scanners.json` file, Tool Belts
selects Cisco AI Skill Scanner. None of the connected scanners checks MCP tool
definitions, so selecting any scanner keeps these tools paused.

MCP tools can load only after the user turns off **all** scanners. This also
disables scanning for skills. Tool Belts reads this choice at startup from
`scanners.json` in the data folder. An empty `enabled` array and the user's
confirmation time in `allOffConfirmedAt` record that choice.

With all scanners off, tools are marked `Not scanned`. The built-in description
check still pauses tools with hostile descriptions. For other tools, the person
approves each tool by name and sees its server and description. A changed
definition needs fresh approval. A matching definition fingerprint cannot show
whether the server changed what the tool does.

`src/tool-backend.ts` adds the tools of MCP servers that the user listed in
`servers.json`, in the Tool Belts data folder:

| System  | Data folder                                  |
| ------- | -------------------------------------------- |
| Linux   | `~/.local/share/ct-toolbelts`                |
| macOS   | `~/Library/Application Support/ct-toolbelts` |
| Windows | `%LOCALAPPDATA%\ct-toolbelts`                |

It has the same shape that agents use, so an entry can be copied over:

```json
{
  "mcpServers": {
    "example": { "command": "npx", "args": ["-y", "example-server@1.2.3"] }
  }
}
```

- A server starts when a search or a load first needs it, and stops with the
  program. It gets its own `env` settings and a few basics such as `PATH`, not
  the rest of the environment.
- Any key under `env` is stored as plain text in that file.
- Servers with a web address are not available yet.
