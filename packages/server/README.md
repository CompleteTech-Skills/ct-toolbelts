# Skill delivery

Skill delivery parses skill front matter with `yaml`, the project's only runtime
dependency.

# Skill backend

`src/skill-backend.ts` is the part behind the six tools. It handles skills from
search to status.
`ct-toolbelts serve` starts it, from `packages/adapters/src/program.ts`.

Questions go to the person through the agent's own MCP question form. When an
agent has no such form, nothing is searched or loaded.

Pi and Hermes need a small extension or plugin for that. The [agent guide](../../docs/agents.md)
has the steps for each agent and what was tested.

# Belts

`src/belt-backend.ts` finds and loads whole belts. A belt gets into the library
with a command that a person runs:

```sh
ct-toolbelts import reports.yaml --mine   # a belt you wrote
ct-toolbelts import https://example.org/reports.yaml
```

Importing loads nothing. The agent then loads the belt by its name, or by
`name@imported` or `name@public` when it isn't the person's own.

- **One question:** it lists every new skill with its commit, every new tool with
  its description, and what is left out and why. Items that were allowed before
  are not asked about again.
- **Answers:** these versions only, later updates too, or also skills that the
  belt adds later. The last one isn't offered for an imported belt, because
  another file can take its name. A new tool always asks, and so does a tool
  whose definition changed.
- **One name for a skill:** its repository and folder. A skill that was allowed
  through search isn't asked about again in a belt with the same commit.
- **Commits:** GitHub serves commits of forks under the name of the original
  repository. A new skill is left out unless its commit is in the history of the
  repository's default branch.
- **Trouble after the yes,** such as a skill that the scan pauses: the person
  chooses whether to keep the rest. After a no, nothing stays loaded and no
  approval is saved.
- Searching belts on this computer needs no permission and no network. The public
  belt list is read only after the person allows searching.

# Tools from other servers

None of the connected scanners reads MCP tool definitions, so every tool is
marked `Not scanned`, whichever scanners are on. A built-in check pauses tools
whose description gives the agent instructions. For other tools, the person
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
