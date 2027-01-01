# Tool Belts user guide

## Install

**There is no release yet.** Tool Belts is still being built and tested. There is no install command to run. This guide describes the planned first release; some details may change as the remaining tests are done.

## Your First Belt

A belt is a named set of skills and tools for one kind of job. Search your saved belts first, then public belts. If you have no saved belts, the starter belts are shown as ordinary public belts. If no belt fits, search for individual skills or tools.

Search happens from your machine to each site. The sites receive the search request. Tool Belts also keeps a local index of results you have already seen, your belts, and public belts. It does not crawl the sites or send searches to a hosted catalog.

Before loading, review the items, approval request, scan results, and load score. A belt download has its own approval. You can also add one item at a time.

## Load Score

The score estimates how much the items loaded by Tool Belts use the agent's available context. Each skill counts as one item; each tool counts when its definition is in context. Items already present from elsewhere do not count.

```text
score = (items loaded + 5 × percent of available context used) / 2
```

The result is rounded half up to one decimal, with trailing zeroes removed. The level follows the displayed score.

| Score          | Level          | Meaning                                                                                                         |
| -------------- | -------------- | --------------------------------------------------------------------------------------------------------------- |
| Under 25       | Good           | The score only.                                                                                                 |
| 25 to under 50 | Warning        | Results may suffer.                                                                                             |
| 50 to under 75 | Slow down      | “Hey bro, slow down. This may not perform as well as you think.”                                                |
| 75 and up      | Strong warning | The same warning and a confirm click. If nobody is there, loading waits; the agent can try loading fewer items. |

Examples with the default multiplier of 5:

| Loaded tools and context                                   | Score |
| ---------------------------------------------------------- | ----: |
| 20 tools of 900 tokens each; 1M context at session start   |  14.5 |
| 20 tools of 300 tokens each; 200K context at session start |  17.5 |
| 20 tools of 900 tokens each; 200K context at session start |  32.5 |
| 20 tools of 300 tokens each; 32K context available         |  56.9 |
| 20 tools of 900 tokens each; 60K free later in a session   |    85 |

## Approvals

For one skill, choose **One time** or **One time plus updates**. For belts, providers, sources, and your own organizations, there is also **Never ask**. “One time plus updates” covers updates to what you approved. “Never ask” also covers new items added to it, including downloads.

A failed scan pauses the item under every setting. The agent cannot approve items, change trust, override findings, or choose scanners for you. Tool Belts checks each belt tool by name even if the agent's own permission says “always allow.”

## Trust

You can trust a skill, provider, source, or your own organization to reduce repeat approval prompts. A provider is identified by the GitHub organization that owns the repository, not by a listing's claim. Trust does not clear a failed scan. A permanent override covers only the findings you were shown, so a changed finding pauses the item again. For prompt injection, it covers every such finding in that skill, in later versions too.

A tool fingerprint identifies a change to its definition: its name, description, input and output schemas, or annotations. It does not tell you whether the server changed the tool's behaviour behind the same definition.

## Security Scans

You choose which scanners to run and can select more than one. Cisco Skill Scanner is selected first. Snyk Agent Scan sends data out and asks you first. These scanners read skills, not MCP tools: every tool is marked **not scanned** and asks first for each exact version. You can turn off all scanners; skills are then marked **not scanned** too, and every new version asks first.

A high or critical finding, a scanner failure, or a missing scanner pauses the item. A clean result from one scanner does not cancel another scanner's finding. Results say **“no known patterns found”**, never **“safe”**. A scan cannot prove that an item is harmless.

## What Unloading Does Not Clear

Unloading removes an item from Tool Belts' active set, but it cannot erase text the agent already received. A used skill or tool can remain in the conversation and keep counting toward the load score while its text remains in context. Starting a new session clears that conversation context. An agent may also follow a skill it remembers after unload.

## What Is Stored and What Is Sent

The index and Tool Belts' local state stay on your machine. Searches go from your machine to each site you search. A hosted decision model receives no data while it is off. If you turn it on, Tool Belts asks before sending the job description and short list; private items are left out unless you separately allow them. Snyk asks before sending scan data.

Exported belts do not include keys, approvals, trust settings, or scan overrides. The recipient makes their own choices.

## Code Mode

Code mode starts off and covers MCP tools only. The agent looks up the tools it needs and runs a short script. Scripts can reach only loaded, approved belt tools and have no network, files, environment variables, or keys. Tool Belts asks the first time a script uses each tool. Saving from code mode has not been measured in any of the four agents.

## Decision Model

The decision model is optional and off. It uses your own key; Jev from TypeSafe is first. It can choose from a short list or say that no item fits. Tool Belts asks before sending the job description and short list. The model never approves an item, grants trust, overrides a scan, or decides whether a scan is clear. No price is stated here.

## Limits of Each Agent

Panel and context reporting depend on the agent and where you run it. “Headless” means running without an interactive person to answer prompts. A blanket “always allow” permission for `run_tool` covers every belt tool.

| Agent       | Panel                                                                                 | Context size                                                                                                                                      | Headless permissions and test status                                                                                                                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code | Yes with a mod; it may be blocked by settings or an organization.                     | A mod can report the window and tokens in use; tokens may be absent before the first response and just after compaction.                          | Without prior permission, calls are refused when nobody is present. “Always allow” on `run_tool` covers every belt tool. Mid-session and panel behavior are supported by docs/research; the full product setup is not released.       |
| Codex       | No in the CLI; yes in the ChatGPT desktop app. The IDE extension has no plugin panel. | CLI status line can report it if selected; otherwise size may need to be entered. A hook reports token use after responses, not before the first. | Without permissions in advance, calls requiring approval cannot proceed. “Always allow” on `run_tool` covers every belt tool. Hook behavior was tested with a mock model; desktop app behavior and full product setup are not tested. |
| Antigravity | Yes in the App; no in CLI, IDE, or editor extensions.                                 | CLI can report it if the user adds the script; App and extensions do not expose it to plugins.                                                    | With nobody present, unapproved calls end without loading. “Always allow” on `run_tool` covers every belt tool, but not load or unload. Fixed-tool behavior was tested in CLI; the App and full product setup are not tested.         |
| Pi          | Yes, as a keyboard screen in the terminal.                                            | An extension can report window size and estimated free space.                                                                                     | Pi has no blanket “always allow” rule. Approvals must be handled through Tool Belts. Fixed-tool behavior used a scripted stand-in, not a real model; the full product setup is not tested.                                            |

These are limits from the available research, not a claim that the first release has passed every agent test. See [agent panel and context research](research/agent-facts.md), [fixed-tool tests](research/fixed-tools.md), and the [settled decisions](decisions.md).
