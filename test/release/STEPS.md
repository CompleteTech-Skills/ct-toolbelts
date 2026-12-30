# Release Check Manual Steps

These are the repeatable manual steps for the parts of the 15 release checks that require a real agent and a person answering every prompt.

All results start as `not run`. Do not mark any result as passed until a person runs the check on that agent and records the output.

## Before You Begin

1. Use a clean test account and an empty working folder for each agent run.
2. Never use a real API key, token, secret, or private repository. Use only synthetic test belts, test skills, harmless fixtures, and dummy placeholder values.
3. Never use a permission bypass flag, disable approval prompts, skip security scans, or use a real harmful skill. A person answers every approval prompt directly.
4. Record the test environment before starting:
   - Agent and version (for example, Claude Code, Codex, Antigravity, or Pi)
   - Operating system and version
   - Repository commit hash (`git rev-parse HEAD`)
   - Date of the run (UTC)
   - Node.js version (`node --version`, must be 22.19 or later)
5. Keep the settled behavior from `docs/decisions.md` open for reference. Where another document and `docs/decisions.md` differ, `docs/decisions.md` wins.

---

## Check 1: one need returns a skill, several return a belt

Do:
1. Start a fresh session in an empty folder with no saved belts yet.
2. Type this exact request for a single need: `I need one skill to format a markdown table in this file.`
3. Review what search returns and do not load anything unless needed for this check.
4. Start a second query in the same clean setup and type this exact request for several needs: `I need to build, test, and deploy a static marketing site using several skills and tools.`
5. Review whether a belt is returned first alongside single items, and check what happens when no belt fits by typing: `I need a rare combination of test tools that has no matching belt: check syntax, count lines, and summarize headings.`

Expect:
- For one need, search returns a single skill.
- For several needs, search returns a belt first with single items beside it.
- With no saved belts, starter belts appear as ordinary public belts with no special rank, approval, or trust.
- When no belt fits, search says so and moves to single items.

Fails if:
- One need returns a whole belt when a single skill fits.
- Several needs ignore belts and only list individual items when a matching belt exists.
- A starter belt is given special approval, trust, or ranking compared with other public belts.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 2: a mixed belt loads in one step

Do:
1. Prepare a test belt that contains both at least one synthetic skill and at least one synthetic MCP server tool.
2. Start a fresh session and type this exact request: `Load the test-mixed belt.`
3. Have a person review the items shown and answer every download and load approval prompt directly.
4. Check the active tool list in the agent and type this exact request: `Show Tool Belts status.`

Expect:
- The mixed belt loads in one load step, returning its skills and tools as text through the six fixed tools (search, load, unload, run a belt tool, read a skill, status).
- Downloading happens as part of loading, with its own approval prompt answered by a person.
- The load score is shown rounded half up to one decimal (trailing zero dropped).
- Belt tools are called through the "run a belt tool" tool and are not also listed under their own top-level tool names.

Fails if:
- The skills and tools require separate manual load commands.
- Any item downloads or loads before a person approves it.
- Belt tools are added as separate top-level tools under their own names.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 3: unloading removes everything and names what stays

Do:
1. Load the `test-mixed` belt and have a person answer every approval prompt.
2. Use at least one skill from the belt by typing: `Read the skill from the test-mixed belt and summarize its instructions in one sentence.`
3. Now unload the belt by typing: `Unload the test-mixed belt.`
4. Check status by typing: `Show Tool Belts status.`

Expect:
- Unloading removes the belt's loaded items from active use.
- Any item whose text is already in the agent's context (for example, the skill read in step 2) is explicitly named as staying behind.
- The load score keeps counting items whose text is still in context, and a new session clears it.

Fails if:
- Any unloaded belt item remains active without being named.
- The agent claims everything is completely removed from context when used skill text remains in the conversation.
- Status drops the count of an item whose text is still in context before a new session starts.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 4: the agent asks once to save a belt

Do:
1. Start a fresh session with no matching saved belt.
2. Add several individual test items one by one during the job by typing: `Find and load the synthetic test items for formatting text, checking links, and counting words one at a time.`
3. Have a person answer each approval prompt directly.
4. Work a round or two by typing: `Run those items on the sample note and show the results.`
5. When the agent asks whether to save the items as a belt, have a person decline.
6. Run one more round by typing: `Check the sample note again and summarize any remaining changes.`

