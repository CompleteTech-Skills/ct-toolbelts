# Roadmap

This page lists every issue in the first release, in one place. The issues hold the detail and the live status. Counts and priorities are as planned on December 29, 2026.

**Program:** [Program: Tool belts first release](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/1). It holds 11 epics, 30 features, 124 open tasks and 8 settled decisions.

## How to Read It

| Label | Meaning |
|---|---|
| `priority:p0` | Security, or a risk that could change the design. Do these first. |
| `priority:p1` | Other work depends on it. |
| `priority:p2` | Important planned work. |
| `priority:p3` | Lower impact. |
| `status:ready` | Can start now. |
| `status:blocked` | Waiting on the issues listed beside it. |

Priority sets the order of work. All twelve release checks must pass before the release, whatever their priority. Sizes are S, M or L and are first estimates.

The answers to settled questions are in [Decisions](decisions.md).

## Start Here

Nothing below is waiting on other work.

| Issue | Priority | Size |
|---|---|---|
| [Build a throwaway MCP server that adds and removes a skill and a tool on command](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) | p0 | S |
| [Confirm how each of the five sources can be searched and what limits apply](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47) | p0 | M |
| [Check that each source's terms allow this use](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) | p0 | S |
| [Decide who runs the security scans](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/51) | p0 | S |
| [Download a skill folder at its commit and keep it locally](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89) | p0 | M |
| [Write the threat model](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/111) | p0 | M |
| [Confirm panel support and context size reporting in each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/49) | p1 | M |
| [Decide what a belt search returns for someone with no saved belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) | p1 | S |
| [Write the belt file schema and its reference page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61) | p1 | M |
| [Build the score calculation with the five examples as tests](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96) | p1 | S |
| [Measure how much context each item takes](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/97) | p1 | M |
| [Build the approval rules](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) | p1 | M |
| [Publish a security policy and private reporting](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/136) | p1 | S |
| [Create the code layout, tests and automatic checks](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/141) | p1 | M |
| [Update the product spec with the eight decisions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/161) | p1 | S |
| [Create a fingerprint for each tool definition](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/162) | p1 | S |
| [Decide the product name](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/52) | p2 | S |
| [Add issue forms for bugs, features and belt ideas](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/135) | p2 | S |
| [Confirm the MIT and CC BY 4.0 split in the repo](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/142) | p2 | S |
| [Set the repo description and topics](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/171) | p2 | S |
| [Set the repo's basic settings](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/173) | p2 | S |
| [Add a code of conduct and a support page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/174) | p2 | S |

## Milestones

| Milestone | Tasks | p0 | p1 | p2 | p3 |
|---|---|---|---|---|---|
| 0. Prove the design | 16 | 9 | 3 | 3 | 1 |
| 1. Core engine | 40 | 4 | 25 | 11 | 0 |
| 2. Agents, picker and public belts | 45 | 0 | 21 | 22 | 2 |
| 3. First release | 22 | 0 | 11 | 5 | 6 |
| Later | 1 | 0 | 0 | 0 | 1 |

## Epics

### Settle decisions and prove the design

[Epic #2](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/2)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build a throwaway MCP server that adds and removes a skill and a tool on command](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | Nothing |
| [Test mid-session changes in Claude Code](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/42) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | [#41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) |
| [Test mid-session changes in Codex](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/43) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | [#41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) |
| [Test mid-session changes in Antigravity](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/44) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | [#41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) |
| [Test mid-session changes in Pi](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/45) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | [#41](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/41) |
| [Record the result and the fallback for each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/46) | [Prove that a local server can change skills and tools mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/13) | 0 | p0 | S | [#42](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/42), [#43](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/43), [#44](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/44), [#45](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/45) |
| [Confirm how each of the five sources can be searched and what limits apply](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47) | [Confirm the agent and source facts the spec relies on](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/14) | 0 | p0 | M | Nothing |
| [Check that each source's terms allow this use](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) | [Confirm the agent and source facts the spec relies on](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/14) | 0 | p0 | S | Nothing |
| [Confirm panel support and context size reporting in each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/49) | [Confirm the agent and source facts the spec relies on](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/14) | 0 | p1 | M | Nothing |
| [Decide what a belt search returns for someone with no saved belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) | [Close the open product decisions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/15) | 0 | p1 | S | Nothing |
| [Decide who runs the security scans](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/51) | [Close the open product decisions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/15) | 0 | p0 | S | Nothing |
| [Decide the product name](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/52) | [Close the open product decisions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/15) | 0 | p2 | S | Nothing |
| [Decide how "One time plus updates" differs from "Never ask"](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/53) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p1 | S | Settled |
| [Decide what the strong warning does when nobody is there](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/54) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p2 | S | Settled |
| [Decide how a belt locks and locates its MCP tools](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/55) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p0 | S | Settled |
| [Decide how pinned belts avoid leaking between Codex and Antigravity](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/56) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p2 | S | Settled |
| [Decide which items count towards the load score](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/57) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p1 | S | Settled |
| [Decide how the load score is rounded](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/58) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p2 | S | Settled |
| [Decide whether a permanent override survives a new version](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/59) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p1 | S | Settled |
| [Decide where the code lives and which language the core uses](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/60) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p0 | S | Settled |
| [Update the product spec with the eight decisions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/161) | [Close the gaps found while triaging the spec](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/16) | 0 | p1 | S | Nothing |

### Belt file and personal library

[Epic #3](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/3)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Write the belt file schema and its reference page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61) | [Define and validate the belt file format](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/17) | 1 | p1 | M | Nothing |
| [Build the belt file parser and validator](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62) | [Define and validate the belt file format](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/17) | 1 | p1 | M | [#61](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61) |
| [Store saved and imported belts locally](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/63) | [Save and update belts from a working session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/18) | 1 | p1 | S | [#62](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62) |
| [Count rounds and decide when to ask about saving](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/64) | [Save and update belts from a working session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/18) | 2 | p2 | M | [#95](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/95), [#63](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/63) |
| [Build the save question](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/65) | [Save and update belts from a working session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/18) | 2 | p2 | M | [#64](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/64), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Offer to update a belt that gained items](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/66) | [Save and update belts from a working session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/18) | 2 | p2 | S | [#65](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/65) |
| [Export a belt with nothing private in it](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/67) | [Export and import a belt as one file](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/19) | 2 | p1 | M | [#62](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62), [#63](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/63) |
| [Import a belt from a file or a link](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/68) | [Export and import a belt as one file](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/19) | 2 | p1 | M | [#62](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62), [#63](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/63), [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) |
| [Handle items the recipient cannot load](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/69) | [Export and import a belt as one file](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/19) | 2 | p2 | S | [#68](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/68) |
| [Create a fingerprint for each tool definition](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/162) | [Lock the MCP tools in a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/159) | 1 | p1 | S | Nothing |
| [Treat a changed tool as an updated version](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/163) | [Lock the MCP tools in a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/159) | 1 | p1 | M | [#162](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/162), [#88](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88), [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) |
| [Offer to add a server the recipient does not have](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/164) | [Lock the MCP tools in a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/159) | 2 | p1 | M | [#61](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61), [#68](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/68), [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) |
| [Private team libraries](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/70) | Epic | Later | p3 | L | Nothing |

### Search five skill sites

[Epic #4](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/4)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Define the connector contract and an offline test kit](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p1 | M | [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47) |
| [Search all sources at once and survive failures](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/72) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p1 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) |
| [Load the source list from an updatable file](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/73) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) |
| [Save results locally and respect daily limits](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/74) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) |
| [Merge duplicate listings into one result](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/75) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p1 | L | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) |
| [Store the user's own source keys safely](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/76) | [Build the shared search layer](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/20) | 1 | p2 | S | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71) |
| [Connect SkillsMP](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/77) | [Connect the five sources](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/21) | 1 | p1 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47), [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) |
| [Connect skills.sh](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/78) | [Connect the five sources](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/21) | 1 | p1 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47), [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) |
| [Connect Skills Directory](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/79) | [Connect the five sources](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/21) | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47), [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48), [#76](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/76) |
| [Connect LobeHub](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/80) | [Connect the five sources](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/21) | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47), [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48), [#75](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/75) |
| [Connect agentskill.sh](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/81) | [Connect the five sources](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/21) | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#47](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/47), [#48](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/48) |
| [Search the user's own GitHub organizations](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/82) | Epic | 1 | p2 | M | [#71](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/71), [#109](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/109) |
| [Tell the agent when to search for a skill and when for a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/83) | [Search for a belt, then fall back to single items](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/22) | 2 | p1 | M | [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) |
| [Search saved belts first, then public belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/84) | [Search for a belt, then fall back to single items](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/22) | 2 | p1 | M | [#63](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/63), [#131](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/131), [#50](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) |
| [Build up from single items when no belt fits](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/85) | [Search for a belt, then fall back to single items](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/22) | 2 | p1 | M | [#84](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/84), [#72](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/72) |

### Load and unload belts in a session

[Epic #5](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/5)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build the local MCP server and its small set of tools](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) | [Run a local server that delivers belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/23) | 1 | p1 | L | [#46](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/46) |
| [Deliver skills through the server](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/87) | [Run a local server that delivers belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/23) | 1 | p1 | L | [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86), [#89](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89) |
| [Pass through tools from other MCP servers](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88) | [Run a local server that delivers belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/23) | 1 | p1 | L | [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) |
| [Download a skill folder at its commit and keep it locally](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89) | [Download skills at an exact version](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/24) | 1 | p0 | M | Nothing |
| [Check that a commit is on the original repo's default branch](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/90) | [Download skills at an exact version](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/24) | 1 | p0 | M | [#89](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89) |
| [Load a whole belt in one step](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 1 | p1 | M | [#87](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/87), [#88](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/88), [#90](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/90), [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112), [#96](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96), [#163](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/163) |
| [Unload a belt and name what stays behind](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 1 | p1 | M | [#91](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91) |
| [Load or unload a single item, including one out of a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/93) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 1 | p1 | S | [#91](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91), [#92](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92) |
| [Pin a belt to a project or to every session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/94) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 2 | p2 | M | [#91](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91) |
| [Load pinned belts when a session starts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/165) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 2 | p2 | M | [#94](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/94), [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122) |
| [Test that a pinned belt stays in one agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/166) | [Load, unload and pin](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/25) | 2 | p2 | S | [#165](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/165), [#124](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/124), [#125](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/125) |
| [Record session events for the features that depend on them](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/95) | Epic | 1 | p1 | S | [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) |

### Load score and warnings

[Epic #6](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/6)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build the score calculation with the five examples as tests](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96) | [Calculate the load score](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/26) | 1 | p1 | S | Nothing |
| [Measure how much context each item takes](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/97) | [Calculate the load score](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/26) | 1 | p1 | M | Nothing |
| [Work out available context at the start and mid-session](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/98) | [Calculate the load score](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/26) | 1 | p2 | M | [#49](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/49), [#96](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/96), [#97](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/97) |
| [Show the four levels and their messages](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99) | [Warn at the right level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/27) | 2 | p2 | S | [#98](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/98), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [List loaded items by size with an unload button beside each](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/100) | [Warn at the right level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/27) | 2 | p2 | M | [#99](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99), [#93](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/93) |
| [Let users change the levels and the multiplier](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/101) | [Warn at the right level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/27) | 2 | p3 | S | [#99](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99) |
| [Give an agent working alone a way past the strong warning](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/167) | [Warn at the right level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/27) | 2 | p2 | S | [#99](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99), [#105](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/105) |
| [Show the tools and skills Toolbelts did not load](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/168) | [Warn at the right level](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/27) | 2 | p3 | S | [#99](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99), [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122) |
| [Test whether the multiplier of 5 predicts worse results](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/102) | Epic | 3 | p3 | M | [#99](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/99) |

### Approvals and trust

[Epic #7](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/7)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build the approval rules](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) | [Ask for approval the first time](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/28) | 1 | p1 | M | Nothing |
| [Show one approval screen for a whole belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/104) | [Ask for approval the first time](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/28) | 2 | p1 | M | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#107](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/107), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Wait when nobody is there to approve](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/105) | [Ask for approval the first time](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/28) | 2 | p2 | S | [#104](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/104) |
| [Show a soft warning when an approved item changed](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/106) | [Ask for approval the first time](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/28) | 2 | p1 | S | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) |
| [Show the approval choices that apply, in plain words](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/169) | [Ask for approval the first time](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/28) | 2 | p2 | S | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Work out who really published a skill](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/107) | [Trust a skill, a provider or a source](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/29) | 1 | p1 | M | [#90](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/90) |
| [Apply the three trust levels and their warnings](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/108) | [Trust a skill, a provider or a source](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/29) | 2 | p1 | M | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#107](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/107), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Let users mark GitHub organizations as their own](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/109) | [Trust a skill, a provider or a source](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/29) | 1 | p2 | S | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103) |
| [Review and remove approvals and trust in settings](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/110) | Epic | 2 | p2 | M | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#108](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/108), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |

### Security scans and overrides

[Epic #8](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/8)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Write the threat model](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/111) | [Scan every item before it loads](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/30) | 1 | p0 | M | Nothing |
| [Run a local scan before install](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112) | [Scan every item before it loads](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/30) | 1 | p0 | L | [#51](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/51), [#89](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/89) |
| [Give each finding an identity that lasts across versions](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/170) | [Scan every item before it loads](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/30) | 1 | p1 | S | [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112) |
| [Show the scores the sites publish](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/113) | [Scan every item before it loads](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/30) | 2 | p2 | S | [#79](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/79), [#81](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/81), [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112) |
| [Pause a flagged item and offer three choices](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/114) | [Pause flagged items and let the user decide](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/31) | 2 | p1 | M | [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Apply permanent overrides at the right width](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/115) | [Pause flagged items and let the user decide](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/31) | 1 | p1 | M | [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112), [#170](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/170) |
| [List and remove overrides in settings](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/116) | [Pause flagged items and let the user decide](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/31) | 2 | p2 | S | [#115](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/115), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Keep a local security log](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/117) | Epic | 1 | p2 | S | [#103](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/103), [#112](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/112) |

### Picker and agent adapters

[Epic #9](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/9)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build the local page and its connection to the core](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) | [Build the shared picker](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/32) | 2 | p1 | L | [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) |
| [Design and build search, results and the belt view](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/119) | [Build the shared picker](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/32) | 2 | p1 | L | [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118), [#72](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/72), [#84](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/84) |
| [Mark items that stay in the conversation](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/120) | [Build the shared picker](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/32) | 2 | p2 | S | [#92](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92), [#119](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/119) |
| [Make the picker accessible](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/121) | [Build the shared picker](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/32) | 2 | p2 | M | [#119](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/119) |
| [Define the adapter contract and shared tests](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 1 | p1 | M | [#46](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/46), [#49](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/49) |
| [Adapt to Claude Code](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/123) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 2 | p1 | L | [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Adapt to Codex](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/124) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 2 | p1 | L | [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Adapt to Antigravity](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/125) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 2 | p1 | L | [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |
| [Adapt to Pi](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/126) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 2 | p1 | L | [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122), [#86](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/86) |
| [Ask once for the context size when the agent does not report it](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/127) | [Adapt to each agent](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/33) | 2 | p2 | S | [#98](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/98), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118) |

### The public belt repo

[Epic #10](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/10)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Build the belt check](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128) | [Check every submitted belt automatically](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/34) | 2 | p1 | M | [#62](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62), [#90](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/90) |
| [Run the check safely on pull requests from strangers](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/129) | [Check every submitted belt automatically](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/34) | 2 | p1 | S | [#128](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128) |
| [Require the check and a maintainer's review](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/130) | [Check every submitted belt automatically](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/34) | 2 | p1 | S | [#128](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128), [#129](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/129) |
| [Build the public belt list](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/131) | [Publish the belts for the loader](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/35) | 2 | p1 | S | [#62](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62), [#50](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) |
| [Create the starter belts](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/132) | [Publish the belts for the loader](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/35) | 2 | p2 | M | [#128](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128), [#50](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/50) |
| [Notice when a public belt stops working](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/133) | [Publish the belts for the loader](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/35) | 3 | p2 | S | [#128](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128) |
| [Write the contribution guide and the pull request template](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/134) | [Make contributing easy](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/36) | 2 | p2 | M | [#61](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/61), [#128](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/128) |
| [Add issue forms for bugs, features and belt ideas](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/135) | [Make contributing easy](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/36) | 2 | p2 | S | Nothing |
| [Publish a security policy and private reporting](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/136) | Epic | 2 | p1 | S | Nothing |

### Star reminder

[Epic #11](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/11)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Count uses and pick the message](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/137) | [Decide which message to show and when](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/37) | 3 | p3 | M | [#95](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/95) |
| [Choose the next author fairly](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/138) | [Decide which message to show and when](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/37) | 3 | p3 | M | [#137](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/137), [#107](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/107), [#115](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/115) |
| [Check for a star with the user's permission](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/139) | [Decide which message to show and when](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/37) | 3 | p3 | M | [#137](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/137) |
| [Show the reminder without interrupting](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/140) | Epic | 3 | p3 | S | [#137](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/137), [#118](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/118), [#122](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/122) |

### Package, document and release

[Epic #12](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/12)

| Task | Feature | Milestone | Priority | Size | Waiting on |
|---|---|---|---|---|---|
| [Create the code layout, tests and automatic checks](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/141) | [Set up the project](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/38) | 1 | p1 | M | Nothing |
| [Confirm the MIT and CC BY 4.0 split in the repo](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/142) | [Set up the project](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/38) | 1 | p2 | S | Nothing |
| [Set the repo description and topics](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/171) | [Finish the repo's public page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/160) | 0 | p2 | S | Nothing |
| [Add the social preview image](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/172) | [Finish the repo's public page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/160) | 0 | p3 | S | [#171](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/171) |
| [Set the repo's basic settings](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/173) | [Finish the repo's public page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/160) | 0 | p2 | S | Nothing |
| [Add a code of conduct and a support page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/174) | [Finish the repo's public page](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/160) | 2 | p2 | S | Nothing |
| [Package for the four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/143) | [Package and install](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/39) | 3 | p1 | L | [#123](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/123), [#124](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/124), [#125](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/125), [#126](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/126) |
| [Write the user guide](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/144) | [Package and install](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/39) | 3 | p2 | M | [#123](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/123), [#124](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/124), [#125](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/125), [#126](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/126) |
| [Build the shared release test setup](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | L | [#143](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/143) |
| [Check 1: one need returns a skill, several return a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/146) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#85](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/85) |
| [Check 2: a mixed belt loads in one step](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/147) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#91](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/91) |
| [Check 3: unloading removes everything and names what stays](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/148) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#92](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/92) |
| [Check 4: the agent asks once to save a belt](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/149) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p2 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#65](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/65) |
| [Check 5: an exported belt imports into the other three agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/150) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#67](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/67), [#68](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/68), [#164](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/164) |
| [Check 6: an imported belt carries nothing from the sender](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/151) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#67](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/67), [#68](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/68) |
| [Check 7: the example loads give the documented scores](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/152) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p2 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#100](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/100) |
| [Check 8: an updated skill follows its approval setting](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/153) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#106](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/106) |
| [Check 9: a malware override does not hide a new finding](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/154) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#114](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/114), [#115](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/115) |
| [Check 10: a fake Anthropic listing is not trusted](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/155) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p1 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#108](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/108) |
| [Check 11: one source offline leaves four working](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/156) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p2 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#72](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/72), [#77](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/77), [#78](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/78), [#79](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/79), [#80](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/80), [#81](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/81) |
| [Check 12: the star reminder follows its schedule](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/157) | [Pass the first release checks in all four agents](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/40) | 3 | p3 | S | [#145](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/145), [#138](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/138), [#139](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/139), [#140](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/140) |
| [Publish the first release](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/158) | Epic | 3 | p1 | S | [#143](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/143), [#144](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/144), [#130](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/130), [#132](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/132), [#136](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/136), [#146](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/146), [#147](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/147), [#148](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/148), [#149](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/149), [#150](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/150), [#151](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/151), [#152](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/152), [#153](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/153), [#154](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/154), [#155](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/155), [#156](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/156), [#157](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/157) |
