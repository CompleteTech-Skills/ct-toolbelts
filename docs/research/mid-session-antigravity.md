# Mid-Session Changes in Antigravity

Tested on December 29, 2026 with the Antigravity command line tool (`agy`) 1.6.5 on Linux, for [#44](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/44). The Antigravity app was not tested.

Labels: **Tested** means seen in this test. **Documented** means the vendor says so and links to the page. **Not confirmed** means neither.

## Answer

In the terminal, a local MCP server can add and remove a **tool** in the middle of a session with no restart. It can't add a **skill** through MCP. A skill added as a file does appear, on the next turn.

Antigravity's own lists follow each change. The model's account of them does not always: it sometimes names a removed skill, or misses a new one. See [Removed skills](#removed-skills).

| Question | Tool from the server | Skill as an MCP resource | Skill as a file in the project |
|---|---|---|---|
| Does the agent notice the change by itself? | Yes. It asks for the tool list within about 1 ms. | No. It never asks for the resource list by itself. | Yes, on the next turn. |
| Same turn as the add | The model can call it if it learns the name. The list in its context is still the old one. | Only if told to call `list_resources` and `read_resource`. | Not listed. |
| Next turn after the add | Listed, and callable. | Not listed as a skill or as a resource. | Listed, and it can be used. The model missed it in 2 of 12 adds in one set of runs. |
| Same turn as the removal | Still listed. A call reaches the server and fails. | A direct read fails. | Not tested. |
| Next turn after the removal | Not listed. A call by name still reaches the server and fails. | Still not listed. A direct read fails. | Gone from Antigravity's list. The model still named it after 3 of 28 headless removals and 3 of 9 interactive ones. |
| Restart needed in the terminal? | No | A restart was not tried, and nothing suggests it would help. | No |
| Antigravity app | Not confirmed | Not confirmed | Not confirmed |

All rows except the last are **tested** where they give a result. They were tested in both headless and interactive use, except where a section below says headless only.

## Tools

**(a) After an add.** The server sends `notifications/tools/list_changed`. The agent sends `tools/list` right away, while the turn is still running. From the probe's log, headless:

```text
17:11:01.179Z method=tools/call id=4   name=add_dummy_tool
17:11:01.179Z outbound=notifications/tools/list_changed
17:11:01.179Z method=tools/list id=5
17:11:09.989Z method=tools/call id=6   name=dummy_tool
```

By default Antigravity gives the model tool names only, and the model calls each tool through a built-in tool, `call_mcp_tool` ([documented](https://antigravity.google/docs/mcp)). That gives three results:

- **Same turn, name known:** the call works. Asked to add the tool and then call `dummy_tool`, the model got `dummy tool added` and then `dummy tool called`.
- **Same turn, name not known:** the model's list is out of date. It answered: "No newly added tool is visible in my current tool list yet." When asked to find the new tool in the same turn, it listed Antigravity's schema cache folder, found `dummy_tool.json` there, and called the tool. The agent had updated that folder within about 20 ms of the change. This was one headless run.
- **Next turn:** the model lists `dummy_tool` without calling anything, and can call it.

**(b) After a removal.** The agent asks for the list again in the same way:

```text
17:11:15.168Z method=tools/call id=7   name=remove_dummy_tool
17:11:15.168Z outbound=notifications/tools/list_changed
17:11:15.168Z method=tools/list id=8
17:11:25.492Z method=tools/call id=9   name=dummy_tool
```

For the rest of that turn the model still lists `dummy_tool`. On the next turn it doesn't. The last line matters: when told to call the removed tool by name, the agent **still sent the call to the server**. The probe refused it with `Unknown tool or tool is not present`. Antigravity does not block a removed tool, so the server must.

**Eager tools.** A tool can be marked `"eager": true` in the config, which gives the model its full definition as a function of its own ([documented](https://antigravity.google/docs/mcp)). We marked `dummy_tool` eager before it existed. Tested in one headless session: it was not there in the turn that added it, was there and callable on the next turn, failed with the same server error in the turn that removed it, and was gone on the turn after.

**Two sessions share one schema folder.** Antigravity saves each tool's inputs as a file under `~/.gemini/antigravity-cli/mcp/<server name>/`, and the model reads them from there. The folder belongs to the server name, not to the session. Tested once, headless: session A added `dummy_tool`, then session B started with the same server. B's start removed `dummy_tool.json` from the folder. A still listed the tool and could call it, but the file with its inputs was gone. `dummy_tool` has no inputs, so nothing failed. What happens with a tool that needs inputs was not tested.

**Cost.** In the two headless sessions we checked, the first model request of the turn after an add read nothing from the prompt cache, so about 18,000 input tokens were sent again. The turn after a removal kept most of the cache. This is a small sample, and a miss can have other causes.

## Skills

**(c) As an MCP resource: no.** The probe offers its skill as `skill://dummy/SKILL.md` and sends `notifications/resources/list_changed`. The agent did not react:

```text
17:12:18.973Z method=tools/call id=4   name=add_dummy_skill
17:12:18.973Z outbound=notifications/resources/list_changed
17:12:20.512Z method=notifications/roots/list_changed      (next turn starts)
```

No `resources/list` followed, in that turn or in the next two. The model said no `dummy-skill` was available, in headless and interactive use. Nothing followed a removal either.

The text can still reach the model if something tells it where to look. Told to call `list_resources` and then `read_resource`, it got the full `SKILL.md` text in the same turn (tested, headless only):

```text
17:13:02.542Z method=resources/list id=5
17:13:04.158Z method=resources/read id=6   uri=skill://dummy/SKILL.md
```

That is reading a document. The skill does not join the agent's skill list and has no `/name` command.

We then followed one add and one removal in each mode, with the model told to call `read_resource` on the exact address. Headless and interactive gave the same results:

- On the turn after the add, the read returned the full text.
- In the turn that removed it, and again two turns later, the read reached the server and failed with `Resource not found`.
- On the turn after the removal, the model listed no such skill or resource.

**The real route is a file.** All tested, and headless unless it says otherwise:

- A folder written to `.agents/skills/<name>/SKILL.md` between two turns was listed on the next turn, without `/skills reload`, in headless and interactive use. The model then opened the file and followed it.
- A folder written during a turn was not listed later in that turn, even after two more tool calls. It was listed on the next turn.
- A folder registered in `.agents/skills.json` (`{"entries":[{"path":".toolbelts/agy-skills"}]}`) behaved the same way. The manifest was in place before the session started. Adding the manifest itself mid-session was not tested.

The documentation says to run `/skills reload` after adding, editing or removing a skill, and also that names and descriptions are read on every turn ([skills page](https://antigravity.google/docs/skills)). In our runs the model's list did not need the command. The interactive `/skills` screen was only checked after running it.

### Removed skills

**Antigravity drops the skill on the next turn. The model may still say it is there.** This is how often the model still named a removed skill on the next turn, when asked to list skills without calling a tool:

| Runs | Removals | Still named |
|---|---|---|
| Headless, first set | 6 | 0 |
| Headless, second set, run by a reviewer | 10 | 1 |
| Headless, third set | 12 | 2 |
| Interactive | 9 | 3 |

In all six cases the model had already named that skill in an earlier answer. The wrong answer lasted one or two turns, and in three of the six the session ended before it was corrected. The rates can't be compared closely, because the prompts differed and some skills were removed before the model had ever named them. In interactive use that was 5 of the 9 removals, one of them after `/skills reload`, and none of those 5 were named afterwards.

The model's answers were wrong in other ways too, all headless:

- It named a skill that had never existed. After `numbat-a` was removed it answered "`numbat-a`, `numbat-b`", before any `numbat-b` was created. The reviewer reported the same kind of answer once.
- It missed new skills. Later in that same session it answered "None" on the turn after each of two adds. The other 10 adds in the third set were named on the next turn.

**The list was right and the model was wrong.** `agy` saves each conversation in a local database, with a record of the skills it loaded for every turn. The format is not documented, so we searched it for the test skills' names. We did this for nine of our test sessions, including all five in which the model kept naming a removed skill. In every turn it held exactly the test skills that were on disk when the turn began. From the third set:

```text
turn  change before the turn  agy's record  model's answer
2     numbat-a added          numbat-a      numbat-a
3     numbat-a removed        (none)        numbat-a, numbat-b
4     (none)                  (none)        numbat-a, numbat-b
5     numbat-b added          numbat-b      numbat-b
6     numbat-b removed        (none)        numbat-b
7     (none)                  (none)        None
8     numbat-c added          numbat-c      None
```

The database also keeps the full text of the last prompt. In two sessions, one headless and one interactive, the wrong answer came on the last turn. The skill list in both saved prompts did not contain the removed skill. The only mentions of it were in the conversation itself. As a check, a session that ended with a skill still on disk did have it in that list. We read `agy`'s saved copy and did not capture the network request.

Why the model answers this way is **not confirmed**. Repeating its own earlier answers would fit. When it tried to use a removed skill, the file read failed.

## Headless and Interactive

**(d)** Tool behaviour was the same in both: the same requests in the same order, the same delay in the list, and the same errors. Skill files and resources also gave the same results where both modes were tested.

One difference was confirmed, on the **first turn**. In interactive use, the project's server started only when the first prompt was sent or `/mcp` was opened (about 0.1 s after the prompt), and the model answered that first prompt without the server's tools: "There is no probe MCP server configured in this session." This happened in 2 of 2 sessions where a prompt came first. The tools were there on the second turn, or on the first if `/mcp` had been opened before it. Headless runs had the tools on the first turn every time.

The model kept naming a removed skill in both modes. This happened more often in interactive use, but the samples are small and the prompts differed. This is not a confirmed difference.

## Method

- **Server:** `experiments/stdio-list-probe.ts` from branch `belts/stdio-list-probe`, commit `e412233`, unchanged. No bug was found that affected the test. A small wrapper script saved both directions of the traffic and the probe's own log.
- **Setup:** an empty temporary folder with the server in `.agents/mcp_config.json`. Folder trust and permission for the probe's tools came from the `--settings` option, which lasts for one session. The agent was already signed in. The four global settings files did not change (checked by hash before and after). `agy` did save its usual history, logs and schema files outside the project.
- **Model:** Gemini Helium (Low), for every run.
- **Headless:** one `agy` process per session with `--input-format stream-json --output-format stream-json`, which runs many turns in one session.
- **Interactive:** `agy --no-server` in a private pseudo-terminal, with the screen text saved after each turn.
- **What the model can see** was tested by asking it to list names without calling a tool. Calls were checked against the probe's log. For skill files, the answers were also checked against `agy`'s own saved record, as described in [Removed skills](#removed-skills).
- **Runs:** the second and third headless sets, and the resource runs in both modes, were added after a review on the same day, with the same version and model. The second set used a slightly changed copy of the probe, with a different tool name. It did not touch skill files.

## Limits

- **The app was not tested.** It may share code with the terminal tool, but that is not evidence. A Google guide says to restart Antigravity after changing `mcp_config.json` and `SKILL.md` files ([Cloud Assist guide](https://docs.cloud.google.com/cloud-assist/configure-mcp)). Changing the config file is a different case from a running server changing its list.
- One version, one operating system and one small model. Most sequences ran once or twice.
- A model's account of its own context can be wrong, and for skills it sometimes was. The tool lists were read from the model's answers only, not from a saved record.
- Interactive use was tested with `--no-server`. The default, which attaches to a shared background server, was not tested.
- The user's own plugins and hooks were loaded as well, because the tests ran under a normal account.
- The probe answers `tools/list` at once. A slow server was not tested.
- The agent first asks for a newer protocol version (`server/discover`, `2026-07-28`) and falls back to `2025-11-25`, which is what this test used. A server that supports the newer version may see different behaviour.
- Subagents, `agy acp`, remote sessions and HTTP servers were not tested.

## What It Means for Loading a Belt

**Tools: go ahead in the terminal.** The local server can load and unload a belt's tools mid-session.

- The load tool's result should name every tool it added. The model can then use them in the same turn, before its own list catches up.
- Put each tool's inputs in the load result. Don't count on the schema folder, because another session with the same server name can overwrite it.
- The server must refuse calls to unloaded tools. Antigravity still forwards them.
- Load a belt in one step with one notification. Each change may cost one uncached prompt.
- Don't rely on the first interactive turn for pinned belts. The server may not be connected yet.

**Skills: don't rely on the model's account of what is loaded.** The design must not assume that a removed skill disappears for the model at once, even though Antigravity drops it. Text already in the conversation stays there.

- The load and unload results should say which skills are now loaded and which are gone.
- A request for an unloaded skill must fail with a clear message that says it was unloaded.
- The picker should show the server's own state, not what the model says.

**Don't rely on MCP resources for skills either.** There are two routes that work:

1. **Return the skill's text from a Tool Belts tool.** The load tool returns names and descriptions, and a second tool returns one `SKILL.md`. This works in the same turn, writes nothing to the project, and unloading means the server stops serving it. This route is inferred from two tested facts, that tool results and `read_resource` text reach the model. The probe has no such tool, so it still needs its own test.
2. **Write files to a folder registered in `.agents/skills.json`.** The skill becomes a real one, from the next turn. This avoids copying it to `.agents/skills`, which Codex also reads. Whether Codex or another agent reads `.agents/skills.json` was not checked, and it adds a file to the project. [Pinned Belts](../decisions.md#pinned-belts) allows a copy only to a folder that a single agent reads.

Route 1 fits the current decisions better.

**Fallback for the app, or if a later version stops asking for the list:** keep a fixed set of Tool Belts tools that never changes, including one that runs a loaded tool by name and one that returns a skill's text. Nothing then depends on list changes. If the app fails its own test, use this there, or say that a new conversation is needed.

## Still Open for #44

The app needs a person at the desktop. In a trusted test project with the same `.agents/mcp_config.json`:

1. Ask for the probe's tool names, then ask it to call `add_dummy_tool`.
2. In a new turn, ask for the names again and ask it to call `dummy_tool`.
3. Ask it to call `remove_dummy_tool`. In a new turn, ask for the names again.
4. Ask it to call `add_dummy_skill`, then ask whether `dummy-skill` is available.
5. Add a folder under `.agents/skills`, ask again in a new turn, then remove it and ask again. Do this several times, and check the app's own skill list as well as the model's answer.
6. Record the app version, and keep the probe's log to show whether `tools/list` follows each change.