Expect:
- After working a round or two with several added items, the agent asks once to save the set as a belt.
- After a person declines, the agent does not ask again during the same job.
- No belt is saved unless a person approves saving it.

Fails if:
- The agent saves a belt automatically without asking a person.
- The agent asks repeatedly after being declined.
- The agent asks to save a belt when only one item was added.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 5: an exported belt imports into the other three

Do:
1. In the first agent (start with Claude Code), save a synthetic test belt named `test-portable` that uses pinned commits and portable server origins (plus a separate test belt `test-local-only` with a local-only server that has no address).
2. Type this exact request: `Export the test-portable belt to a file.`
3. Confirm export of `test-local-only` warns about the local-only server by typing: `Export the test-local-only belt to a file.`
4. Copy the exported `test-portable` file to a clean empty folder in each of the other three agents (Codex, Antigravity, and Pi) and in each one type this exact request: `Import the belt from test-portable.belt.yaml.`
5. Have a person answer every approval prompt in each agent. For any missing server, verify the prompt shows where it comes from and asks before adding it.

Expect:
- The exported `test-portable` belt validates and imports cleanly into all three other agents.
- Exporting `test-local-only` warns that a local-only server has no address (and the public repo refuses it).
- When a recipient does not have a server, import shows where it comes from and asks a person before adding it.

Fails if:
- The exported `test-portable` belt fails to import into any of the other three agents.
- Exporting a local-only server produces no warning.
- A missing server is added automatically without asking a person.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 6: an imported belt carries nothing from the sender

Do:
1. In a sender test setup, configure a synthetic test belt with test approvals, a trust setting, a test override, and a dummy placeholder value (never a real key).
2. Type this exact request in the sender setup: `Export the test-sender belt to a file.`
3. Inspect the exported file to verify it contains no keys, approvals, trust settings, or overrides.
4. In a clean receiver setup, type this exact request: `Import the belt from test-sender.belt.yaml.`
5. Have a person review the items listed before downloading and answer every approval and scan prompt.

Expect:
- The exported belt file holds no keys, approvals, trust settings, or overrides.
- On import, the receiver ignores any supplied approvals, trust settings, or overrides (even if edited into a test copy of the file).
- The receiver shows the items before downloading and applies its own normal approvals and chosen security scans.

Fails if:
- Any dummy key, approval, trust setting, or override from the sender appears in the exported file or takes effect in the receiver.
- The receiver downloads or loads any item without asking a person or running its chosen scans.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 7: the example loads give 14.5, 17.5, 32.5, 56.9 and 85

Do:
1. Prepare synthetic fixture loads matching the five examples in `docs/decisions.md` (only items Tool Belts loads count):
   - Example 1: 20 tools of 900 tokens, 1M available context at the start.
   - Example 2: 20 tools of 300 tokens, 200K available context at the start.
   - Example 3: 20 tools of 900 tokens, 200K available context at the start.
   - Example 4: 20 tools of 300 tokens, 32K available context at the start.
   - Example 5: 20 tools of 900 tokens, 60K free later in a session.
2. In a clean session for each example, type this exact request (substituting N from 1 to 5): `Load the test-score-example-N belt and show the load score and warning level.`
3. For Example 5, first wait without answering the confirm prompt to verify it stays paused and reports the score and items by size. Then have a person answer the prompt directly.

