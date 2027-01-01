# Decisions

The product spec left these points open, said two different things, or did not cover them. Each answer below was settled on December 29, 2026. Where this page and the spec differ, this page wins until [the spec is updated](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/161).

| Decision | Answer | Issue |
|---|---|---|
| How "One time plus updates" differs from "Never ask" | "Never ask" also covers new things. | [#53](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/53) |
| What the strong warning does when nobody is there | The load waits, and the agent can load less. | [#54](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/54) |
| How a belt locks and locates its MCP tools | Tools get an address and a fingerprint. | [#55](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/55) |
| How pinned belts avoid leaking between Codex and Antigravity | Pins are reloaded through the server. | [#56](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/56) |
| Which items count towards the load score | Only items Tool Belts loaded count. | [#57](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/57) |
| How the load score is rounded | One decimal, and the level follows the number shown. | [#58](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/58) |
| Whether a permanent override survives a new version | An override lasts while the flagged content is the same. For prompt injection, it covers every such finding in that skill. | [#59](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/59) |
| What a belt search returns for someone with no saved belts | The starter belts, as normal public belts. | [#50](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) |
| The product name | "Tool Belts" in text, `ct-toolbelts` for identifiers. | [#52](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/52) |
| Who runs the security scans | The user chooses, and can run several at once. | [#51](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/51) |
| Where the code lives and which language the core uses | One repo, TypeScript, Node.js 22.19 or later. | [#60](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/60) |
| Skill Index | An index on the user's machine now, a hosted catalog later. | [#177](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/177) |
| Decision Model | Optional and off until turned on, with Jev first. | [#178](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/178) |
| Code Mode | Off at first, and suggested when it saves enough. | [#179](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/179) |
| Security Reports | Agents act first, a person decides, and no response time is promised. | [#300](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/300) |
| Fixed Tools | The same six tools in every agent, and the list never changes. | [#23](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/23) |
| Which agents the first release supports | Claude Code, Codex, Antigravity, Pi, OpenClaw and Hermes. | [#33](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) |
| Which sites the first release searches | SkillsMP, skills.sh, Skills Directory and agentskill.sh. LobeHub comes later. | [#80](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/80) |

## Approval Settings

"One time plus updates" covers what the user approved, as it changes. "Never ask" also covers new things added to it, such as a new item in a belt or another skill from a trusted provider, including the download.

A single skill can't gain new things, so for one skill the two settings would be the same. It shows two choices: "One time" and "One time plus updates". Belts, trusted providers, trusted sources and the user's own organizations show all three.

**Why:** This keeps the behaviour in the spec's table and matches its text on a user's own organizations. The spec offers three choices for a single skill, so this is a small change to it. A failed security scan still pauses the item under every setting.

Work: [Build the approval rules](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [Show the approval choices that apply, in plain words](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/169).

## Strong Warning With Nobody There

At 75 and up with nobody there, the load waits for a person. An unanswered request never becomes a yes. The agent is told the score and the items by size, so it isn't stuck: it can load fewer items, and a load that scores under 75 goes ahead without a click. A person can always go ahead at any score.

**Why:** Waiting matches how belts already wait for approval. Letting the agent load less keeps the promise that the score never fully blocks work.

Work: [Show the four levels and their messages](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99), [Give an agent working alone a way past the strong warning](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/167).

## Tools in a Belt

Each server in a belt gets either a package with an exact version or an HTTPS address. Each tool gets a fingerprint: SHA-256 over its name, description, input schema, output schema and annotations, written as canonical JSON (RFC 8785). A changed fingerprint counts as an updated version and follows the same approval settings as a skill.

A saved belt may name a server that has no address, for a server that exists only on the user's machine. Export warns about it, and the public repo refuses it. When a recipient doesn't have the server, import shows where it comes from and asks before adding it.

**Why:** A fingerprint shows that a tool's definition changed. It can't show that a remote server changed what the tool does behind the same definition, so the docs must say that.

**Unresolved risk:** a remote server can change what a tool does without changing its definition. Nothing on the user's computer can see that. This risk has no owner issue or recorded maintainer acceptance, so it remains open for a maintainer decision before merge. The [threat model](threat-model.md) lists it.

Work: [Write the belt file schema and its reference page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61), [Create a fingerprint for each tool definition](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/162), [Pass through tools from other MCP servers](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88).

## Pinned Belts

A pin is a line in Tool Belts' own settings: which belt, which agent, and which project or every session. At the start of a session the local server loads it. Tool Belts never writes a pinned belt to `.agents/skills`.

If the mid-session test shows that an agent can't take skills from the server, Tool Belts may copy the belt to a folder that only that agent reads. If the agent has no such folder, pinning is shown as not available there. A pin applies to the agent it was made in, and pinning in others is a separate choice.

**Why:** The spec already sends session belts through the server because Codex and Antigravity share `.agents/skills`. This applies the same reason to pins.

Work: [Pin a belt to a project or to every session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/94), [Load pinned belts when a session starts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/165).

## What the Load Score Counts

The score counts the skills and tools that Tool Belts loaded: one for each skill and one for each tool. Items the user already had are shown on a separate line where the agent reports them, and they don't change the score.

Every agent uses the same size estimate: characters divided by 4, rounded up for each item. That is a starting value to test, like the multiplier of 5.

**Why:** Counting everything the agent can see would break the spec's five examples, differ between agents that report different things, and list items that Tool Belts can't unload.

In [code mode](#code-mode), a tool counts once its definition is in context.

After an unload, an item keeps counting while its text is still in the agent's context, because it still takes up space. A new session clears it.

Work: [Build the score calculation with the five examples as tests](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96), [Measure how much context each item takes](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/97), [Show the tools and skills Tool Belts did not load](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/168).

## Rounding the Load Score

Scores are rounded half up to one decimal, and a trailing zero is dropped. The level is chosen from the number shown, so a screen never says "25" beside "Good". Percentages are not rounded before the calculation.

The fourth example becomes 56.9 instead of 57. The other four stay the same.

**Why:** If the level came from the unrounded value, a score of 24.96 would show as 25 with the wrong level.

| Example | Available context | Score |
|---|---|---|
| 20 tools of 900 tokens | 1M, at the start | 14.5 |
| 20 tools of 300 tokens | 200K, at the start | 17.5 |
| 20 tools of 900 tokens | 200K, at the start | 32.5 |
| 20 tools of 300 tokens | 32K, at the start | 56.9 |
| 20 tools of 900 tokens | 60K free, later in a session | 85 |

Work: [Show the four levels and their messages](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99).

## Overrides and New Versions

Every finding is allowed one by one, except for prompt injection. A finding is identified by four things: the skill's repo and path, the scan rule and its scanner, the file, and a SHA-256 of the exact content that matched. Line numbers don't count. If all four are the same in a new version, the override still applies. If any one changes, it is a new finding and the skill pauses.

Prompt injection is the only exception. That override covers every prompt-injection finding in that skill, and it lasts across versions. Data theft is allowed one by one, like malware.

**Why:** Moving or renaming a file pauses the skill again. That is one extra question in exchange for never hiding a new finding.

Work: [Give each finding an identity that lasts across versions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/170), [Apply permanent overrides at the right width](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/115).

## First Belt Search

Someone with no saved belts gets the starter belts in ct-toolbelts. They are ordinary public belts, with no special rank, approval or trust. If none fits the job, search says so and moves to single items.

**Why:** A new user sees what a belt is on the first search, and there is no second list to keep up to date.

Work: [Search saved belts first, then public belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/84), [Build the public belt list](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/131), [Create the starter belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/132).

## Product Name

The product is called "Tool Belts", and one set is a "belt". The package, command, plugin and MCP server are all called `ct-toolbelts`. Nothing is registered as plain `toolbelt` or `toolbelts`.

**Why:** The name matches the README and the repo. The `ct-` prefix keeps it apart from other agent tools called Toolbelt. This was a search for name collisions and not a trademark search, so the name is checked again before the first release.

Work: [Package for the six agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/143), [Publish the first release](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/158).

## Security Scanners

Tool Belts doesn't pick one scanner for everyone. It connects to several, and the user turns on any mix of them: Cisco Skill Scanner, NVIDIA SkillSpector, Snyk Agent Scan and Razin to start with. Users can add their own.

A high or critical finding from any chosen scanner pauses the item. A scanner that crashes or is missing also pauses it. One scanner finding nothing never clears another scanner's finding, and a good score from a site never clears a local finding.

Setup starts with Cisco Skill Scanner selected, because it raised the fewest false alarms in a small test and sends nothing out by default. Scanners that send data out, such as Snyk's, ask first. A user can turn every scanner off. Items are then marked "not scanned", and every new version asks first.

These scanners read skill folders, not MCP tool definitions. Tool Belts checks each definition for instructions aimed at the agent and pauses it if it finds any. Every other tool is marked "not scanned" and asks first for each exact version, whichever scanners are on. Using an MCP tool never means turning off the scans of skills.

**Why:** Tool Belts exists to let people combine the tools they want, and scanners are no different. No scanner catches everything, so the result says "no known patterns found", never "safe".

Work: [Run the user's chosen scanners before install](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112), [Connect Cisco Skill Scanner](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/288), [Connect NVIDIA SkillSpector](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/289), [Connect Razin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/290), [Let users choose their scanners](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/291), [Connect Snyk Agent Scan](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/292), [Scan tool descriptions and flag token wasters](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/293), [Compare the scanners on the same skills](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/294).

## Repo and Language

The code and the public belts live together in ct-toolbelts. The core, connectors, server, picker and all six adapters are written in TypeScript, except the Hermes plugin, which has to be Python. The minimum runtime is Node.js 22.19.

Folders: `belts/` for public belts, `packages/core`, `packages/connectors`, `packages/server`, `packages/picker`, `packages/adapters/<agent>`, and `docs/`.

**Why:** Pi's extensions are TypeScript modules, and Pi 1.12.0 needs Node.js 22.19 or later (checked December 29, 2026). Node.js 22 reaches end of life on April 30, 2027, so the minimum should move to 24 before then. The Pi test can still reopen this if it finds a problem.

Work: [Write the belt file schema and its reference page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61), [Define the connector contract and an offline test kit](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [Build the local MCP server and its small set of tools](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86), [Download a skill folder at its commit and keep it locally](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89), [Build the score calculation with the five examples as tests](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96), [Build the approval rules](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [Create the code layout, tests and automatic checks](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/141), [Confirm the MIT and CC BY 4.0 split in the repo](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/142).

## Skill Index

Tool Belts keeps a local index of skills, tools and belts. People and agents can search it by task, category, type or use case. Each value says whether the source stated it or Tool Belts worked it out.

It covers search results already seen, saved and public belts, the user's own organizations, and tools from servers they have. It does not crawl the four sites, so live search still runs. A hosted catalog, filtered and labelled, comes after the first release as an optional source.

**Why:** A name says little about what a skill does. A local index needs no hosting and keeps searches private. A hosted catalog also needs each site's permission to store and republish its listings.

Work: [Define the index entry and the category list](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/183), [Build the local index and keep it current](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/184), [Fill in missing tasks and categories by rule](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/185), [Search by task, category, type and use case](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/186), [Add task, category and type filters to the picker](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/187), [Compare the index with plain text search](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/188).

## Decision Model

A decision model can answer three questions: does this job need one item, several or none; which short-listed item fits best; and is that fit good enough. The index makes the short list, and the model chooses from it. If the model is off, unreachable or unsure, the index order is used.

Jev from TypeSafe comes first, with the user's own key, behind a connector that other models can use. Jev is hosted, so the user agrees before the job description and the short list are sent. Private skills and belts are left out unless the user allows them separately.

**Why:** One pick costs the agent fewer tokens than a list of results. The model never approves, trusts, overrides or judges a scan, so a wrong or manipulated pick still meets every other check.

Work: [Ask before sending anything to a decision model](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/189), [Build the decision model connector, with Jev first](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/190), [Pick a skill, a belt or neither from the short list](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/191), [Suggest only the belt items a job needs](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/192), [Test whether the decision model helps](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/193).

## Code Mode

In code mode, the agent looks up the tools it needs and runs one short script that calls them. It covers MCP tools only, because a skill already loads just its name and description. Tool Belts suggests it when it would move a load to a lower score level. A belt file can never turn it on.

Scripts have no network, files, environment variables or keys, and can reach only the loaded belt's approved tools. Tool Belts asks the first time a script uses each tool.

**Why:** It keeps unused definitions and results between steps out of context. The agent itself would ask about a single "run a script" tool, and always allowing that would allow every tool behind it, so Tool Belts asks for each one. The saving has not been measured in any agent yet, and code mode is not suggested in an agent where the test shows no gain.

Work: [Turn a belt's tools into an API the agent can look up](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/194), [Run scripts in a locked sandbox](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/195), [Keep approvals in force inside a script](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/196), [Suggest code mode when it lowers the load score level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/197), [Compare code mode with normal tool use in all six agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/198).

## Security Reports

The security policy will say how to report a problem privately, and it promises no response time. Agents confirm each report, check it, and put a belt on hold when the evidence supports it. A hold can be undone. Only a maintainer can release a belt or remove it for good.

The report's own words are never enough for a hold. It takes a new scanner finding on the exact version, or a skill whose repo is gone or has changed owner. The automation must cost nothing to run.

**Why:** Nobody has to watch for reports, so a harmful belt can be paused while the maintainer is away. A report comes from a stranger, so it must not be able to give an agent orders or take down a good belt. A target time may be published later, once tests show what the agents can keep.

Work: [Confirm how agents can receive private reports at no cost](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/302), [Set the limits on what agents may do with a report](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/303), [Confirm and sort new reports automatically](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/304), [Put a belt on hold when the evidence supports it](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/305), [Give the maintainer one summary and one decision](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/306), [Scan the public belts again on a schedule](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/307), [Practise with made-up reports and measure the time taken](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/308), [Publish a security policy and private reporting](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/136), [Warn users when a belt they have was withdrawn](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/301).

## Fixed Tools

Every agent gets six tools from the local server: search, load, unload, run a belt tool, read a skill, and status. Loading a belt returns its tools and skills as text, and "run a belt tool" calls them by name. Nothing depends on an agent noticing that a tool list changed.

Search always shows a belt that fits, with single items beside it. Downloading is part of loading, with its own approval. Approving, trusting, overriding a scan and choosing scanners are never tools for the agent.

Belt tools are not also listed under their own names. In tests that brought no gain in any agent.

**Why:** Codex ignores a changed tool list by default, and the other three agents each handle it differently. One route for all four is simpler to build and test. The agent's own "always allow" would cover every belt tool at once, so Tool Belts approves each belt tool by name. The [test results](research/fixed-tools.md) have the details.

Work: [Build the local MCP server and its small set of tools](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86), [Deliver skills through the server](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/87), [Pass through tools from other MCP servers](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88), [Tell the agent when to search for a skill and when for a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/83), [Load a whole belt in one step](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91), [Unload a belt and name what stays behind](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92), [Build the approval rules](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [Adapt to Claude Code](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/123), [Adapt to Codex](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/124), [Adapt to Antigravity](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/125), [Adapt to Pi](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/126).

## Supported Agents

Decided on December 30, 2026: OpenClaw and Hermes join Claude Code, Codex, Antigravity and Pi in the first release. Where an agent can't show the question of an MCP server, or doesn't keep chats apart, Tool Belts brings a small extension or plugin for that agent. It never treats a missing answer as a yes.

**Why:** All six can run the same local server, so most of the work is shared. [Tool Belts in each agent](agents.md) has the test results.

Work: [Adapt to OpenClaw](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1099), [Adapt to Hermes](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1100), [Get an answer from the person in Antigravity](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1101).

## Search Sites

Decided on December 30, 2026: the first release searches four sites—SkillsMP, skills.sh, Skills Directory and agentskill.sh. LobeHub is not part of the first release.

**Why:** LobeHub's search works only after registering a client, which sends a device ID from the user's computer and stores a credential there. That doesn't fit a tool that searches from the user's own machine without accounts. It can come back as a source that a user switches on, or when it offers a search without registration. The [source search notes](research/source-search.md) have the details.

Work: [Connect LobeHub](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/80).
