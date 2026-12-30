import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const beltName = "mixed-expansion";
const primaryName = "primary-guide";
const siblingName = "sibling-guide";
const toolServer = "local-tools";
const toolShortName = "ping";
const toolFullName = `${toolServer}/${toolShortName}`;
const referencePath = "references/details.md";

const primaryShown = `skill ${primaryName}: Synthetic primary guide summary.`;
const siblingShown = `skill ${siblingName}: Synthetic sibling guide summary.`;
const toolShown = `tool ${toolFullName}: Synthetic inert ping tool.`;

const primaryInstructions =
  "Synthetic instructions for the primary guide skill.";
const primaryReference =
  "Synthetic bundled reference details for the primary guide skill.";
const siblingInstructions =
  "Synthetic instructions for the sibling guide skill.";

const beltYaml = [
  "format_version: 1",
  `name: ${beltName}`,
  "version: 1.0.0",
  "description: Synthetic belt with two skills and one inert tool.",
  "license: CC-BY-4.0",
  "tasks:",
  "  - test single-item removal between skill reads",
  "category: testing-and-quality",
  "items:",
  "  - kind: skill",
  `    name: ${primaryName}`,
  "    repo: github.com/example-org/sample-skills",
  `    path: skills/${primaryName}`,
  `    commit: ${"a".repeat(40)}`,
  "  - kind: skill",
  `    name: ${siblingName}`,
  "    repo: github.com/example-org/sample-skills",
  `    path: skills/${siblingName}`,
  `    commit: ${"b".repeat(40)}`,
  "  - kind: tool",
  `    server: ${toolServer}`,
  "    package: npm:@example-org/local-tools@1.0.0",
  "    tools:",
  `      - name: ${toolShortName}`,
  `        fingerprint: sha256:${"c".repeat(64)}`,
  "",
].join("\n");

const skillText = new Map([
  [`${primaryName}\u0000`, primaryInstructions],
  [`${primaryName}\u0000${referencePath}`, primaryReference],
  [`${siblingName}\u0000`, siblingInstructions],
]);

function beltToLoadedItems(belt) {
  const items = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      items.push({
        kind: "skill",
        name: item.name,
        shown: item.name === primaryName ? primaryShown : siblingShown,
      });
    } else {
      for (const tool of item.tools) {
        items.push({
          kind: "tool",
          server: item.server,
          name: tool.name,
          shown: toolShown,
        });
      }
    }
  }
  return items;
}

