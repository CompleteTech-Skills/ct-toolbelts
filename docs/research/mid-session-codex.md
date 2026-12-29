# Mid-Session Changes in Codex

Result for [issue #43](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/43). Tested on December 29, 2026 with Codex CLI 0.180.0.

## Answer

**With default settings, no.** Codex receives `tools/list_changed` from a local MCP server and does nothing with it. A new tool can't be called, and a removed tool stays listed, until the session is restarted.

**With one feature flag, yes for tools.** `mcp_tool_list_changed` makes adding and removing tools work in the same turn. Codex marks the flag "under development", and it is off by default.

**A skill sent as an MCP resource never becomes a skill**, with or without the flag. A skill in a folder does, usually at the start of the next turn. The folder has to exist when the session starts, or [Codex misses later changes](#a-missing-folder-is-a-trap).

| Question | Default | Flag on |
|---|---|---|
| Asks for the tool list again after `tools/list_changed` | No | Yes, before the model's next step |
| Model can call the new tool in the same turn | No | Yes, from the next script on |
| Model can call the new tool in the next turn | No | Yes |
| Removed tool is gone for the model | No. It stays listed, and a call gets the server's error | Yes, in the same turn |
| Skill resource appears in the skills list | No | No |
| Model can list and read the skill resource if told to | Yes | Yes |
| Skill added to a folder that existed at the start appears | Next turn, or up to about 10 seconds late if another skill change was made just before. Not the same turn | Not tried |
| Skill removed from a folder that existed at the start disappears | Next turn, with the same possible delay | Not tried |
| Skill changes in a folder created during the session | The first added skill appears on the next turn. Later additions and removals are missed | Not tried |

Every cell is tested here unless it says "Not tried".

For Tool Belts, this means **a belt can't rely on `list_changed` in Codex 0.180.0**. A [fixed set of belt tools](#fallback) worked with default settings and is the proposed route.

## When a Restart Is Needed

All rows are for default settings.

| Change | Restart needed? |
|---|---|
| Tool added by a server | Yes |
| Tool removed by a server | Yes, for the list to be right. Expected, as a new process reads the list again, but only adding was tested across a restart. The server can refuse calls at once |
| Skill added or removed, `.agents/skills` existed at the start | No. It shows on the next turn, or up to about 10 seconds late if another skill change was made just before |
| First skill added, `.agents/skills` created during the session | No. It appears on the next turn |
| Any later skill added or removed in that new folder | Yes. The old list was still in use 15 seconds later. Resuming the session in a new process fixed it |

"Restart" can keep the conversation. `codex exec resume` and `codex resume` both continued the same session, started a new server process and showed the new tool. The server must save its own state for this to work, because the old process is gone.

The vendor's documentation says Codex detects skill changes by itself, and "If an update doesn't appear, restart Codex" ([Build skills](https://learn.chatgpt.com/docs/build-skills)). The page does not mention skills delivered by an MCP server.

## Method

- **Agent:** Codex CLI 0.180.0 on Linux x64, Node.js 22.23.5.
- **Server:** the probe from [issue #41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41), `experiments/stdio-list-probe.ts` at commit `e412233`, unchanged. Its own two tests pass.
- **Logging:** a pass-through program between Codex and the server wrote each message with a time. It changed nothing.
- **Settings:** the server came only from `-c mcp_servers...` overrides, in an empty temporary folder.
- **Approvals and sandbox:** approvals were on-request in all runs. The sandbox was the default for the folder. It was read-only in the app server runs and in the headless runs with GPT-6 Luna. It was workspace-write in the interactive runs and in the headless runs with the scripted stand-in, because their Codex home marked the test folder as trusted.
- **Separate Codex home:** every run with the scripted stand-in used a `CODEX_HOME` made for the test, not the normal one. The stand-in was set there as the model provider.
- **What the model can see:** in this version every listed model calls tools from short scripts. `ALL_TOOLS` inside a script is the list the model can call, so each check printed it and then tried the call.

| Mode | How | Model |
|---|---|---|
| App server | `codex app-server`, several turns in one session. The test client accepted approval requests for the test server only | GPT-6 Luna, low effort. The later skill folder checks used a scripted stand-in and no MCP server |
| Headless | `codex exec --json --ignore-user-config`, and `codex exec resume` | GPT-6 Luna, low effort. The skill resource, skills extension and newer protocol checks used a scripted stand-in |
| Interactive | The terminal interface in a pseudo-terminal, with `--no-daemon` | A scripted stand-in on the local machine |

The scripted stand-in answers like a model but always sends the script it is given. It shows what Codex offers and runs. It does not show what a real model would choose to do.

In the app server runs, hooks, plugins and apps were off, to keep other tools out of the test.

### Copies of the Probe

Headless Codex refused the probe's own tools:

```text
MCP tool call cancelled: interactive approval is unavailable in exec mode
```

This is the default approval rule, not a bug in the probe. The probe's tools don't say whether they are read-only, so Codex wants to ask, and headless mode has nobody to ask. Approvals were left alone. Instead, a copy outside this repo adds or removes its tool when a file appears or goes, and marks `dummy_tool` as read-only, which it is. Headless Codex ran that tool without asking.

### Feature State

From `codex features list`:

```text
mcp_tool_list_changed      under development  false
mcp_2026_07_28             under development  false
mcp_connection_sharing     stable             true
skill_catalog_deltas       under development  false
code_mode_host             stable             true
deferred_tool_world_state  stable             true
```

The flag was turned on for single runs with `--enable mcp_tool_list_changed`. No saved setting was changed.

## Tools

In the logs, `C>S` is Codex to server and `S>C` is server to Codex. Messages are trimmed. Times are UTC.

### Default

Unchanged probe, app server, four turns:

```text
17:11:06.931 C>S tools/list
17:11:06.932 S>C [add_dummy_tool, remove_dummy_tool, add_dummy_skill, remove_dummy_skill]
17:11:09.358 C>S tools/call add_dummy_tool
17:11:09.358 S>C "dummy tool added"
17:11:09.358 S>C notifications/tools/list_changed
                 (no tools/list; two more scripts and a whole turn pass)
17:11:23.200 C>S tools/call remove_dummy_tool
17:11:23.201 S>C notifications/tools/list_changed
                 (no tools/list until the session ends)
```

In the same turn and in the next one, the call failed inside Codex and never reached the server:

```text
TypeError: tools.mcp__probe__dummy_tool is not a function
```

Removal is the opposite problem. In a headless run that started with the tool present, it was still in `ALL_TOOLS` after removal, and the call went out:

```text
17:14:15.706 S>C notifications/tools/list_changed
17:14:23.017 C>S tools/call dummy_tool
17:14:23.018 S>C error -32602 "Unknown tool or tool is not present"
```

### Flag On

The same four turns, unchanged probe:

```text
17:11:39.135 S>C "dummy tool added"
17:11:39.135 S>C notifications/tools/list_changed
17:11:39.140 C>S tools/list
17:11:39.140 S>C [add_dummy_tool, remove_dummy_tool, add_dummy_skill, remove_dummy_skill, dummy_tool]
17:11:41.946 C>S tools/call dummy_tool        same turn
17:11:41.946 S>C "dummy tool called"
17:11:46.060 C>S tools/call dummy_tool        next turn
17:11:46.061 S>C "dummy tool called"
17:11:50.357 S>C "dummy tool removed"
17:11:50.357 S>C notifications/tools/list_changed
17:11:50.364 C>S tools/list
17:11:50.364 S>C [add_dummy_tool, remove_dummy_tool, add_dummy_skill, remove_dummy_skill]
```

After removal the tool was not listed, and a call failed with `is not a function`, in the same turn and the next.

Details that affect the design:

- **The refresh waits for the model's next step.** When the change came during a 6 second shell command, Codex asked for the list 4.8 seconds later, as the next step began.
- **A running script keeps its old list.** One script that added the tool, waited 2 seconds and looked again saw nothing new. The next script saw it.
- **The model isn't told.** No message about the new tool was added to the session. The model finds it only by looking in `ALL_TOOLS`, so the load result should name the new tools.
- **Tool definitions were not in the opening context.** The session's opening tool list and instructions held the server's own instructions line, but none of its tool definitions. They entered the conversation when a script printed them.
- **The newer protocol also works.** A copy that answers `server/discover` with protocol 2026-07-28 got the same refresh over stdio.

### Asking Codex to Reload

The app server has a `config/mcpServer/reload` request. With default settings it returned success, but no new `tools/list` followed and the model still did not see the tool. The same app server's `mcpServerStatus/list` did show the new tool, because it started a second server process to ask. A status screen can therefore show a tool that the model can't call.

## Skills

### As an MCP Resource

Codex ignored `resources/list_changed`. It asks for resources only when the model calls `list_mcp_resources`, and that call always goes to the server, so the answer is current. Default settings, unchanged probe:

```text
17:12:21.621 S>C "dummy skill added"
17:12:21.621 S>C notifications/resources/list_changed
                 (no resources/list until the model asks)
17:12:24.728 C>S resources/list
17:12:24.728 S>C [skill://dummy/SKILL.md]
17:12:30.453 S>C "dummy skill removed"
17:12:32.173 C>S resources/list
17:12:32.173 S>C []
17:12:32.176 C>S resources/read skill://dummy/SKILL.md
17:12:32.176 S>C error -32002 "Resource not found"
```

`read_mcp_resource` returned the full text while the resource was there. It was still not a skill: asked to use `$dummy-skill`, the model answered that it was not in its skills list. The lists Codex sent to the model did not contain it either.

A copy of the probe that offered the MCP skills extension (`io.modelcontextprotocol/skills`) got no `skills/list` request, with and without `mcp_2026_07_28`. The 0.180.0 source has no use of that extension outside the MCP library it links to.

### As a Folder

This is the real route. Codex rebuilds the skills list at the start of a turn, and if it changed, sends the model the whole list again. Run with GPT-6 Luna and `.agents/skills` present from the start:

```text
17:17:41.309 skills list sent, heron-note absent
17:17:42.1   folder .agents/skills/heron-note added
17:17:43.113 skills list sent, heron-note present      next turn
17:17:43.918 folder removed
17:17:44.929 turn starts, no new list                  1 second later: still listed
17:17:52.103 skills/changed notification
17:18:01.228 skills list sent, heron-note absent       next turn after that
```

- **Same turn:** a skill added during a 9 second command was not listed in that turn. It was listed in the next.
- **The delay:** it applies to additions and removals. Codex acts on folder changes at most once every 10 seconds. The source sets this limit, and the notifications in the log were 10 seconds apart. The first change after a quiet period counts at once. A second change soon after it waits.
- **Several skills at once:** three skills written together after a quiet period all appeared on the next turn. Write all of a belt's skill folders at once, not one by one.
- **What stays:** the earlier lists, and the text of any skill already read, stay in the conversation.

The delay, in a run with the scripted stand-in. The folder existed and was empty at the start:

```text
17:32:27.938 one added
17:32:27.939 skills/changed notification
17:32:28.960 turn starts, list has one
17:32:28.968 two added
17:32:29.985 turn starts, list has one               1 second later: two is missing
17:32:37.940 skills/changed notification
17:32:41.015 turn starts, list has one, two
```

A removal made 1 second after another removal was late in the same way. A removal after a quiet period showed on the next turn.

#### A Missing Folder Is a Trap

If `.agents/skills` does not exist when the session starts, the first skill added to it appears on the next turn. Later additions and removals in that session were missed. Run with the scripted stand-in:

```text
17:32:27.883 session starts, no .agents/skills
17:32:27.932 one added
17:32:28.957 turn starts, list has one
17:32:28.965 two added
17:32:40.986 turn starts, list has one               12 seconds later: two is missing
17:32:40.994 one removed
17:32:56.018 turn starts, list has one               15 seconds later: still wrong
                 (no skills/changed notification for any of these changes)
```

The source explains it. Codex chooses which folders to watch when the session starts, and leaves out folders that don't exist yet. When the new folder appears, Codex reads it once and keeps that result.

- **What fixes it:** resuming the same session in a new process gave the right list. So did a change in a folder Codex was already watching (`$CODEX_HOME/skills`), but that is a side effect and not something to rely on.
- **What makes it worse:** deleting the whole `.agents/skills` folder was noticed on the next turn. Creating it again with a different skill brought back the old list, which named the deleted skill and not the new one.
- **What avoids it:** create the folder, even empty, before the session starts.

#### Other Skill Folders

**A folder only Codex reads:** Codex 0.180.0 also reads `skills` inside its own home folder (`$CODEX_HOME/skills`, normally `~/.codex/skills`). In the terminal interface, a skill added there appeared on the next turn and went on the next turn after removal, with 12 seconds of waiting before each check. The vendor's page does not list this folder, so it may change. It also applies to every Codex session of that user, not just one.

A program that runs Codex through the app server can also call `skills/extraRoots/set` with a private folder. The skill appeared on the next turn, was used, and went on the turn after the folder was taken away. No shared folder was touched. It is an app server request, so an MCP server can't make it.

## Headless and Interactive

No difference was found in how changes are noticed. The unchanged probe in the terminal interface gave the same results as the app server, with the flag off and on.

| | Headless `codex exec` | Interactive terminal |
|---|---|---|
| Tool added, default | Ignored | Ignored |
| Tool added, flag on | Callable in the same turn | Callable in the same turn |
| Tool removed, default | Still listed | Not tested with a tool present at the start |
| Tool removed, flag on | Gone in the same turn | Gone in the same turn |
| Skill resource | Readable, not a skill | Readable, not a skill |
| Folder skill added and removed | Not tested in one session | Both took effect on the next turn, with 12 seconds of waiting before each check |
| Tool that is not marked read-only | Refused | Asks the user |

The last row is the real difference. In headless mode with default approvals, a belt tool that isn't marked read-only is refused, however it is delivered.

## What It Means for Loading a Belt

1. **Don't depend on `list_changed`.** Send it, because it costs nothing and works where the flag is on. Don't turn the flag on for the user: it is a saved Codex setting and is marked unfinished.
2. **Don't send skills only as resources.** Return the skill's text in the load result.
3. **Unloading is enforced by the server.** By default Codex keeps showing a removed tool, so the server must refuse the call and say why.
4. **Keep belt state outside the server process**, so a resumed session finds the same belt.
5. **If skills go in a folder,** make sure it exists before the session starts, and write all of a belt's skills at once.

### Fallback

The server keeps the same few tools for the whole session: one to load a belt, one to unload it, and one to run a belt tool by name. Loading returns the belt's tool definitions and skill texts as the result.

Tested here with a small stand-in server, default settings, the app server and GPT-6 Luna:

```text
belt_load   -> definition of add_numbers, plus a skill: end a sum with the word HERON
belt_run    -> 42        model's answer: "42 HERON"            same turn
belt_run    -> 3         model's answer: "3 HERON"             next turn
belt_unload -> unloaded
belt_run    -> error     model's answer: "no belt is loaded"
```

Codex asked for the tool list once in the whole session. The tool and the skill both worked in the turn that loaded them.

Costs of this route:

- **Approvals get blunt.** Codex asks about `belt_run`, not about the tool behind it. Codex also offers to remember the answer for the session or for good. From that wording, one "Always allow" would cover every belt tool. That was not tested. Tool Belts has to run its own approval check for each tool.
- **Headless use needs a plan.** `belt_run` can't honestly be marked read-only, so headless Codex refuses it unless the user allows it in advance. How best to do that was not tested.
- **Skill text stays** in the conversation after unload, as it does for any skill that was read.

If the fallback isn't enough for a belt, the second choice is to save the belt and ask the user to run `codex resume`. The third, for skills only, is a folder. `.agents/skills` is shared with Antigravity, so it doesn't fit. `$CODEX_HOME/skills` belongs to Codex, but every Codex session of that user reads it, so it suits pins better than session belts. The [decision on pinned belts](../decisions.md) allows a folder only that agent reads.

## Limits

- One version, one machine, Linux only. The desktop app, the editor extension and Codex Cloud were not tested.
- Most cases ran once or twice. There was no test under load or with several servers.
- The interactive runs used the scripted stand-in, a separate Codex home with the test folder trusted, and `--no-daemon`. Their sandbox was workspace-write, so they differ from the app server runs in more than the interface. The default shared background server was not tested, because other sessions were using it.
- Only a local stdio server was tested. An open report says Codex does not subscribe to tool changes over HTTP with protocol 2026-07-28 ([openai/codex#62681](https://github.com/openai/codex/issues/62681)). Not confirmed here.
- An open report describes the flag's refresh stopping for good after a failed startup, in 0.174.0 ([openai/codex#66039](https://github.com/openai/codex/issues/66039)). Not confirmed here.
- The flag was added in [openai/codex#54656](https://github.com/openai/codex/pull/54656), merged October 16, 2026. No date for turning it on by default was found. Run these checks again on each new Codex version.
