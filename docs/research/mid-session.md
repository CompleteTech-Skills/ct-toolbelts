# Mid-Session Loading: The Combined Result

Combines the four agent tests for [issue #46](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/46), December 29, 2026.

## Answer

**The design works, but not the same way in every agent.** Tools can be added and removed mid-session in three of the four. Codex ignores the change with its default settings. No agent turned a plain `skill://` resource into a skill. Six fixed tools avoid the difference.

| Agent and version | Tools from the server | Skills from the server | Details |
|---|---|---|---|
| Claude Code 2.1.358 | **Works** | **Works with a step.** Interactive sessions need the MCP Skills extension. Headless sessions need a folder. | [Claude Code](mid-session-claude-code.md) |
| Codex CLI 0.180.0 | **Does not work** by default. It works with a flag marked "under development". | **Does not work** | [Codex](mid-session-codex.md) |
| Antigravity CLI 1.6.5 | **Works** | **Does not work.** A file in the project does, from the next turn. | [Antigravity](mid-session-antigravity.md) |
| Pi 1.12.0 | **Works** | **Works with a step.** It needs a small Pi extension. | [Pi](mid-session-pi.md) |

The Antigravity desktop app was not tested.

## Delivery Method

**Every agent gets the same six tools, and the list never changes.** They are listed in [Decisions](../decisions.md#fixed-tools). Loading a belt returns its tools and skills as text, so nothing depends on an agent noticing a change. This was tested in all four agents, in [Six Fixed Tools](fixed-tools.md).

An earlier version of this page proposed to also list belt tools under their own names in the agents that notice changes. The tests showed no gain, so that is dropped.

If the fixed tools ever fail in an agent, the last step is a new or resumed session with the belt already loaded.

## Rules for the Server

These hold in all four agents:

1. **Refuse calls to an unloaded tool.** Calls to a removed tool reached the server in every agent.
2. **Keep the loaded belt on disk.** A resumed Codex session and a Pi reload both start a new server process.
3. **Say what is loaded and what is gone.** Models sometimes named a removed skill or missed a new one.
4. **Ask for approval for each belt tool.** With a fixed "run a belt tool" tool, the agent's own question covers all of them, as it does in [code mode](../decisions.md#code-mode).

## What Does Not Hold

| Today's plan | What the tests show | Proposed change |
|---|---|---|
| The server adds and removes tools in every agent | Codex keeps its old list until a restart | Use the fixed tools in every agent |
| Skills arrive through the server in every agent | Only Claude Code does this, and only in interactive sessions | Return skills as text from a fixed tool |
| Unloading frees the context | In Claude Code, a tool definition the model has loaded stays, and so does a used skill | Say what stays. The [load score](../decisions.md#what-the-load-score-counts) keeps counting it |
| Pi needs `/reload` to pick up a skill | A Pi extension can add one without it | Correct the spec |

## Issues This Changes

- [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86): the fixed tools and the server rules.
- [#87](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/87) and [#88](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88): skills and tools through the fixed tools.
- [#92](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92): what unloading can't clear.
- [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103): approval for each tool behind a fixed tool.
- [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122) to [#126](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/126): the adapter contract and the four adapters.