async function makeTempDir(t, prefix) {
  const raw = await mkdtemp(join(tmpdir(), prefix));
  const resolved = await realpath(raw);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

function makeInertBackend(beltPath) {
  const calls = [];
  const unloaded = [];
  const active = new Set();
  return {
    calls,
    unloaded,
    active,
    value: {
      async search(args) {
        calls.push(["search", args]);
        return "synthetic search result";
      },
      async load(name) {
        calls.push(["load", name]);
        if (name !== beltName) {
          return { status: "refused", message: `${name} is not in fixture` };
        }
        const text = await readFile(beltPath, "utf8");
        const parsed = readBelt(text, "local");
        if (!parsed.ok) {
          return { status: "refused", message: `${name} is unreadable` };
        }
        const items = beltToLoadedItems(parsed.belt);
        for (const item of items) active.add(itemKey(item));
        return { status: "loaded", items };
      },
      async unload(items) {
        const keys = items.map((item) => itemKey(item));
        for (const key of keys) active.delete(key);
        unloaded.push(keys);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return {
          content: [{ type: "text", text: `inert ${server}/${name}` }],
        };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        const key = `${name}\u0000${file ?? ""}`;
        assert.ok(skillText.has(key), `unexpected skill read: ${key}`);
        return skillText.get(key);
      },
      async status(state) {
        const names = Object.keys(state.loads);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

async function callTool(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  return response.result;
}

async function callText(server, name, args = {}) {
  const result = await callTool(server, name, args);
  assert.equal(result.isError, undefined, result.content?.[0]?.text);
  return result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

function loadedKeys(state) {
  return (state.loads[beltName] ?? []).map((item) => itemKey(item));
}

async function runScenario({
  fixtureRoot,
  sessionRoot,
  sessionId,
  removedSelector,
  reopen,
}) {
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  const firstBackend = makeInertBackend(beltPath);
  const firstServer = await createServer({
    backend: firstBackend.value,
    root: sessionRoot,
    sessionId,
  });

  const loaded = await callJson(firstServer, "load", { name: beltName });
  assert.equal(loaded.status, "loaded");
  assert.deepEqual(
    loaded.items.map((item) =>
      item.kind === "tool" ? `tool:${item.name}` : `skill:${item.name}`,
    ),
    [`skill:${primaryName}`, `skill:${siblingName}`, `tool:${toolFullName}`],
  );

  // First read: expand primary skill instructions.
  assert.equal(
    await callText(firstServer, "read_skill", { name: primaryName }),
    primaryInstructions,
  );

  // Remove the selected sibling item from the loaded belt.
  const removed = await callJson(firstServer, "unload", {
    name: removedSelector,
  });
  assert.equal(removed.unloaded, removedSelector);
  assert.deepEqual(removed.sharedKept, []);
  assert.deepEqual(firstBackend.unloaded, [[itemKeyFor(removedSelector)]]);

  const activeBackend = reopen ? makeInertBackend(beltPath) : firstBackend;
  const activeServer = reopen
    ? await createServer({
        backend: activeBackend.value,
        root: sessionRoot,
        sessionId,
      })
    : firstServer;

  // Record backend calls right before checking removed item refusal and second read.
  const callsBeforeSecondPhase = activeBackend.calls.length;

  // Removed item must be unavailable without calling the backend.
  const isToolRemoved = removedSelector === toolFullName;
  const refused = isToolRemoved
    ? await callTool(activeServer, "run_tool", {
        name: toolFullName,
        arguments: { probe: "after-removal" },
      })
    : await callTool(activeServer, "read_skill", { name: siblingName });
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /not loaded/i);
  assert.equal(activeBackend.calls.length, callsBeforeSecondPhase);

  // Second read: bundled reference of the primary skill remains readable.
  assert.equal(
    await callText(activeServer, "read_skill", {
      name: primaryName,
      file: referencePath,
    }),
    primaryReference,
  );

  // The other surviving member also remains usable.
  if (isToolRemoved) {
    assert.equal(
      await callText(activeServer, "read_skill", { name: siblingName }),
      siblingInstructions,
    );
  } else {
    assert.equal(
      await callText(activeServer, "run_tool", {
        name: toolFullName,
        arguments: { check: "survivor" },
      }),
      `inert ${toolFullName}`,
    );
  }

  const session = await openSession(sessionRoot, sessionId);
  return {
    state: session.state,
    score: scoreSession(session.state, { totalContext: 20_000 }),
    scoreInput: toSessionScoreInput(session.state, { totalContext: 20_000 }),
  };
}

function itemKeyFor(selector) {
  return selector === toolFullName
    ? `tool:${toolFullName}`
    : `skill:${selector}`;
}

test("removing sibling skill between reads keeps primary reference readable and matches reopened usage", async (t) => {
  const fixtureRoot = await makeTempDir(t, "single-removal-exp-fixture-");
  const sessionRoot = await makeTempDir(t, "single-removal-exp-session-");
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  await writeFile(beltPath, beltYaml, "utf8");
  const bytesBefore = await readFile(beltPath);

  const uninterrupted = await runScenario({
    fixtureRoot,
    sessionRoot,
    sessionId: "sibling-skill-uninterrupted",
    removedSelector: siblingName,
    reopen: false,
  });
  const reopened = await runScenario({
    fixtureRoot,
    sessionRoot,
    sessionId: "sibling-skill-reopened",
    removedSelector: siblingName,
    reopen: true,
  });

  // Membership and usage must match between reopened and uninterrupted operation.
  assert.deepEqual(reopened.state, uninterrupted.state);
  assert.deepEqual(reopened.scoreInput, uninterrupted.scoreInput);
  assert.deepEqual(reopened.score, uninterrupted.score);

  assert.deepEqual(loadedKeys(reopened.state), [
    `skill:${primaryName}`,
    `tool:${toolFullName}`,
  ]);

  const expectedPrimaryTokens = estimateItemSize(
    primaryShown + primaryInstructions + primaryReference,
  );
  const expectedSiblingTokens = estimateItemSize(siblingShown);
  const expectedToolTokens = estimateItemSize(toolShown);
  assert.equal(
    reopened.state.inContext[`skill:${primaryName}`].tokens,
    expectedPrimaryTokens,
  );
  assert.equal(
    reopened.state.inContext[`skill:${siblingName}`].tokens,
    expectedSiblingTokens,
  );
  assert.equal(
    reopened.state.inContext[`tool:${toolFullName}`].tokens,
    expectedToolTokens,
  );
  assert.equal(
    reopened.score.tokensUsed,
    expectedPrimaryTokens + expectedSiblingTokens + expectedToolTokens,
  );

  // Original saved belt file must remain byte-for-byte unchanged.
  assert.deepEqual(await readFile(beltPath), bytesBefore);
});

test("removing tool between skill reads keeps primary reference readable and matches reopened usage", async (t) => {
  const fixtureRoot = await makeTempDir(t, "single-removal-exp-fixture-");
  const sessionRoot = await makeTempDir(t, "single-removal-exp-session-");
  const beltPath = join(fixtureRoot, `${beltName}.yaml`);
  await writeFile(beltPath, beltYaml, "utf8");
  const bytesBefore = await readFile(beltPath);

  const uninterrupted = await runScenario({
    fixtureRoot,
    sessionRoot,
    sessionId: "tool-uninterrupted",
    removedSelector: toolFullName,
    reopen: false,
  });
  const reopened = await runScenario({
    fixtureRoot,
    sessionRoot,
    sessionId: "tool-reopened",
    removedSelector: toolFullName,
    reopen: true,
  });

  // Membership and usage must match between reopened and uninterrupted operation.
  assert.deepEqual(reopened.state, uninterrupted.state);
  assert.deepEqual(reopened.scoreInput, uninterrupted.scoreInput);
  assert.deepEqual(reopened.score, uninterrupted.score);

  assert.deepEqual(loadedKeys(reopened.state), [
    `skill:${primaryName}`,
    `skill:${siblingName}`,
  ]);

  const expectedPrimaryTokens = estimateItemSize(
    primaryShown + primaryInstructions + primaryReference,
  );
  const expectedSiblingTokens = estimateItemSize(
    siblingShown + siblingInstructions,
  );
  const expectedToolTokens = estimateItemSize(toolShown);
  assert.equal(
    reopened.state.inContext[`skill:${primaryName}`].tokens,
    expectedPrimaryTokens,
  );
  assert.equal(
    reopened.state.inContext[`skill:${siblingName}`].tokens,
    expectedSiblingTokens,
  );
  assert.equal(
    reopened.state.inContext[`tool:${toolFullName}`].tokens,
    expectedToolTokens,
  );
  assert.equal(
    reopened.score.tokensUsed,
    expectedPrimaryTokens + expectedSiblingTokens + expectedToolTokens,
  );

  // Original saved belt file must remain byte-for-byte unchanged.
  assert.deepEqual(await readFile(beltPath), bytesBefore);
});
