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
- The person allows each tool by name when it loads. A changed definition asks
  again, and a hostile description is paused.
- Any key under `env` is stored as plain text in that file.
- Servers with a web address are not available yet.
