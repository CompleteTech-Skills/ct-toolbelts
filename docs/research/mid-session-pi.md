# Mid-Session Changes in Pi

Tested December 29, 2026 with Pi 1.12.0, for [issue 45](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/45).

## Answer

**Go, with limits.** Pi 1.12.0 has a built-in MCP client, and it notices when a server's tools change. It does not turn an MCP resource into a skill, so skills need a small Pi extension.

| Case | Works mid-session? | Limit |
|---|---|---|
| Add a tool | Yes, without a reload | The old list stays until Pi has the server's new `tools/list` answer. See below. |
| Remove a tool | Yes, without a reload | Same delay. A call in that gap fails with an error. |
| Add a skill | Not through MCP. Yes through an extension or `/reload`. | A new skill joins Pi's skill list at the next prompt, not in the current one. |
| Remove a skill | Not through MCP. Yes through an extension or `/reload`. | It leaves the list at the next prompt. Text the model already read stays in the conversation. |

- **How long is the delay?** It depends on how fast the server answers `tools/list`, not on a fixed number of requests.
  - With the fast probe, `direct` exposure missed one request. Code mode, Pi's default, missed none.
  - With an answer 300 ms late, both failed. The new tool was still missing at the next prompt when that prompt came at once (10 of 10 runs each).
- **Can the server avoid the delay?** Yes, for both exposures. It holds the result of the "load" call until it has answered `tools/list`.
- **Can `/reload` run without the user typing it?** Yes. An extension can run the same reload, and the model can start it through an extension tool. It runs only after the agent has finished its response. Typing `/reload` works only in the terminal screen.
- **Do we need it?** No. An extension can add and remove a skill without any reload.
- **Avoid a reload while a belt is loaded.** It restarted the local MCP server, and the server forgot the tool it had added.

In this page, a *prompt* is one user message. A *request* is one call to the model. One prompt often causes several requests, because each tool result causes another.

Every result is "tested here" unless a line says otherwise.

## Method

