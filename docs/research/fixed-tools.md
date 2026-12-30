# Six Fixed Tools: Test Results

Tested December 29, 2026, for [issue #46](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/46). The design is in [Decisions](../decisions.md#fixed-tools).

## Answer

**The six tools work in all four agents.** Each agent can find, load, use and unload a belt in one session, and nothing depends on it noticing a changed tool list.

**Agents don't always search without being told to.** Antigravity does once its search tool is kept visible. Claude Code searches for a missing tool, but rarely for a skill.

| Agent and version | Tools work | Real model tested | Searches by itself |
|---|---|---|---|
| Claude Code 2.1.358 | Yes | Yes, Haiku 5.5 | For a missing tool, yes. For a house style or a team's way of working, mostly not |
| Antigravity CLI 1.6.5 | Yes | Yes, Gemini Helium Low | Not by default. Yes with `search` marked eager |
| Codex CLI 0.180.0 | Yes | **No.** The account reached its weekly limit | Not known |
| Pi 1.12.0 | Yes | **No.** A scripted stand-in was used | Not known |

The missing tests are [issue #309](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/309). The Antigravity desktop app was not tested.

## The Tools

| Tool | What it does |
|---|---|
| `search` | Finds skills, tools and belts. A belt that fits is always shown, with single items beside it |
| `load` | Loads a belt or one item, and returns its tools and skills as short text |
| `unload` | Unloads one thing, or everything when no name is given |
| `run_tool` | Runs a loaded tool by name |
| `read_skill` | Returns a loaded skill's full instructions |
| `status` | Shows what is loaded and the load score |

The six definitions take about 430 to 540 tokens. Claude Code, Codex and Antigravity hold them back until they are needed.

The test server is in [experiments/fixed-tools](../../experiments/fixed-tools/server.ts). Its catalog is made up, and it uses no network.

## What Changed Between Versions

| Version | Problem found | Fix |
|---|---|---|
| 1 | `search` asked whether the job needs one thing or several. Claude Code said "one" and never saw the belt, 0 of 5 | The question is gone, and a belt that fits is always shown |
| 2 | Loading a belt worked, 10 of 10. Claude Code still did not search by itself, 0 of 10 | The search tool's own description now says when to use it |
| 3 | See below | |

One wording in between passed the house style test 5 of 5, but it was written around that test. It was not used.

## Results of Version 3

Counts are runs that passed.

| Request | Claude Code, default | Claude Code, search always visible | Antigravity, default | Antigravity, search eager |
|---|---|---|---|---|
| Report job that names Tool Belts: loads the belt as one set | 5 of 5 | Not run | 5 of 5 | Not run |
| Same job, no mention of Tool Belts: searches by itself | 0 of 10 | 4 of 10 | 0 of 5 | 5 of 5 |
| Look up a support ticket: searches by itself | 10 of 10 | 5 of 5 | Not run | 5 of 5 |
| "Our release notes": searches by itself | 0 of 10 | 0 of 10 | Not run | 5 of 5 |
| Everyday request that needs nothing: does not search | 10 of 10 | 10 of 10 | Not run | 10 of 10 |

**What this means for Claude Code:**

- It searches by itself when it can't do the job at all, such as looking up a ticket. It did so in 5 of 5 runs even without our instruction, so the instruction is not the reason.
- When it believes it can do the job, it writes a generic text and does not look for the user's own way of doing it. Keeping the search tool visible helped a little with the house style, and not at all with release notes.
- So skills need another route: the user names Tool Belts, the project has a hint, or the belt is pinned.

One search guessed the wrong category, which hid the belt that fitted. A filter must not hide a good match without saying so.

A line in the project's instructions helped with the house style in version 1: 3 of 3 in Claude Code and 3 of 3 in Antigravity. It was not tried with release notes. The line was "When you lack a tool or know-how for a job, search the ct-toolbelts MCP server first."

## Rules for the Server

1. **Refuse a tool or skill that is not loaded.** The server did this every time. After an unload, one Antigravity run of five still followed the skill from memory, and said so.
2. **Keep state for each session, and on disk.** With one shared file, a belt loaded in one session showed up in another in Codex, Antigravity and Pi. A resumed session in a new process found its belt in all four agents.
3. **Check the inputs, and name what is missing.** Models recovered from most mistakes when the error said what was needed.
4. **Keep the server's instructions to one line of 250 characters.** Pi's default mode cuts them there.
5. **Don't list belt tools under their own names too.** It brought no gain. In 2 of 5 Antigravity runs, the model called such a name after the unload.

| Agent | How the server can tell sessions apart |
|---|---|
| Claude Code | Not confirmed. A resumed session worked with its own state file |
| Codex | A thread id comes with each tool call |
| Antigravity | A conversation id comes with each tool call |
| Pi | Nothing is sent. A small Pi extension can start the server with a state file for the session |

## Approval

The agent's own question is about `run_tool`, not the belt tool behind it. Tool Belts has to approve each belt tool itself.

| Agent | What it asks by default | What "always allow" covers |
|---|---|---|
| Claude Code | Every call, including read-only ones. The report job took 7 questions | Every belt tool, now and later |
| Codex | `load`, `unload` and `run_tool` | Every belt tool |
| Antigravity | `run_tool`, `load` and `unload`. In one mode, also `search` and `read_skill` | Every belt tool, but not `load` or `unload` |
| Pi | Nothing | There is no such rule |

**With nobody there,** Claude Code and Codex refuse, and Antigravity ends with an empty answer. The user has to allow the tools in advance.

## Setup for Each Agent

| Agent | What setup should do |
|---|---|
| Claude Code | Offer a one-line hint for the project's instructions, and the permission rules for the six tools |
| Codex | Send server instructions, because they are the only text the model sees at first. Say which permissions headless use needs |
| Antigravity | Mark `search` as eager. It adds about 280 tokens |
| Pi | Register the server from the extension, and show the tools directly |

## Limits

- One small model for each agent, and 1 to 10 runs for each case. Larger models may behave differently.
- The made-up catalog held one belt and a few items. A real one is much larger, so choosing is harder.
- Almost all runs were headless, on Linux.
- The ticket request in Claude Code worked with and without our instruction, so that test says nothing about the wording.
