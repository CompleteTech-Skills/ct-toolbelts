<!-- showcase:banner:start -->
<p align="center">
  <img src="docs/images/banner.png" alt="ct-toolbelts by CompleteTech LLC" width="100%">
</p>
<!-- showcase:banner:end -->

<!-- showcase:nav:start -->
**CompleteTech LLC Skills** · [All repositories](https://github.com/CompleteTech-Skills) · [Docs](docs/) · [Contributing](https://github.com/CompleteTech-LLC/.github/blob/main/CONTRIBUTING.md) · [Security](https://github.com/CompleteTech-LLC/.github/blob/main/SECURITY.md)
<!-- showcase:nav:end -->

<div align="center">

# Tool Belts

<!-- showcase:badges:start -->
![Type Plugin](https://img.shields.io/badge/type-Plugin-005ADD)
![License MIT](https://img.shields.io/badge/license-MIT-64748B)
<!-- showcase:badges:end -->

<!-- showcase:tagline:start -->
<!-- showcase:tagline:generated sha256=df55dd63ec4a77b506d3bd81f7b67c9406f51ed0374bcdfeca6f67d402ea5f5d -->
**Search, load and share ready-made sets of agent skills and tools, each built for one job.**
<!-- showcase:tagline:end -->

</div>

---

## About

An agent that needs one tool searches for a skill. An agent that needs several searches for a **belt**: a named set of skills and tools that loads in one step and unloads when the job is done. You can do the same yourself from a small picker inside your agent.

<p align="center">
  <img src="docs/images/belt-from-many.png" alt="A magnifier, gear, plug-in cube, folder and document standing in a row on one platform, joined by a single gold line" width="100%">
</p>

> [!IMPORTANT]
> Tool Belts is in design. There is no release yet, and this page describes what the first release will do.

| Term | Meaning |
|---|---|
| Tool | A function the agent can call, such as one from an MCP server. |
| Skill | A folder with a `SKILL.md` file. Its full instructions load only when it is used. |
| Belt | A named set of tools and skills that loads and unloads together. |
| Source | A site that lists skills, such as [SkillsMP](https://skillsmp.com). |
| Provider | The person or organization that publishes a skill. |

## Install

There is nothing to install yet. The first release is planned for four agents:

| Agent | Where the picker opens |
|---|---|
| Claude Code | A local web page, opened by a command |
| Codex | A local web page |
| Antigravity | A panel in the app, or a local web page from the terminal |
| Pi | A full keyboard screen in the terminal |

Whether each agent can add and remove skills in the middle of a session is [being tested first](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13), and the result may change this table.

## Quick Start

You can help before the first release:

1. **Question a decision.** The [settled decisions](docs/decisions.md) are written down with their reasons. If you see a problem with one, [open an issue](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/new/choose).
2. **Pick up work that is ready.** These [issues are not waiting on anything](https://github.com/CompleteTech-Skills/ct-toolbelts/issues?q=is%3Aissue%20is%3Aopen%20type%3ATask%20label%3A%22status%3Aready%22).
3. **Follow the plan.** The [roadmap](docs/roadmap.md) lists every epic, feature and task in order.

## Usage

### A Belt File

A belt is a small [JSON file](docs/belt-format.md). It points to its items and locks each skill to an exact commit. For each tool, it records where the server comes from and a fingerprint of the tool's definition, so you hear about changes. It holds no copies of anyone's skill.

Replace the placeholders with the full commit ID (40 or 64 hex digits) and each tool's hash (64 hex digits). Use lowercase and keep the `sha256:` prefix.

```json
{
  "format_version": 1,
  "name": "launch-website",
  "version": "1.0.0",
  "description": "Build, test and deploy a marketing site",
  "license": "CC-BY-4.0",
  "items": [
    {
      "kind": "skill",
      "name": "example-skill",
      "repo": "github.com/example-org/skills",
      "path": "skills/example-skill",
      "commit": "<full commit id>",
      "found_on": ["skills.sh", "skillsmp"]
    },
    {
      "kind": "tool",
      "server": "example-mcp-server",
      "package": "npm:@example-org/mcp-server@1.4.2",
      "tools": [
        {
          "name": "create_page",
          "fingerprint": "sha256:<hash of the tool's definition>"
        },
        {
          "name": "publish_page",
          "fingerprint": "sha256:<hash of the tool's definition>"
        }
      ]
    }
  ]
}
```

This format is a draft until the [belt file schema](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61) is finished.

### Where It Searches

Your saved and imported belts come first, then the public belts in this repo. If none fits, the agent adds single items from five sites: [SkillsMP](https://skillsmp.com), [skills.sh](https://skills.sh), [Skills Directory](https://www.skillsdirectory.com), [LobeHub](https://lobehub.com/skills) and [agentskill.sh](https://agentskill.sh). Searches go straight from your machine to each site. Nothing goes to a decision model unless you [turn one on](#optional-decision-model).

### Find by What It Does

A skill's name says little about its use. Tool Belts keeps an [index on your machine](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/177), so you or your agent can search by task, category, type or use case. It covers what you have already searched for, your own belts and the public ones.

A larger [hosted catalog](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/176) is planned for after the first release.

### Optional Decision Model

A [decision model](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/178) is a small, cheap model that answers fixed questions instead of writing text. With one on, your agent gets a single pick instead of a list to read through.

- It is off until you turn it on, and you use your own key. [Jev](https://docs.typesafe.ai/introduction/quickstart) from TypeSafe comes first, with room for others.
- Jev is hosted, so it receives the job description and the short list of results. Tool Belts asks before sending anything and leaves out your private skills.
- It only suggests. Approvals and security scans work the same way with or without it.

### Code Mode

In many setups, the full definition of every loaded tool sits in the agent's context. In [code mode](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/179), the agent looks up only the tools it needs and writes one short script that calls them.

- It is off at first. Tool Belts suggests it when it would lower your load score to a better level.
- Scripts run in a sandbox with no access to your network, files or keys. You approve each tool the first time a script uses it.
- It covers tools only. Skills already load just a name and description.

How many tokens this saves in each agent [has not been measured yet](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/198).

### Checks Before Anything Loads

<p align="center">
  <img src="docs/images/check-before-load.png" alt="A shield and a check-mark seal standing in front of a plug-in cube, with a blank key card beside them" width="80%">
</p>

- **Approvals:** nothing new downloads or loads until you allow it. You can approve one version, or its later updates too. For a belt or a provider you trust, you can also allow new items.
- **Trust:** you can trust one skill, one provider or a whole source. A provider is identified by the GitHub organization that owns the repo, not by what a listing claims.
- **Security scans:** you [choose which scanners run](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/30), one or several. A failed scan pauses an item, even one you trust. You can remove it, allow it once or override that finding.
- **Sharing:** an exported belt leaves out keys, approvals, trust settings and overrides. The person who receives it makes their own choices.

### Load Score

Too many loaded items can make an agent work worse. Every load shows one score for the items Tool Belts loaded:

```text
score = (items loaded + 5 × percent of available context used) / 2
```

| Score | Level | What you see |
|---|---|---|
| Under 25 | Good | The score only |
| 25 to under 50 | Warning | A note that results may suffer |
| 50 to under 75 | Slow down | "Hey bro, slow down. This may not perform as well as you think." |
| 75 and up | Strong warning | The same, plus a confirm click |

For example, 20 tools of 900 tokens each score 14.5 at the start of a 1M session and 32.5 at the start of a 200K session.

### Limits

- **Unloading is partial.** In Claude Code, a skill that has already been used stays in the conversation. The picker will mark it and offer a new session.
- **A listing is not a review.** The automatic check on public belts covers the file format, keys and versions. It does not judge what a skill tells an agent to do.

## Workflow Diagram

Source: [assets/diagrams/workflow.mmd](assets/diagrams/workflow.mmd).

```mermaid
flowchart TD
    job["Agent gets a job"] --> count{"How many tools?"}
    count -->|one| skill["Search for a skill<br/>in the five sources"]
    count -->|several| belt["Search for a belt<br/>yours, then public"]
    belt -->|none fits| items["Add items one by one<br/>from the five sources"]
    skill --> check{"Approvals and<br/>security scans"}
    belt -->|found| check
    items --> check
    check --> score["Show load score<br/>warn at 25, 50, 75"]
    score --> load["Load"]
    load --> work["Work a round or two"]
    work --> save["Ask to save a belt<br/>if several were added"]
    save --> unload["Unload when done"]

    classDef source fill:#001F3F,stroke:#00A7FD,color:#F1F5F9
    classDef gate fill:#FFC300,stroke:#0F172A,color:#0F172A
    classDef output fill:#005ADD,stroke:#00A7FD,color:#FFFFFF
    classDef final fill:#067647,stroke:#F1F5F9,color:#FFFFFF
    class job,skill,belt,items source
    class count,check gate
    class score,load,work,save output
    class unload final
```

## Development

The work is one [program](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1) planned in four milestones. The [hosted catalog](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/176) comes after them.

| Milestone | What it settles |
|---|---|
| [0. Prove the design](https://github.com/CompleteTech-Skills/ct-toolbelts/milestone/1) | The mid-session test and the open decisions |
| [1. Core engine](https://github.com/CompleteTech-Skills/ct-toolbelts/milestone/2) | Belt files, search, loading, scoring, approvals and scans |
| [2. Agents, picker and public belts](https://github.com/CompleteTech-Skills/ct-toolbelts/milestone/3) | The picker, four agent adapters and the public belt repo |
| [3. First release](https://github.com/CompleteTech-Skills/ct-toolbelts/milestone/4) | Packaging, docs and [fifteen release checks](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) in all four agents |

The planned build is one shared core with a thin adapter for each agent. The core runs on your machine and delivers belts through a local MCP server. It will be written in TypeScript and need Node.js 22.19 or later.

## License

Code is licensed under the MIT License; see [LICENSE](LICENSE). Belts and docs are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). CompleteTech LLC names and logos are reserved and are not licensed for reuse except to identify this project.

<!-- showcase:credit:start -->
<!-- generated-by: github-showcase-skill v=1.0.0 std=ct-std-v1 -->
<p align="center"><sub>README styled with <a href="https://github.com/CompleteTech-Skills/github-showcase-skill">github-showcase-skill</a> by CompleteTech LLC · <a href="https://github.com/CompleteTech-Skills/github-showcase-skill#quick-start">Get the skill</a></sub></p>
<!-- showcase:credit:end -->

<!-- showcase:footer:start -->
<p align="center">
  <a href="https://www.complete.tech">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo-dark.png">
      <img src="https://raw.githubusercontent.com/CompleteTech-Skills/github-showcase-skill/main/assets/brand/logo.png" alt="CompleteTech LLC" width="200">
    </picture>
  </a>
  <br>
  Built by <a href="https://www.complete.tech">CompleteTech LLC</a> · Innovation at Every Integration
</p>
<!-- showcase:footer:end -->
