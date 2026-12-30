import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import {
  scoreSession,
  toSessionScoreInput,
} from "../packages/server/src/session-score-input.ts";
import { openSession } from "../packages/server/src/session-state.ts";
import { itemKey } from "../packages/server/src/unload-plan.ts";

const sharedTool = {
  kind: "tool",
  server: "docs",
  name: "lookup",
  shown: `tool docs/lookup: ${"d".repeat(200)}`,
};
const alphaSkill = {
  kind: "skill",
  name: "alpha-notes",
  shown: `skill alpha-notes: ${"a".repeat(200)}`,
};
const alphaSkillText = `alpha-notes instructions: ${"r".repeat(400)}`;

function makeStubBackend({
  cleanupCalls,
  readSkillCalls,
  runToolCalls,
  failNextCleanup,
}) {
  let shouldFailCleanup = failNextCleanup;
  return {
    async search() {
      return "none";
    },
    async load(name) {
      if (name === "alpha-belt") {
        return { status: "loaded", items: [sharedTool, alphaSkill] };
      }
      if (name === "beta-belt") {
        return { status: "loaded", items: [sharedTool] };
      }
      return { status: "refused", message: `Unknown belt: ${name}` };
    },
    async unload(items) {
      cleanupCalls.push(items.map((item) => ({ ...item })));
      if (shouldFailCleanup) {
        shouldFailCleanup = false;
        throw new Error("synthetic cleanup failure");
      }
    },
    async runTool(server, name, args) {
      runToolCalls.push({ server, name, args: structuredClone(args) });
      return {
        content: [{ type: "text", text: `${server}/${name}:${args.query}` }],
      };
    },
    async readSkill(name, file) {
      readSkillCalls.push({ name, file });
      if (name === "alpha-notes" && file === undefined) return alphaSkillText;
      throw new Error(`unexpected skill read: ${name}`);
    },
    async status(state) {
      const loaded = Object.keys(state.loads).sort().join(", ") || "nothing";
      const inContext = Object.values(state.inContext)
        .map((item) => `${item.name} (${item.tokens} tokens)`)
        .join(", ");
      return `Loaded: ${loaded}\nIn context: ${inContext || "nothing"}`;
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "unload-cleanup-restart-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function callRaw(server, name, args = {}) {
  return server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

async function callText(server, name, args = {}) {
  const response = await callRaw(server, name, args);
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await callText(server, name, args));
}

test("unload persists removal when backend cleanup fails and avoids duplicate cleanup after restart", async (t) => {
  const root = await makeRoot(t);
  const sessionId = "cleanup-failure-session";
  const cleanupCalls = [];
  const readSkillCalls = [];
  const runToolCalls = [];

  const firstServer = await createServer({
    backend: makeStubBackend({
      cleanupCalls,
      readSkillCalls,
      runToolCalls,
      failNextCleanup: true,
    }),
    root,
    sessionId,
  });

  await callJson(firstServer, "load", { name: "alpha-belt" });
  await callJson(firstServer, "load", { name: "beta-belt" });
  assert.equal(
    await callText(firstServer, "read_skill", { name: "alpha-notes" }),
    alphaSkillText,
  );
  assert.equal(readSkillCalls.length, 1);

  const beforeUnload = (await openSession(root, sessionId)).state;
  const retainedKey = itemKey(alphaSkill);
  const retainedTokens = beforeUnload.inContext[retainedKey].tokens;
  assert.ok(retainedTokens > 0);

  // First unload: backend cleanup rejects after the belt removal is persisted.
  const firstUnload = await callJson(firstServer, "unload", {
    name: "alpha-belt",
  });
  assert.equal(firstUnload.unloaded, "alpha-belt");
  assert.deepEqual(Object.keys(firstUnload.loads), ["beta-belt"]);
  assert.deepEqual(firstUnload.sharedKept, ["docs/lookup"]);
  assert.deepEqual(firstUnload.stillLoaded, ["docs/lookup"]);
  assert.deepEqual(firstUnload.staysInContext, [
    { name: "alpha-notes", kind: "skill", tokens: retainedTokens },
  ]);
  assert.match(
    firstUnload.message,
    /Cleanup failed: synthetic cleanup failure/,
  );

  // Recreate the server over the same state directory before any other command.
  const restartedServer = await createServer({
    backend: makeStubBackend({
      cleanupCalls,
      readSkillCalls,
      runToolCalls,
      failNextCleanup: false,
    }),
    root,
    sessionId,
  });

  // Removed skill is no longer readable and does not call the backend stub.
  const readAfterRestart = await callRaw(restartedServer, "read_skill", {
    name: "alpha-notes",
  });
  assert.equal(readAfterRestart.result.isError, true);
  assert.match(
    readAfterRestart.result.content[0].text,
    /alpha-notes is not loaded/,
  );
  assert.equal(readSkillCalls.length, 1);

  // Retained text from the removed skill still counts in persisted state, status, and load score.
  const persisted = (await openSession(root, sessionId)).state;
  assert.deepEqual(Object.keys(persisted.loads), ["beta-belt"]);
  assert.equal(persisted.inContext[retainedKey].tokens, retainedTokens);

  const statusText = await callText(restartedServer, "status");
  assert.match(statusText, /Loaded: beta-belt/);
  assert.match(
    statusText,
    new RegExp(`alpha-notes \\(${retainedTokens} tokens\\)`),
  );

  const residentTokens = Object.fromEntries(
    Object.entries(persisted.inContext).map(([key, item]) => [
      key,
      item.tokens,
    ]),
  );
  const scoreInput = toSessionScoreInput(persisted, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(
    scoreInput.items.find(
      (item) => item.kind === "skill" && item.tokens === retainedTokens,
    )?.loaded,
    false,
  );
  const score = scoreSession(persisted, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(score.itemCount, 2);
  assert.equal(
    score.tokensUsed,
    Object.values(persisted.inContext).reduce(
      (sum, item) => sum + item.tokens,
      0,
    ),
  );

  // Shared item remains usable via run_tool.
  const toolResponse = await callRaw(restartedServer, "run_tool", {
    name: "docs/lookup",
    arguments: { query: "still-loaded" },
  });
  assert.equal(toolResponse.result.isError, undefined);
  assert.equal(toolResponse.result.content[0].text, "docs/lookup:still-loaded");
  assert.deepEqual(runToolCalls, [
    { server: "docs", name: "lookup", args: { query: "still-loaded" } },
  ]);

  // Unload the remaining belt and verify no duplicate cleanup arguments are passed.
  const secondUnload = await callJson(restartedServer, "unload", {
    name: "beta-belt",
  });
  assert.equal(secondUnload.unloaded, "beta-belt");
  assert.deepEqual(secondUnload.loads, {});
  assert.deepEqual(secondUnload.sharedKept, []);
  assert.deepEqual(secondUnload.stillLoaded, []);
  assert.deepEqual(
    secondUnload.staysInContext.map((item) => item.name),
    ["docs/lookup"],
  );
  assert.doesNotMatch(secondUnload.message, /Cleanup failed:/);

  assert.equal(cleanupCalls.length, 2);
  assert.deepEqual(cleanupCalls[0], [alphaSkill]);
  assert.deepEqual(cleanupCalls[1], [sharedTool]);

  const flattenedKeys = cleanupCalls.flat().map(itemKey);
  assert.equal(new Set(flattenedKeys).size, flattenedKeys.length);
  assert.deepEqual(flattenedKeys, [itemKey(alphaSkill), itemKey(sharedTool)]);
});
