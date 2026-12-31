# Tool Belts in each agent

There is no release yet. These steps run Tool Belts from a copy of this repository with Node.js 22.19 or later, and `npm ci` has to run once. Replace `/path/to/ct-toolbelts` with your folder.

Before anything is searched or loaded, Tool Belts asks you. The question appears in your agent, and the agent's model can't answer it. An agent that can't show the question can't approve anything.

| Agent | Version tested | Shows the question | A new chat starts empty | Loaded and ran a real belt |
|---|---|---|---|---|
| Claude Code | 2.1.358 | Yes | Yes | A single tool, with a real model. A belt was only asked about |
| Codex | 0.180.0 | Yes | By its thread ID; tested automatically, not live | Yes, with a scripted model |
| Antigravity | 1.6.6, terminal only | **No**, it cancels the question | By its conversation ID; tested automatically, not live | No |
| Pi | 1.12.0 | Yes, with our extension | Yes | Yes, with a scripted model |
| OpenClaw | 2026.12.24, `openclaw chat` | Yes, after one setting | Yes | Yes, with a scripted model |
| Hermes | commit `aed6924b`, `hermes chat` | Yes, with our plugin | Yes | Yes, with a scripted model |

Tested on December 30, 2026, on Linux. A scripted model shows that the agent allows each step. It doesn't show what a real model would choose.

## Claude Code

```sh
claude mcp add ct-toolbelts -- node /path/to/ct-toolbelts/bin/ct-toolbelts.mjs serve --agent claude-code
```

A session that you resume starts with nothing loaded. Whether `/clear` also unloads was not tested.

## Codex

```sh
codex mcp add ct-toolbelts -- node /path/to/ct-toolbelts/bin/ct-toolbelts.mjs serve --agent codex
```

With `approval_policy = "never"`, Codex also turns down our questions, so nothing new can load.

## Antigravity

Add this to `.agents/mcp_config.json` in your project:

```json
{
  "mcpServers": {
    "ct-toolbelts": {
      "command": "node",
      "args": ["/path/to/ct-toolbelts/bin/ct-toolbelts.mjs", "serve", "--agent", "antigravity"],
      "tools": { "search": { "eager": true } }
    }
  }
}
```

The terminal app cancels the question without showing it ([#1101](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1101)). Approvals are shared between the agents on your computer, so belts that you approved for good in another agent should load here. That was not tested live.

## Pi

Pi has no question form for MCP servers. Use the extension instead of adding a server:

```sh
pi -e /path/to/ct-toolbelts/packages/adapters/pi/src/program-extension.ts
```

It also passes on Pi's context size, so you see the load score.

## OpenClaw

```sh
openclaw mcp add ct-toolbelts --command node --arg /path/to/ct-toolbelts/bin/ct-toolbelts.mjs --arg serve --arg --agent --arg openclaw
openclaw config set mcp.apps.enabled true --strict-json
```

The second line is needed for the question. **It also lets your other MCP servers show their own small apps in OpenClaw.** Leave it off if you don't trust them all.

OpenClaw hides most tools behind a search of its own. To keep these six visible, add this to `openclaw.json`:

```json
{ "tools": { "toolSearch": { "exclude": [{ "source": "mcp", "name": "ct-toolbelts__*" }] } } }
```

## Hermes

Hermes keeps one connection to an MCP server for all your chats, so a belt from one chat would show up in the others. Use the plugin instead of adding a server:

```sh
ln -s /path/to/ct-toolbelts/packages/adapters/hermes/plugin ~/.hermes/plugins/ct-toolbelts
hermes plugins enable ct-toolbelts
```

**Don't use Tool Belts in a Hermes group chat yet.** Others in the group may be able to answer the question for you, even with an answer that is kept for good. From reading the code, the question panel doesn't check Hermes' list of approvers. Only the terminal was tested, and group chats aren't supported until that is solved ([#1100](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1100)).

## If a scan doesn't run

An agent started from the desktop may have a shorter `PATH` than your terminal, and then the scanner is not found. The skill stays paused, and the question says why. Add the scanner's folder, often `~/.local/bin`, to the `PATH` that the agent uses.