- **Version:** `@earendil-works/pi-coding-agent` 1.12.0 from npm, run on Node.js 22.23.5, Linux. The [official repository](https://github.com/earendil-works/pi) names this package, and its latest release is v1.12.0.
- **Server:** the probe from the open branch `belts/stdio-list-probe`, unchanged. Its own two tests pass. No bug in it blocked this test.
- **Model:** a fake one on 127.0.0.1. It returns scripted tool calls and records every request. No real model or key was used.
- **Isolation:** a temporary home folder, install scripts off, and no network except loopback.
- **Modes:** print (`-p`), JSON, RPC, and the interactive terminal screen in a pseudo-terminal. The tool sequence ran in all four.

The probe sends the tool result first and the `list_changed` notification just after it. The probe answers `tools/list` in about 1 ms. To test other orders and a slower server, a small proxy sat between Pi and the unchanged probe. In the slow tests it passed on every `tools/list` answer after the first one 300 ms late.

The fake model replies at once unless a test says otherwise. So several requests, and even the next prompt, can fall inside 300 ms. A real model is slower.

In the logs below, `REQ` is a request to the model and `RES` is its scripted reply. `EXT` is the test extension. Lines are shortened, and tools that never change are shown as `...`.

## (a) Adding a Tool

**Does Pi ask for the list again?** Yes, within a few milliseconds of the notification. Probe log:

```text
17:12:47.218Z method=tools/call id=3 params={"name":"add_dummy_tool",...}
17:12:47.219Z outbound=notifications/tools/list_changed
17:12:47.220Z method=tools/list id=4
```

**Can the model call the new tool?** That depends on how Pi shows MCP tools to the model, which Pi calls [exposure](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/mcp.md#control-tool-exposure).

| Exposure and server | Same reply as the change | Next request, same prompt | Next prompt, sent at once |
|---|---|---|---|
| `direct`, fast probe | No | No, 20 of 20 runs. The request after that has it. | Yes |
| `direct`, answer 300 ms late | Not tested | No, 10 of 10 runs | No, 10 of 10 runs |
| `direct`, server holds its result (see below) | Not tested | Yes, 20 of 20 runs. Also with the late answer, 10 of 10. | Yes |
| `codemode` (Pi's default), fast probe | Yes, even later in the same script, 20 of 20 runs | Yes, 10 of 10 runs | Yes, 10 of 10 runs |
| `codemode`, answer 300 ms late | No, the same script failed in 10 of 10 runs | No, 10 of 10 runs | No, 10 of 10 runs |
| `codemode`, answer 300 ms late, server holds its result | Yes, in the same script, 10 of 10 runs | Yes, 10 of 10 runs | Yes, 10 of 10 runs |
| `deferred`, fast probe | Not tested | Not tested | Yes, after the model finds it with `tool_search` |

With `direct`, Pi builds the next request before the new list is in place, even with the fast probe. Model log, same run as above:

```text
17:12:47.208Z RES 1 calls=[mcp__probe__add_dummy_tool]
17:12:47.226Z REQ 2 tools=[...]
    in tool: 'dummy tool added'
17:12:47.226Z RES 2 calls=[mcp__probe__dummy_tool]
17:12:47.230Z REQ 3 tools=[..., mcp__probe__dummy_tool]
    in tool: 'Tool mcp__probe__dummy_tool not found'
17:12:47.236Z REQ 4 tools=[..., mcp__probe__dummy_tool]      <- next prompt
17:12:47.236Z RES 4 calls=[mcp__probe__dummy_tool]
    in tool: 'dummy tool called'
```

**With a slow `tools/list` answer, the gap is longer.** In this run Pi asked for the list at 17:27:27.569, and the answer was held for 300 ms. The next prompt came first:

```text
17:27:27.574Z REQ 2 tools=[...]
    in tool: 'dummy tool added'
17:27:27.578Z REQ 3 tools=[...]
    in tool: 'Tool mcp__probe__dummy_tool not found'
17:27:27.583Z REQ 4 tools=[...]                              <- next prompt
17:27:27.587Z REQ 5 tools=[...]
    in tool: 'Tool mcp__probe__dummy_tool not found'
```

Code mode has the same gap. A script that added the tool and then called it failed with `Tool "mcp__probe__dummy_tool" is not available: mcp__probe has no such tool`. A separate script in the next request, and one in the next prompt, failed with `tools.mcp__probe__dummy_tool does not exist`.

When the next prompt came 0.7 seconds later, it had the tool in both exposures (RPC, 5 of 5 runs each).

**A slower model shortens the gap but does not always close it.** With the late answer and a model that took 1.5 seconds to write the next call:

- `direct`: the call in request 2 still failed, because Pi fixes the tool list when it sends the request. Request 3 had the tool (10 of 10 runs).
- Code mode: the call in the next request worked (10 of 10 runs). A call in the same script gets no such pause.

**The fix is on the server, and both exposures need it.** Three steps, in this order:

1. Send `list_changed`.
2. Wait until Pi has asked for `tools/list` and been answered.
3. Return the result of the "load" call.

```text
17:12:09.694Z outbound=notifications/tools/list_changed
17:12:09.695Z method=tools/list id=4
17:12:09.695Z proxy tool result released (after tools/list answer)
17:12:09.700Z REQ 2 tools=[..., mcp__probe__dummy_tool]
    in tool: 'dummy tool called'
```

The log above is from `direct` with the fast probe. With a 300 ms late answer, the held result also worked in both exposures, as the table shows.

Sending the notification first without waiting was not enough in the one run tried.

**A change that starts outside the agent** also works. This matters for a picker. The proxy added the tool while Pi was idle, and the next prompt had it. It removed the tool while another tool was running, and the next request no longer had it. RPC and the terminal screen gave the same result.

## (b) Removing a Tool

The tool goes away for the model once Pi has the new `tools/list` answer. With `direct` and the fast probe, the first request after the removal still lists it. A call in that gap fails:

```text
17:12:47.251Z REQ 7 tools=[..., mcp__probe__dummy_tool]
    in tool: 'dummy tool removed'
17:12:47.256Z REQ 8 tools=[...]
    in tool: 'MCP tool "probe/dummy_tool" is no longer available.'
17:12:47.261Z REQ 9 tools=[...]                              <- next prompt
17:12:47.266Z REQ 10 tools=[...]
    in tool: 'Tool mcp__probe__dummy_tool not found'
```

With a 300 ms late answer, `direct` still listed the removed tool through the whole next prompt, when that prompt came at once (10 of 10 runs). Pi passed the calls on to the server, which refused them with `Unknown tool or tool is not present`. So the server must reject calls to an unloaded tool itself.

Code mode behaved the same way. With the fast probe, a script that called the removed tool failed with `tools.mcp__probe__dummy_tool does not exist`. With the late answer, the call reached the server and failed there, in the next request and in the next prompt (10 of 10 runs).

If the server holds its result as above, the tool is already gone from the next request. This was tested with `direct`, also with the late answer (10 of 10 runs).

## (c) Skills

### As an MCP Resource

A resource never became a Pi skill. After the probe announced the change, Pi did not ask for the resource list, and the skill never appeared in the prompt.

```text
17:13:13.742Z method=tools/call id=3 params={"name":"add_dummy_skill",...}
17:13:13.742Z outbound=notifications/resources/list_changed
17:13:13.750Z method=resources/list id=4      <- only because the model called list_mcp_resources
17:13:13.757Z method=resources/read id=5      <- only because the model called read_mcp_resource
```

The model can still reach the text, through Pi's tools `list_mcp_resources` and `read_mcp_resource`. How it reaches them depends on the exposure:

- **`direct`:** the model gets both as normal tools. The log above and the removal result below used this setting.
- **Code mode, Pi's default:** the model is not given these tools. A direct call failed with `Tool list_mcp_resources is not available as a direct tool call: call it from a codemode script`. Called from a script, both worked (5 of 5 runs).
- **`deferred`:** not tested. [Pi's docs](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/mcp.md#use-resources) say the two tools take the widest exposure among the servers that offer resources.

Both tools saw the change at once. After removal, the list was empty and reading failed with `Resource not found`. But in both tested exposures, nothing tells the model that a new resource exists, so the server's tool result must say so.

### As Files on Disk

A skill folder written to `~/.pi/agent/skills` mid-session was not seen at the next prompt. After `/reload` it was. Removal worked the same way: the skill stayed listed until `/reload`.

### Through an Extension, With a Reload

This is the documented route. A tool cannot reload directly (`ctx.reload` was undefined there). It sets a flag, and when the agent settles the extension runs its own command, which calls `ctx.reload()`. See [the extension docs](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/extensions.md#ctxreload).

```text
17:15:16.552Z REQ 3 skills=[]    in tool: 'files written, reload requested'
17:15:16.555Z EXT agent_settled -> /tb-reload
17:15:16.560Z EXT resources_discover reason=reload
17:15:16.564Z EXT reload finished
17:15:20.560Z REQ 4 skills=[belt-skill]       <- next prompt
```

It worked in print, RPC and the terminal screen, for add and for remove. `/skill:belt-skill` was also listed as a command.

The extension can then send a message so the agent carries on. In RPC and the terminal screen that worked, but only when sent shortly after the reload. Sent from `session_start`, it ran before the skill was listed.

**Do not use this step in print or JSON mode.** Pi exits when its prompts are done, and the message never ran.

- Sent from `session_start`, the message was lost and Pi exited with code 0 (print).
- Sent 100 ms after the reload, **Pi crashed with exit code 1**. The extension's timer fired after shutdown, and `sendUserMessage` threw an uncaught error. This happened in 10 of 10 print runs with one prompt, 10 of 10 with two quick prompts, and 5 of 5 JSON runs.
- Cancelling the timer in the extension's `session_shutdown` handler stopped the crash. Pi exited with code 0 in 10 of 10 print runs and 5 of 5 JSON runs. The message still did not run. In RPC mode, the version with the cancel still carried on after the reload (5 of 5 runs).

### Through an Extension, Without a Reload

This is the better route. The "load" tool returns the skill's name, description and file path, and a `before_agent_start` handler adds the skill to `event.systemPromptOptions.skills` for each later prompt. The [docs](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/docs/extensions.md#before_agent_start) say these collections can be changed, but do not show this exact use.

```text
17:16:05.938Z REQ 2 skills=[]    in tool: 'Skill loaded: belt-skill. ... Read .../belt-skill/SKILL.md to use it.'
17:16:05.945Z REQ 3 skills=[]    in tool: '--- name: belt-skill ... BELT-SKILL-BODY'   <- same prompt
17:16:06.657Z REQ 4 skills=[belt-skill]                                                <- next prompt
17:16:08.775Z REQ 7 skills=[belt-skill]    in tool: 'Skill unloaded: belt-skill'
17:16:09.480Z REQ 8 skills=[]                                                          <- next prompt
```

The skill is usable in the same prompt, because the model can read the file straight away. One limit: `/skill:belt-skill` does not exist on this route, and typing it sent the plain text to the model.

### What a Reload Does to the Server

The probe started twice. The second process knew nothing about the added tool, and the call failed.

```text
--- probe process started
17:15:58.914Z outbound=notifications/tools/list_changed
--- probe process started            <- after ctx.reload()
17:16:00.996Z method=tools/list id=2
```

## (d) Headless and Interactive

| Behaviour | Print and JSON | RPC | Terminal screen |
|---|---|---|---|
| Tool add and remove | Same | Same | Same |
| Skill as a resource | Not a skill (print) | Not tested | Not a skill |
| Typing `/reload` | Sent to the model as text (print) | Sent to the model as text | Reloads |
| Reload from an extension | Works (print) | Works | Works |
| Skill added without a reload | Works (print) | Works | Works |
| Agent carries on after a reload | No. A delayed message crashes Pi with exit code 1, unless its timer is cancelled at shutdown. | Yes | Yes |

For tool changes with the fast probe and `direct` exposure, the tool lists and tool results in all ten requests were identical in all four modes. With a late `tools/list` answer, timing decides. Print mode sends its next prompt at once, so it is more likely to hit the gap than a person typing.

## Extension Tools and Late Servers

Pi's extension API can do the same work without `list_changed`:

- **Tools:** a tool added with `pi.registerTool()` was in the next request of the same prompt. Tools cannot be unregistered. Registering it again with `exposure: "hidden"` removed it from the next request.
- **Whole servers:** `pi.registerMcpServer()` connected a new server mid-session. The next request missed its tools, and a quick next prompt in print mode missed them too. When the extension's tool waited until `pi.getAllTools()` listed them, the next request had them. `pi.unregisterMcpServer()` removed them from the next request.

These gave the same results in print, RPC and the terminal screen, except for the unwaited server, where timing decided.

## What This Means for Belts

1. **Deliver tools through the local MCP server.** Hold the result of "load belt" and "unload belt" until `tools/list` has been answered. Do this for every exposure, code mode included (`deferred` was not tested). Reject calls to an unloaded tool in the server too. Add a short time limit for agents that never ask.
2. **Deliver skills through the Pi extension, without a reload.** Return each skill's name, description and path in the tool result, and add it to the skill list on later prompts.
3. **Keep the loaded belt on disk, not only in the server's memory.** A user can type `/reload` at any time, and that restarts the server.
4. **Choose the exposure on purpose.** Pi's default is code mode, where tool definitions are not sent to the model. That should cost less context, though the saving was not measured here. Code mode does not remove the delay when `tools/list` is slow, so the delay is not a reason to pick it. The choice affects the load score and the [code mode plan](../decisions.md#code-mode).
5. **Ask for approval ourselves.** Pi ran every tool call in these tests without asking. The test settings trusted the project folder, but nothing else was approved in advance.

**Fallback, if adding skills this way stops working:** write the belt to a folder that only Tool Belts uses, return it from `resources_discover`, and reload from the extension once the agent settles. If that fails too, ask the user to type `/reload`. The last step is a new session.

### Changes to Propose

- The spec says Pi picks up skill changes "After Pi's `/reload` command". It should say: tools without a reload, skills without a reload through an extension.
- The spec links to the docs for Pi 0.80.9. MCP support is built in since 0.99.0, according to [Pi's changelog](https://github.com/earendil-works/pi/blob/v1.12.0/packages/coding-agent/CHANGELOG.md).
- The TypeScript and Node.js 22.19 [decision](../decisions.md#repo-and-language) still holds. The test extension was one TypeScript file, loaded without a build step.

## Limits

- **No real model.** This shows what Pi sends and accepts. It does not show whether a real model would notice a new tool or choose a new skill.
- **One provider format.** Only the OpenAI-style chat API was used. Other providers may carry tool changes differently, and the effect on prompt caching and cost was not measured.
- **One system.** Linux only. No HTTP server was tested, only stdio.
- **Few repeats.** Results with a run count were repeated. The others ran once per mode shown.
- **One slow time.** Only a 300 ms delay was tested, with print mode unless a line says otherwise. How long our own server will take to answer `tools/list` is not known.
- **Not tested:** resume, fork, compaction, several belts at once, and a user typing `/reload` during a response. Pi's docs say it cannot reload while the agent is running.
- **The probe holds no real skill.** Its resource has no frontmatter. Skill tests on disk used a separate small `SKILL.md`.
