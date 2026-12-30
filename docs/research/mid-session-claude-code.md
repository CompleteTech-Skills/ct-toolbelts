# Mid-Session Changes in Claude Code

Result for [issue #42](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/42). Tested on December 29, 2026 with Claude Code 2.1.358.

## Answer

A local MCP server can add and remove **tools** in the middle of a Claude Code session, in both headless and interactive mode. A local MCP server can also add and remove **skills** mid-session, but only in interactive mode, and only through the MCP Skills extension. A plain `skill://` resource does not become a skill. Headless mode needs a skill folder instead.

| Question | Headless (`claude -p`) | Interactive terminal |
|---|---|---|
| Asks for the tool list again after `tools/list_changed` | Yes, within 3 ms for the first notice, see [Repeated Notices](#repeated-notices) | Yes, within 15 ms for the first notice, see [Repeated Notices](#repeated-notices) |
| Model can call the new tool in the same turn | Yes | Yes |
| Model can call the new tool in the next turn | Yes | Not tried; the tool stayed listed |
| Removed tool stops working | Yes, Claude Code blocks the call in the same turn | Yes, but a very early call can slip through. A call 0.6 s after removal went to the server, which refused it. Calls 2.3 s and 62 s after removal were blocked by Claude Code |
| Removed tool's definition leaves the context | No, if the model had loaded it. If not, it was never there. See [Removal](#removal) | Same as headless (debug log) |
| Plain MCP resource becomes a skill | No | Not seen. It showed up only as a resource |
| Skill from the MCP Skills extension appears mid-session | No | Yes, in the same turn when named. The model often did not accept it from the notice alone, see [Whether the Model Accepts the New Skill](#whether-the-model-accepts-the-new-skill) |
| Skill written to a watched folder appears mid-session | Yes, after about 2 seconds | Documented, not tested here |
| Text of a used skill stays after removal | Yes | Yes |

All rows are tested here unless the cell says otherwise.

Three results matter most for the design:

- **Unloading does not give back what the model has already loaded.** With tool search on, which is the default, a tool the model never loaded adds only its name and a short notice. No definition is kept after removal. A tool the model has loaded keeps its definition after removal. A used skill's text also stays. With tool search off, every added tool's definition enters the request and appears to stay.
- **The order of messages matters.** If the server sends `list_changed` first and answers the load call about a second later, the model is told about the new items on its very next step, in both modes.
- **The load reply should name the new skills.** Without that, the model denied having the new skill in 3 of 4 interactive runs, although Claude Code had just told it.

## Method

- **Agent:** Claude Code 2.1.358 on Linux x64, Node.js 22.23.5, model Claude Haiku 5.5.
- **Server:** the probe from [issue #41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41), `experiments/stdio-list-probe.ts` at commit `e412233`, unchanged. Its own two tests pass.
- **Logging:** a small pass-through program between the agent and the server wrote each message with a time. It changed nothing.
- **Headless:** `claude -p` from a temporary folder with streaming JSON in and out, so several turns shared one session. The server came only from `--mcp-config` with `--strict-mcp-config`. User settings were not loaded. Only the probe's tools, and in one run the two MCP resource tools, were allowed in advance.
- **Interactive:** the same version in a terminal with no window, in manual permission mode, started in a checkout of this repo. Notices to the model were read from the session transcript.
- **No permission bypass** was used in any run.

The unchanged probe can't test two things, so patched copies were used for those. The patches are not in this repo.

| Copy | Change |
|---|---|
| Folder | Also writes and deletes `belt-dummy/SKILL.md` in a skill folder. A variant waits 4 seconds before it answers. |
| Skills extension | Answers `server/discover` for MCP revision 2026-07-28, declares `io.modelcontextprotocol/skills`, and answers `skills/list`, `skills/get` and `subscriptions/listen`. |
| Notify first | The skills extension copy, but it sends `list_changed` and then waits 1 second before it answers the call. |
| Named reply | The skills extension copy, but its answer also says "New skill you can use now: probe:dummy". |
| Extra notices | The unchanged probe, plus six timed `tools/list_changed` notices. |

## Tools

### Adding

Tested here. Headless, unchanged probe, one turn. `C>S` is Claude Code to server. Messages are trimmed.

```text
17:10:28.639 C>S tools/call add_dummy_tool
17:10:28.640 S>C "dummy tool added"
17:10:28.640 S>C notifications/tools/list_changed
17:10:28.643 C>S tools/list
17:10:28.643 S>C [add_dummy_tool, remove_dummy_tool, add_dummy_skill, remove_dummy_skill, dummy_tool]
17:10:30.264 C>S tools/call dummy_tool
17:10:30.264 S>C "dummy tool called"
```

The next user turn called `dummy_tool` again and got the same answer.

By default Claude Code uses tool search. It gives the model only tool names, and the model loads a definition when it needs one. Before the change, a search for `dummy_tool` found only the add and remove tools. After it, the search found `dummy_tool`. The result was the same with tool search turned off (`ENABLE_TOOL_SEARCH=false`), where the model called the new tool directly.

### When the Model Is Told

Tested here. The new list can arrive just after Claude Code has already built its next request. The model is then told one step late. In one interactive run, the tool was added and then removed at once, and the notice that it had been added arrived after it was gone.

With the notify-first copy, the notice came in time in both modes, and the model named the new tool without searching:

```text
17:16:56.879 model calls add_dummy_tool
17:16:57.886 result  "dummy tool added"
17:16:57.888 notice  tools added: [mcp__probe__dummy_tool]
```

### Repeated Notices

Tested here in both modes with the extra notices copy. The first notice is answered within milliseconds. Further notices within about 1 second are merged into one refresh at the end of that second. Interactive run:

```text
17:24:12.173 S>C notifications/tools/list_changed
17:24:12.174 C>S tools/list
17:24:12.265 S>C notifications/tools/list_changed
17:24:12.565 S>C notifications/tools/list_changed
17:24:12.865 S>C notifications/tools/list_changed
17:24:13.175 C>S tools/list
```

So a server that changes its list twice in quick succession can wait up to about 1 second for the second refresh. Only `tools/list_changed` was tested this way.

### Removal

Tested here. After `remove_dummy_tool`, Claude Code asked for the list again. In headless mode it then stopped the next call itself, in the same turn and in later ones. The call never reached the server:

```text
Error: No such tool available: mcp__probe__dummy_tool. Its MCP server 'probe'
is connected but does not offer this tool here. Continue without it.
```

Interactive mode gave the same error, but not at once. Three calls were tried after a removal:

| Run | Call after removal | Result |
|---|---|---|
| Unchanged probe, same turn | 0.6 s | Went to the server, which answered "Unknown tool or tool is not present" |
| Notify first, same turn | 2.3 s | Blocked by Claude Code |
| Unchanged probe, two turns later | 62 s | Blocked by Claude Code |

In the first run, Claude Code had already fetched the new list, but the model had not yet been told that the tool was gone. In the other two it had. In a fourth run the model was told the tool was gone and declined to call it. The server must refuse a removed tool itself.

**With tool search on**, what stays depends on whether the model had loaded the tool. The debug log shows it, in both modes:

| Before removal | Debug log after removal |
|---|---|
| Added, never loaded | `2/4 deferred tools included`, and no "departed" line |
| Added and loaded with a tool search, never called | `keeping 1 departed deferred tool(s) declared` |
| Added, loaded and called | `keeping 1 departed deferred tool(s) declared` |

The counts in the first row are from the headless run. A tool that was never loaded leaves only its name and the short notices that it came and went. The "departed" line was still there on the last request of each run, up to 62 s after removal in interactive mode and about 2.5 s in headless mode. Longer sessions and automatic summarizing were not tested.

**With tool search off**, tested only in headless mode, every added tool's definition enters the request, and the token counts suggest it stays. Adding the tool made the whole request miss the prompt cache. Removing it did not, and the request did not shrink. Adding the same tool a second time did not miss the cache either. When asked after the removal, the model still listed the tool.

| Step, tool search off | Read from cache | Written to cache |
|---|---|---|
| First request after adding | 0 | 8,507 |
| First request after removing | 8,736 | 101 |

That the definition stays with tool search off is worked out from these numbers. The raw requests were not captured. With tool search on, adding the tool did not cause a cache miss.

## Skills

### As a Plain MCP Resource

Tested here with the unchanged probe. The resource did not become a skill in headless mode. The Skill tool answered `Unknown skill: probe:dummy`.

The text can still reach the model if the model asks for it. `ReadMcpResourceTool` returned the full `SKILL.md` in headless mode, but only because the prompt gave the address. `ListMcpResourcesTool` answered "No resources found", because headless mode ignored `resources/list_changed`. In interactive mode, Claude Code asked for the resource list again and the resource was listed.

This matches the vendor's documentation: with `-p`, Claude Code [refreshes only the tool list](https://code.claude.com/docs/en/mcp#dynamic-tool-updates). The MCP standard also says a host must not treat a resource as a skill [only because of its address](https://modelcontextprotocol.io/extensions/skills/overview).

### Through the MCP Skills Extension

Tested here in interactive mode with the skills extension copy. The server started with no skills.

```text
17:15:18.545 C>S tools/call add_dummy_skill
17:15:18.545 S>C "dummy skill added"
17:15:18.545 S>C notifications/resources/list_changed
17:15:18.551 C>S skills/list
17:15:18.552 S>C [skill://dummy/SKILL.md]
             model calls Skill "probe:dummy" in the same turn
             screen: Use skill "probe:dummy"?  1. Allow once
                     2. Allow this version (saved in your user settings)  3. Deny
```

- **Trigger:** `resources/list_changed` makes Claude Code call `skills/list` again. The extension has no notification of its own.
- **Approval:** the user is asked the first time. After "Allow once", the skill loaded and the model gave the codeword from its text.
- **Notice:** Claude Code adds a line with the skill's name and description to the conversation. The model does not always accept it, see below.
- **Removal:** the Skill tool answered `Unknown skill: probe:dummy` in the same turn and the next one. The model got no notice that the skill had gone.
- **What stays:** two turns after removal, the model still quoted the skill's instructions word for word.

In headless mode, the same server was never asked for `skills/list`, and the skill was unknown in both turns.

#### Whether the Model Accepts the New Skill

Tested here in interactive mode. The skill was callable when the prompt named it. The notice alone was often not enough. After the skill was added, the model was asked to list its `probe:` skills without calling anything. The notice naming `probe:dummy` was in the conversation every time.

| How the server answered the add call | Model named `probe:dummy` |
|---|---|
| Answer first, "dummy skill added". The notice came with the next prompt | 1 of 4 runs |
| Answer first, and the answer named the skill | 3 of 3 runs |
| Notify first, "dummy skill added". The notice came with the answer | 4 of 4 runs |

In the three misses the model answered "NONE". It had seen the notice and rejected it:

```text
The block in your message lists `probe:dummy`, but that doesn't match the skill
list I was given, so I haven't treated it as a registered skill.
```

In one of the four notify-first runs the question was part of the same prompt. In the others it came in the next turn. In two of the three runs where the answer named the skill, the model still doubted the notice and relied on the answer. These are small samples from one small model.

Vendor's documentation, not tested here: MCP skills need [2.1.331 or later](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers), a recent model, and a direct connection to Anthropic with feature flag fetching on. The connection rule [does not apply on a supported cloud provider](https://code.claude.com/docs/en/mcp#requirements-for-skills-from-mcp-servers): Amazon Bedrock, Claude Platform on AWS, Google Cloud's Agent Platform, Claude Models on Google Cloud, or Microsoft Foundry. There, MCP skills need 2.1.347 or later and are off until an administrator turns them on. They are not supported in `claude -p`, GitHub Actions or the Agent SDK. For Team and Enterprise sign-ins they are off until the organization turns them on, and that default changes on January 21, 2027. A server can show up to 100 skills.

### Through a Skill Folder

Tested here in headless mode with the folder copy. Claude Code watches `.claude/skills` in the project and in a folder passed with `--add-dir` at launch.

| Case | Result |
|---|---|
| Folder exists at launch, server answers at once | Unknown in the same turn, works in the next turn |
| Folder exists at launch, server waits 4 s before answering | Works in the same turn |
| `--add-dir` folder outside the project, server waits 4 s | Works in the same turn |
| `.claude/skills` does not exist at launch, server waits 4 s | Unknown in the same turn |
| `.claude/skills` does not exist at launch, added between turns | Missing from the next turn's list, works in the turn after |

From writing the file to a loaded skill took 2.1 to 2.2 seconds:

```text
17:11:51.277 server has written belt-dummy/SKILL.md
17:11:52.095 model calls Skill: Unknown skill
17:11:53.063 Detected skill change: .claude/skills/belt-dummy/SKILL.md
17:11:53.364 Loaded 1 unique skills
17:11:53.775 next turn, model calls Skill: Launching skill: belt-dummy
```

Removal takes the same time. A call 0.7 s after the file was deleted still worked. Later calls answered `Unknown skill`. The model was not told that the skill had gone, and in one run it still listed the skill when asked.

The `--add-dir` folder loads skills only when project settings are on, which is the default. With them off, Claude Code saw the change and loaded nothing. The vendor's documentation [says the same](https://code.claude.com/docs/en/skills#skills-from-additional-directories).

### What Remains After a Used Skill Is Removed

Tested here for all three routes: the resource text and the folder skill in headless mode, and the extension skill in interactive mode. In each case the model quoted from the text after removal, without calling anything. The vendor's documentation says a used skill's content [stays for the rest of the session](https://code.claude.com/docs/en/skills#skill-content-lifecycle). When a long conversation is summarized, up to the first 5,000 tokens of each used skill are carried over. That part was not tested here.

## Headless and Interactive

| Behaviour | Headless | Interactive |
|---|---|---|
| Refreshes tools on `tools/list_changed` | Yes | Yes |
| Refreshes resources on `resources/list_changed` | No | Yes |
| Calls `skills/list` | No | Yes, at connect and after `resources/list_changed` |
| Asks the user before an MCP skill loads | Not reached | Yes |

The interactive runs used the terminal only. The VS Code extension, the desktop app and cloud sessions were not tested.

## What This Means for Belts

Loading a belt mid-session works in Claude Code. The design holds, with these conditions:

1. **Deliver tools through the local server** and send `tools/list_changed`. No restart is needed.
2. **Notify first, answer second.** Change the whole belt, then send one `tools/list_changed` for all of it, and one `resources/list_changed` if it has skills. Wait for the agent's new list request, then answer the load call. Set the wait limit clearly above 1 second, because a refresh can be held back for about that long. The only wait tested was a fixed 1 second.
3. **Deliver skills through the MCP Skills extension** in interactive sessions, and name the new skills in the load reply. A `skill://` resource alone is not enough. The server must support MCP revision 2026-07-28 and the older handshake.
4. **Expect a second question.** Claude Code asks about each MCP skill itself, on top of the approval in Tool Belts.
5. **Count what was loaded, not the whole belt.** With tool search on, the load score should keep counting tool definitions the model has loaded and skills it has used, even after the belt is unloaded. Tools it never loaded can come off the score. With tool search off, keep counting every tool in the belt. The server is not told when the model loads a definition, only when it calls the tool, so counting called tools gives a lower limit. The picker should say what stays and offer a new session. This is advice for after an unload. The [recorded decision](../decisions.md#what-the-load-score-counts) counts every item Tool Belts loaded.
6. **Refuse removed tools in the server.** Don't rely on the agent to stop an early call.

### Fallback

Use this order when the Skills extension is missing or off:

1. **A skill folder only Tool Belts writes to**, passed with `--add-dir` at launch. This works in headless mode and leaves the project alone. Wait about 3 seconds after writing before answering the load call. It needs control of the launch command.
2. **The project's `.claude/skills` folder.** The folder must exist before the session starts for a skill to work in the same turn. It puts files in the user's project, so ask first and clean up after.
3. **Return the skill's text.** The model can read a skill as a resource when it is given the address. The text reaches the model, but it is not a skill: it has no entry in the skill list and no `/` command.

If none of these fits, start a new session with the belt already loaded.

## Limits

- One model, one machine and one to four runs for each case. Most prompts told the model which item to call.
- With the skills extension copy, the model did not accept the new skill from the notice alone in 3 of 4 runs. Whether it would pick a new skill by itself for a matching job was not tested.
- What stays after removal was checked for at most 62 seconds. The definition itself was not seen in a captured request. The finding rests on the debug log and, with tool search off, on token counts.
- One small tool and one small skill. A full belt, a slow server and a remote server were not tested.
- Times are from one machine and will vary.
- In one folder run, the skill loaded but the model declined to follow its text, because the text came from the skill and not from the user. Loading a skill does not make the model obey it.
- Plugins, `/add-dir` during a session, `/reload-skills` and automatic summarizing were not tested.
- The interactive runs relied on MCP skills being on for the account used. Other plans can differ.

## Notes on the Probe

No bug stopped the test. Two things limit it:

- It answers `server/discover` with "Server not initialized". Claude Code then falls back to the older `initialize` handshake, so the unchanged probe tests only that path.
- Its dummy skill is a plain resource with no frontmatter, and it does not declare the Skills extension. It can't show how a real MCP skill behaves.