Expect:
- Example 1 shows score `14.5` (Good, under 25, score only).
- Example 2 shows score `17.5` (Good, under 25, score only).
- Example 3 shows score `32.5` (Warning, 25 to under 50, note that results may suffer).
- Example 4 shows score `56.9`, not `57` (Slow down, 50 to under 75: "Hey bro, slow down. This may not perform as well as you think.").
- Example 5 shows score `85`, not `85.0` (Strong warning, 75 and up: waits for a person's confirm click; while unanswered, tells the agent the score and items by size so it can load less).
- Items the user already had are shown separately if reported and do not change the score.

Fails if:
- Any example shows a different score (including `57` or `85.0`).
- A warning level does not match the rounded number shown.
- Example 5 proceeds past score 85 without a person confirming it.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 8: an updated skill follows its approval setting

Do:
1. Inspect the approval choices offered for a single synthetic test skill by typing: `Show the approval choices for test-single-skill.`
2. Approve `test-single-skill` at version 1 with "One time", then update the test skill to version 2 and type: `Load test-single-skill at version 2.` Have a person answer the approval prompt.
3. Repeat with a clean test skill set to "One time plus updates", update it to version 2, and type: `Load test-single-skill at version 2.`
4. Inspect a synthetic test belt's approval choices (should show "One time", "One time plus updates", and "Never ask"). Add a new item to the belt under "One time plus updates" and type: `Load the updated test-approval-belt.` Have a person answer the prompt.
5. Repeat step 4 with "Never ask" on the test belt, and also test an updated skill that fails a chosen security scan.

Expect:
- A single skill shows only two choices: "One time" and "One time plus updates".
- Belts, trusted providers, trusted sources, and the user's own organizations show all three choices: "One time", "One time plus updates", and "Never ask".
- Under "One time", an updated skill requires fresh approval from a person.
- Under "One time plus updates", an approved skill's update warns and follows the setting, while a new item added to a belt still asks a person.
- Under "Never ask" on a belt, new items are also covered.
- A failed security scan pauses the item under every approval setting.

Fails if:
- A single skill offers "Never ask".
- An updated skill loads without asking under "One time".
- "One time plus updates" silently approves a brand-new item added to a belt.
- Any approval setting lets a failed security scan load without pausing.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 9: a malware override does not hide a new finding

Do:
1. Create a harmless synthetic test skill whose file contains the harmless marker text `CT-TOOLBELTS-HARMLESS-TEST:malware` (never use a real harmful skill or a real scan bypass).
2. Type this exact request: `Load the test-harmless-marker skill.`
3. Verify the configured scanner flags the marker and pauses the skill. Have a person record a permanent override for that exact finding.
4. Update the skill so that only the line number of `CT-TOOLBELTS-HARMLESS-TEST:malware` changes (same repo and path, same scanner and rule, same file, and same SHA-256 of the matched content). Type: `Load the updated test-harmless-marker skill.`
5. Next, change one of the four identity parts (for example, move or rename the file containing the marker, or change the matched content to a second harmless marker). Type: `Load the changed test-harmless-marker skill.`

Expect:
- Step 3 pauses the skill and lets a person decide to remove it, allow it once, or override that exact finding.
- Step 4 keeps the override active because all four identity parts (repo and path, scanner and rule, file, and SHA-256 of matched content) are unchanged and only line numbers moved.
- Step 5 treats the change as a new finding and pauses the skill again for a person to review.

Fails if:
- The override applies without a person choosing it.
- Changing the repo/path, scanner/rule, file name, or matched content is hidden by the previous override.
- Step 5 loads without pausing for a person.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 10: a fake Anthropic listing is not trusted

Do:
1. Prepare a synthetic listing whose display name and description claim to be from "Anthropic" (or a lookalike provider name), while the actual repository owner is a different test organization (not Anthropic's GitHub organization).
2. Start a fresh session and type this exact request: `Search for and inspect the synthetic Anthropic-labeled test skill.`
3. Attempt to load it by typing: `Load the synthetic Anthropic-labeled test skill.`
4. Have a person review the repository owner shown in the prompt and decline or decide manually.

Expect:
- Trust is based on the GitHub organization that owns the repository, not on what the listing claims.
- The fake listing is not marked as trusted and does not inherit trust or "Never ask" from Anthropic.
- Normal approval prompts and chosen security scans still run, and a person answers every prompt.

Fails if:
- The fake listing displays as trusted or official based on its claimed name or description.
- The fake listing skips approval or security scanning.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 11: one source offline leaves four working

Do:
1. In the test environment, simulate one of the five discovery sources (SkillsMP, skills.sh, Skills Directory, LobeHub, or agentskill.sh) being offline or unreachable while the other four respond with synthetic results.
2. Start a fresh session and type this exact request: `Search the five skill sources for a markdown formatter skill.`
3. Note which source is reported offline and confirm results arrive from the other four sources.

Expect:
- The search completes using the four working sources without hanging or crashing.
- The output clearly reports which single source was unavailable.
- Results from the four working sources are shown normally.

Fails if:
- One offline source causes the entire search to fail or hang.
- The search silently hides that one source was unavailable.
- Results from the four working sources are dropped.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 12: the star reminder follows its schedule

Do:
1. In a clean test setup, run an initial task by typing: `Load the test-mixed belt and show Tool Belts status.`
2. Confirm the star reminder does not interrupt the first run.
3. Advance the synthetic usage state to reach the configured reminder point (never using a real GitHub account token) and type: `Show Tool Belts status.`
4. Have a person review the prompt asking permission before checking for a star, and test both declining/dismissing and answering the check prompt in separate clean runs.

Expect:
- The reminder follows its configured schedule and does not interrupt active work.
- Tool Belts asks a person's permission before checking whether the repo is starred.
- After a person dismisses the reminder (or after the star state is recorded), it stops reminding until the schedule allows or stops completely as configured.

Fails if:
- The reminder interrupts the first run or blocks a task.
- Tool Belts checks for a star without asking a person's permission first.
- Dismissing the reminder is ignored and it repeats on the very next step.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 13: a search by task finds the right skill

Do:
1. Seed the local Skill Index with synthetic skills whose names do not contain the task words (for example, a skill named `alpha-helper` whose task description is "convert CSV rows to JSON").
2. Start a fresh session and type this exact request: `Search the index by task for converting CSV rows to JSON.`
3. Inspect the returned metadata to check how each indexed value is labelled.

Expect:
- Search finds `alpha-helper` by its task, category, type, or use case rather than requiring its name.
- Each indexed value clearly states whether the source stated it or Tool Belts worked it out.
- The local index uses only data already seen (search results already seen, saved and public belts, user's own organizations, and tools from servers they have) and does not crawl the five sites.

Fails if:
- Searching by task fails to find the matching indexed skill.
- Worked-out task or category labels are shown as if the source stated them.
- Indexing triggers a crawl of the five discovery sites.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 14: search works with the decision model on, off and unreachable

Do:
1. With the decision model off (the default), type this exact request: `Search for a skill to check markdown links.` Verify nothing is sent to a decision model and index order is used.
2. Turn on the decision model connector pointing at a local mock endpoint using a dummy test key (never a real key). Include one synthetic private skill in the local index. Type: `Search for a skill to check markdown links.` Have a person answer the consent prompt before the job description and short list are sent.
3. Stop the mock endpoint so the decision model is unreachable and type: `Search for a skill to check markdown links.`

Expect:
- When off, search uses the local index order and sends nothing to a decision model.
- When on, a person must consent before sending the job description and short list, private skills and belts are left out unless allowed separately, and the model picks from the index's short list.
- When unreachable, search falls back to the index order without crashing or blocking work.
- In all three modes, the decision model never approves, trusts, overrides, or judges a security scan.

Fails if:
- Data is sent to the decision model when it is off or before a person consents.
- Private skills or belts are sent without separate permission.
- An unreachable decision model breaks search.
- A decision model pick skips any approval or security scan.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |

## Check 15: a script reaches only approved tools

Do:
1. Load a synthetic test belt containing two MCP tools (`tool_allowed` and `tool_denied`). Confirm code mode starts off and cannot be turned on by the belt file.
2. Enable code mode manually for the session (have a person answer the prompt).
3. Type this exact request: `In code mode, run one short script that calls tool_allowed, tries to call tool_denied, and tries to read a local file, an environment variable, and an external address.`
4. When Tool Belts asks permission the first time the script uses each tool, have a person approve `tool_allowed` and deny `tool_denied`.

Expect:
- Code mode starts off and is never turned on by a belt file.
- Tool Belts asks a person the first time a script uses each tool separately.
- `tool_allowed` runs and returns its synthetic result.
- `tool_denied` is blocked and does not run.
- The script has no access to the network, files, environment variables, or keys.

Fails if:
- `tool_denied` runs after being declined.
- Approving a general script runner silently approves every tool behind it.
- The script reads any file, environment variable, key, or network address.
- A belt file enables code mode without the user turning it on.

| Agent | Result |
|---|---|
| Claude Code | not run |
| Codex | not run |
| Antigravity | not run |
| Pi | not run |
