# Panels and Context Size in Each Agent

What a plugin, extension or MCP server can show and read in Claude Code, Codex, Antigravity and Pi. Checked December 29, 2026, for [issue #49](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/49).

## How Facts Are Labelled

- **Tested:** run on Linux for this page. For most facts this means version, help and list commands only.
- **Tested with a mock model:** Codex CLI 0.180.0 only. `codex exec` ran with an empty settings folder, no sign-in and a local stand-in for the model server, which returned made-up token counts. No agent was run against a real model, and no panel was drawn.
- **Docs:** stated in the vendor's documentation, linked.
- **Source:** read in the vendor's published code at the version named, linked. Not run.
- **Not confirmed:** no official statement found, or the sources leave a doubt.

| Agent | Version on the test machine | What was read |
|---|---|---|
| Claude Code | 2.1.358 (tested) | Current docs and [mod type declarations](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts) |
| Codex CLI | 0.180.0 (tested) | Current docs and source at tag [rust-v0.180.0](https://github.com/openai/codex/tree/rust-v0.180.0) |
| Antigravity CLI | 1.6.5 (tested) | Current docs. The public release list names 1.5.30 as the newest CLI, so changes after that are not described there. |
| Antigravity App | Not installed | Current docs. Newest listed version: 2.43.1. |
| Pi | Not installed | Docs and code in the npm package `@earendil-works/pi-coding-agent` 1.12.0 |

## Summary

| Where | Panel inside the agent | Context window size | Free space mid-session | MCP tool definitions held back |
|---|---|---|---|---|
| Claude Code (terminal, desktop Code tab, VS Code) | **Yes**, with a mod | **Yes**, from a mod | **Yes**, after the first response | Yes, by default |
| Codex CLI | **No.** Only a status line. | **Only if the user picks our status line.** Not confirmed before the first response. | **Tokens in use: yes**, from a plugin hook, after the first response. Free space also needs the window size. | Yes, when the model supports it |
| ChatGPT desktop app, which runs Codex | **Yes**, conversation panel or sidebar app | **Not available** | **Tokens in use: yes in local threads**, from the same hook (docs, not tested in the app). Free space also needs the window size. | Not confirmed for the app |
| Codex IDE extension | **No.** It doesn't support plugins. | **Not available** | **Not confirmed.** No plugin hook. Whether the user's own hooks run there is not stated. | Not confirmed for the extension |
| Antigravity App | **Yes**, side panel or full page | **Not available** | **Not available** | Yes, by default |
| Antigravity IDE and editor extensions | **No** | **Not available** | **Not available** | Yes, by default |
| Antigravity CLI | **No.** Only a status line. | **Yes**, if the user adds our script | **Yes**, same condition. The exact fields need a test. | Yes, by default |
| Pi (terminal) | **Yes**, a keyboard screen | **Yes**, from an extension | **Yes**, as an estimate | Yes, by default |

"Not available" means that no supported way was found for a plugin, hook or MCP server to read the value. The Antigravity App shows it to the user, but not to plugins. Codex also writes both values to its session file, but its docs warn against relying on that file.

Free space is the window size minus the tokens in use. Codex gives the two values in different places, so the table separates them.

Three results change the plan:

1. **Claude Code can show a panel now.** The product spec says that its terminal can't. Mods, which are plugins that can draw, work from version 2.1.287.
2. **Codex can show a panel in the desktop app, but not in the terminal.** The terminal still needs the local web page.
3. **Ordinary MCP tool calls are not enough.** None of the four documents sending the context size with a tool call. Each needs one more part: a mod, a hook, a status line or an extension.

## Values for the Manual Setting

[Issue #127](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/127) asks the user once when an agent doesn't report a value. These are the cases:

| Where | Ask for the window size | Label free space as an estimate |
|---|---|---|
| Claude Code, mods on | No | No, except before the first response and just after compaction |
| Claude Code, mods off or blocked | Only until the first tool call or stop. A hook then gives the size (2.1.345 or later). | Yes |
| Codex CLI, our status line picked | Only if the size is missing before the first response | Until the first response |
| Codex CLI, our status line not picked, our hook trusted | **Yes** | Until the first response. After that it is the window the user gave, minus a real token count. |
| ChatGPT desktop app, local threads, our hook trusted | **Yes** | Same as the row above (docs, not tested in the app) |
| Codex CLI or desktop app, our hook not trusted and no status line | **Yes** | **Yes** |
| Codex IDE extension | **Yes** | **Yes** |
| Antigravity App, IDE and editor extensions | **Yes** | **Yes** |
| Antigravity CLI, our script added | Only when it reports `0`, which means unknown | Until the fields are tested |
| Antigravity CLI, our script not added | **Yes** | **Yes** |
| Pi | Only when no model or size is known | Yes. Pi itself calls it an estimate. |

Issue #127 says to label free space as an estimate everywhere. The last column shows where the number is weakest. In Codex, a wrong window size from the user makes the result wrong even with a real token count.

Two helpers can fill in the question instead of leaving it blank:

- Hooks in Codex and Antigravity report the model name.
- `codex debug models --bundled` prints each Codex model's window size without a sign-in. (Tested with an empty settings folder.) It has no documented promise to stay the same, and it doesn't show a size the user has changed.

## Use Token Counts, Not Percentages

The agents' own percentages don't measure the same thing. Read the raw size and the raw tokens, then calculate.

| Agent | What its percentage is measured against |
|---|---|
| Claude Code status line | The auto-compact window, not the full window, since 2.1.336 ([docs](https://code.claude.com/docs/en/statusline#context-window-fields)) |
| Claude Code mod | The full window ([types](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts), `SessionContextUsage`) |
| Codex status line | The window after 12,000 tokens are taken off both sides ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/protocol/src/protocol.rs#L2848)) |
| Antigravity CLI status line | The auto-compaction limit, while the size field stays at the full window, since 1.5.30 ([changelog](https://antigravity.google/docs/changelog/)) |
| Pi | The full window (source, `getContextUsage` in `dist/core/agent-session.js`) |

**Compaction makes the real space smaller.** Claude Code compacts current 1M models near 400K tokens by default ([docs](https://code.claude.com/docs/en/model-config#context-window-and-auto-compaction)). A load score based on 1M would count about 600K tokens that the session normally never uses. The spec says "total context window", so this needs a decision.

## Opening a Local Web Page

Nothing found stops a plugin from doing this, but no agent documents it as a feature for plugins. It was not tested in any agent.

A local MCP server is an ordinary process that the agent starts, so it can serve a page on `127.0.0.1` and ask the system to open it. This fails in a container, over SSH or without a desktop, so always print the address too. Whether each agent's sandbox allows it is not confirmed.

| Agent | Other ways to open a page |
|---|---|
| Claude Code | A mod can start a program with `$.process.run`, or draw a clickable link. On Desktop and VS Code, links must be `https:` or `http://localhost`, so use `localhost` and not `127.0.0.1` ([docs](https://code.claude.com/docs/en/plugins/mods/interface#link-in-the-desktop-app-and-vs-code)). An MCP server can also ask the user to open a URL ([docs](https://code.claude.com/docs/en/mcp#elicitation-modes-claude-code-declares)). |
| Codex CLI | A link in the status line. An MCP server can ask the user to open a URL (source, on by default as `auth_elicitation`). Whether it accepts a local address is not confirmed. |
| ChatGPT desktop app | A panel can ask the app to open a link with `ui/open-link`, part of the [MCP Apps standard](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx). Local addresses: not confirmed. |
| Antigravity App | Links in chat open in the built-in browser by default ([docs](https://antigravity.google/docs/browser/)). |
| Antigravity CLI | Print the address. Its own `agy --hub` web page does the same and never opens a browser ([docs](https://antigravity.google/docs/cli/hub/)). |
| Pi | An extension can start a program with `pi.exec` ([docs](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/extensions.md)). |

## Claude Code

### Panel

**Yes, with a mod.** A mod is a plugin with JavaScript or TypeScript handlers that run inside Claude Code. It opens a pane with `$.ui.open` and draws text, buttons and input fields. In a wide fullscreen terminal the pane sits beside the conversation. Otherwise it sits above the prompt. ([Docs](https://code.claude.com/docs/en/plugins/mods/interface))

- **Versions:** 2.1.287 or later in the terminal, 2.1.286 in the desktop app, and extension 2.1.299 in VS Code. Mods are on by default. ([Docs](https://code.claude.com/docs/en/plugins/mods/overview#where-mods-run))
- **Runs but can't draw:** `claude -p` and the Agent SDK. Cloud sessions draw only sometimes.
- **Can be blocked:** by the user's `disableAllHooks` setting or by an organization. The rest of the plugin still loads, so the web page must remain as a fallback.
- **Trust:** a mod runs with the user's full permissions and no sandbox. Our docs should say so.
- **Not a web page:** a pane is built from Claude Code's own elements. MCP Apps pages are meant for a host application and are left out of the resource list ([docs](https://code.claude.com/docs/en/mcp#reference-mcp-resources)).

A mod can also call a tool on a connected MCP server with `$.mcp.call`. That is a documented way to pass the context size to our server.

### Context size and free space

| Source | Window size | Tokens in use | Notes |
|---|---|---|---|
| Mod: `$.session.usage()` | `context.window`, always present | `context.tokens`, absent before the first response and just after compaction | Best source. The plain call costs nothing. |
| Mod: the same call with `breakdown: "summary"` | The compaction window | By category, including free space and each MCP tool | A local estimate. `"full"` sends token-count requests. |
| Status line script | `context_window.context_window_size` | `context_window.total_input_tokens` | Set in the user's settings. The [plugin manifest](https://code.claude.com/docs/en/plugins/manifest-reference) lists no status line field, and it would replace the user's own. |
| Hooks | `context_window.context_window_size`, 2.1.345 or later, on tool, permission and stop events | Only on resume or fork (`SessionStart`) and on a model switch (`PreModelSwitch`, `PostModelSwitch`), as `context_tokens`. Not on tool or stop events. | The two values come on different events. `context_tokens` includes the last response's output, and is `0` on a switch before the first response. Needs 2.1.251 or later. |
| Session file: `transcript_path` | Not documented | Not documented | Written late, so it can lag. Not recommended. |

Sources: [type declarations](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts), [status line docs](https://code.claude.com/docs/en/statusline), [hooks docs](https://code.claude.com/docs/en/hooks#common-input-fields).

Free space is `window - tokens`. It is as old as the last response.

### What already holds back tool definitions

**Tool search, on by default.** Only tool names and server instructions load at the start. It is off, or falls back to loading everything, with `ENABLE_TOOL_SEARCH=false`, on models older than the Claude 4 family, and on some hosted setups. ([Docs](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search))

A server can mark one tool to load at the start with `_meta["anthropic/alwaysLoad"]`.

Claude Code also has its own experimental [Code Mode](https://code.claude.com/docs/en/code-mode), off by default.

## Codex

Codex runs in the terminal, in an IDE extension and in the ChatGPT desktop app. The answers differ.

### Panel

- **ChatGPT desktop app: yes.** A plugin's MCP server can add a conversation panel (`"type": "thread"`) or a sidebar app (`"type": "global"`) under `_meta["openai/ui"].entrypoints`. The user opens the panel. ([Docs](https://developers.openai.com/plugins/build/extensions), [specification](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md))
- **Terminal: no.** The only entrypoint that the terminal reads is `statusline` ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/statusline_provider/descriptor.rs)). A feature named `enable_mcp_apps` exists, but it is marked "under development" and off (tested with `codex features list`).
- **IDE extension: no.** It doesn't support plugins ([docs](https://learn.chatgpt.com/docs/plugins)). It can still use an MCP server that the user adds, so it needs the local web page.

### Context size and free space

**Two sources, with different reach.** A plugin hook gives the tokens in use. Only a status line gives the window size as well.

#### Tokens in use: the `PostModelRequest` hook

This hook runs after each model request and gets `model` and `token_usage` ([docs](https://learn.chatgpt.com/docs/hooks)). A plugin can bundle it. A hook of type `mcp_tool` calls a tool on our own MCP server, so no script is needed. Hooks are on by default (tested with `codex features list`).

**Tested with a mock model:** a local plugin with this hook and its own MCP server was installed in the CLI. The server received the same counts that the mock sent. In this section, "tested" means this setup. The working part was:

```json
{
  "type": "mcp_tool",
  "server": "our-server",
  "tool": "record_usage",
  "input": {
    "kind": "${kind}",
    "session": "${session_id}",
    "thread": "${thread_id}",
    "model": "${model}",
    "usage": "${token_usage}"
  }
}
```

`usage.total_tokens` is the number to use. The status line's `used_tokens` is the same count from the last response ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/tui/src/chatwidget/statusline_state/usage.rs)).

- **The user must review and trust the hook,** in `/hooks` in the CLI, or **Settings > Hooks** in the desktop app (docs). In the test, an untrusted hook was skipped and `codex exec` said nothing about it. The working runs used `--dangerously-bypass-hook-trust`, so the trust screen itself was not tested.
- **It gives no window size.** The user must supply that, or pick our status line.
- **There is no value before the first response.** After compaction, the last value is out of date until the next response.
- **`token_usage` can be `null`,** for example after a cancelled request (tested). Keep the last good value.
- **Count only `kind` equal to `sampling`.** Compaction fires the hook too, with `foreground_compaction` (tested).
- **Count only the main conversation.** Subagents fire the hook too. Their `thread_id` differs from `session_id`, and in the main conversation the two match (tested).
- **Don't put `${agent_id}` in the input.** It is missing in the main conversation, and a missing field makes an `mcp_tool` hook fail before the call (tested, [source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/hooks/src/engine/mcp_runner.rs)).
- **`kind` and `thread_id` are not in the docs.** Both come from the [source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/hooks/src/events/model_request.rs) and were present in the test, but they may change. The docs do say that subagent hooks use the parent's `session_id`.
- **`mcp_tool` hooks run synchronously** (docs), so our tool must answer fast.

**Where it works:** the CLI, and by the docs local threads in the desktop app. Cloud orchestration doesn't support plugin hooks (docs). The IDE extension doesn't support plugins, and whether hooks from the user's own `hooks.json` run there is not confirmed.

#### Window size: a status line provider

This is the only supported source found for the window size, and it gives the tokens in use too. It is needed only to avoid asking the user for the size. It is new, stable and on by default (tested: `tui_extensions_statusline`). An MCP server, which a plugin can supply, marks one tool as a status line. Codex then reads that server's resource and sends the state with each read. ([Source, bundled guide](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/skills/src/assets/samples/create-statusline/SKILL.md))

The state is in `params._meta["com.openai/codex-statusline-state"]`:

- `thread.usage.context.context_window_size`
- `thread.usage.context.used_tokens`
- `thread.usage.context.used_percentage`

Limits, all from the source and not run:

- **The user must pick it** in `/statusline`. It takes the place of the built-in footer.
- **All three fields are optional.** Before the first response, the size is known only if the user set `model_context_window`.
- **The size is not the advertised one.** Codex reports the usable part, 95% by default. For a 272,000 token model that is 258,400.
- **It updates** 300 ms after a change, and one second after the last read.
- It works in the terminal only.

| Other source | Window size | Tokens in use |
|---|---|---|
| Hooks | No. They give `model` only ([docs](https://learn.chatgpt.com/docs/hooks)). | Yes, through `PostModelRequest`, as above |
| Session file | In `token_count` events (source) | In the same events. The docs say that the format "isn't a stable interface for hooks and may change over time". |
| App server: `thread/tokenUsage/updated` | Yes, may be empty | Yes. Only for a program that runs Codex, not for a plugin. |
| Data sent with an MCP tool call | Not found in the source | Not found in the source |
| MCP Apps panel | Not in the standard's host data | Not in the standard's host data |

Window sizes in the 0.180.0 catalog run from 272,000 to 500,000 tokens. Most models have a higher maximum of 872,000, which the user can choose. (Tested with `codex debug models --bundled`.) A fixed table would therefore be wrong for some users.

### What already holds back tool definitions

**Always on when the model supports tool search.** The setting that turned it off was removed (tested: `tool_search_always_defer_mcp_tools` is "removed", value true). Every model in the bundled catalog supports it (tested). Without support, all definitions load ([source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/mcp_tool_exposure.rs)).

**Codex already uses its own code mode.** Fourteen of the fifteen models in the catalog are marked `code_mode_only` (tested). The [source](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/core/src/tools/mod.rs) uses that mark even while the `code_mode` feature is off. In this mode the model writes JavaScript that calls the tools, and held-back tools are found through a list named `ALL_TOOLS`. No live session was run to confirm it, and the catalog that Codex downloads may differ. Our own code mode may save little here, which [issue #198](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/198) should measure first.

## Antigravity

Antigravity has a desktop app, a terminal CLI and an IDE. The answers differ.

### Panel

- **App: yes.** It supports MCP Apps, which are web pages supplied by an MCP server or plugin. Set `_meta["com.google.antigravity/ui"].entrypoints` to `aux_pane` for the side panel or `global` for a full page. ([Docs](https://antigravity.google/docs/mcp-apps/))
- **CLI, IDE and editor extensions: no.** The same docs list the App only, and say that other clients run the tools as plain text. They need our local web page.

Points for the picker in the App:

- The panel opens from a menu, or by itself after the agent calls the tool.
- The page runs in a locked frame with no stored data. It should call our server's tools, not load the local web page.
- A page can have four tool calls running at once.
- The App sends no notice when a panel closes, so save each choice at once.

### Context size and free space

**App, IDE and editor extensions: not available to a plugin.** Hooks give the model name, not the size or tokens ([docs](https://antigravity.google/docs/hooks/)). The App can show the user a [context indicator](https://antigravity.google/docs/settings/), so the user can read the number there and type it in.

**CLI: yes, through a script.** The CLI sends JSON to a `statusLine` or `title` command ([docs](https://antigravity.google/docs/cli/statusline/)). It includes:

- `context_window.context_window_size`, which is `0` when unknown
- `context_window.current_usage`, which is empty before the first response
- `context_window.total_input_tokens` and `total_output_tokens`
- `context_window.used_percentage` and `remaining_percentage`

Limits:

- **The user must add it to the CLI's settings.** The [list of plugin parts](https://antigravity.google/docs/build-plugins/) has no status line. `stack_with_default` keeps the built-in one. A status line script the user already has would need to be combined with ours.
- **Which tokens are in the window now is not confirmed.** In the documented example, the totals add up to 149,318 tokens and `current_usage` adds up to 84,585. The percentage shown matches the totals, but the example is from 1.4.5, before the percentage changed. Test this in a session before using it.
- **The same JSON holds the account's email address.** Our script must read only the context and conversation fields, and must not log the rest.

Editors that run `agy acp` are sent the size and tokens. That goes to the editor, not to a plugin. The `transcript.jsonl` file is documented as a path only, so whether it holds token counts is not confirmed.

### What already holds back tool definitions

**Lazy loading, on by default.** The prompt lists tool names only. The agent reads a tool's definition from a file on disk, then calls it through `call_mcp_tool`. ([Docs](https://antigravity.google/docs/mcp/#tool-loading-lazy-vs-eager))

- `"eager": true` in `mcp_config.json` loads one tool's definition at the start.
- If the files can't be written, every tool on that server loads at the start.

## Pi

Everything here is from the docs and code inside the 1.12.0 npm package. The same files are in the [public repository](https://github.com/earendil-works/pi/tree/v1.12.0). Nothing was run.

### Panel

**Yes, in the terminal.** An extension draws its own screen with `ctx.ui.custom()`. That screen takes the place of the editor until it closes. An overlay on top of the conversation is possible but marked experimental.

- Check that `ctx.mode` is `"tui"` first. In RPC mode, `custom()` returns nothing. In JSON and print modes there is no interface.
- `ctx.ui.select()` and `ctx.ui.confirm()` also work in RPC mode.
- MCP Apps are not drawn.
- MCP servers can't ask the user questions in Pi, so approvals must go through the extension.

### Context size and free space

`ctx.getContextUsage()` gives `contextWindow`, `tokens` and `percent` at any time. `ctx.model.contextWindow` gives the size alone, and the `model_select` event tells an extension that the model changed.

- **Tokens are partly estimated.** Pi uses the last response's count and estimates later messages.
- **Just after compaction,** `tokens` and `percent` are `null` until the next response. The size is still given.
- **With no model or no known size,** the whole result is missing.
- **A custom model may report a guess.** If its settings leave out `contextWindow`, Pi uses 128,000, and nothing marks it as a default.
- An MCP server alone doesn't get these values. Add a small extension.

### What already holds back tool definitions

**Pi 1.12.0 has MCP support and code mode built in.** Each server has an `exposure` setting ([docs](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/mcp.md)):

| Setting | What the model sees |
|---|---|
| `codemode` (default) | No definitions. Scripts find and call the tools. |
| `deferred` | No definition until `tool_search` finds the tool |
| `direct` | The full definition, from the start |
| `hidden` | Nothing |

An extension can use the same settings for its own tools. Our code mode may have little to add here too.

## Still to Test

These need a live, signed-in session:

1. Claude Code: draw a pane and read `$.session.usage()`, then compare it with `/context`.
2. Codex CLI: trust the plugin hook in `/hooks`, run it against a real model, and compare its count with the status line. Then pick a status line provider and check the fields before and after the first response. Check that the process that gets the state is the one that serves our tools.
3. ChatGPT desktop app: open a conversation panel from a local plugin, and check that the plugin hook runs in a local thread.
4. Antigravity CLI: compare the token fields with `/context`, and check version 1.6.5 against the docs.
5. Antigravity App: open a side panel from a local plugin.
6. Pi: open a keyboard screen and read the usage before the first response, during a session and after compaction.
7. All four: open the local web page from the MCP server with the agent's sandbox on.
