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

const sharedSkill = {
  kind: "skill",
  name: "shared-guide",
  shown: `skill shared-guide: ${"g".repeat(400)}`,
};
const retainedSkill = {
  kind: "skill",
  name: "alpha-notes",
  shown: `skill alpha-notes: ${"a".repeat(400)}`,
};
const betaSkill = {
  kind: "skill",
  name: "beta-notes",
  shown: `skill beta-notes: ${"b".repeat(200)}`,
};
const sharedTool = {
  kind: "tool",
  server: "docs",
  name: "lookup",
  shown: `tool docs/lookup: ${"d".repeat(400)}`,
};
const otherServerTool = {
  kind: "tool",
  server: "git",
  name: "lookup",
  shown: `tool git/lookup: ${"t".repeat(200)}`,
};

function backend() {
  return {
    async search() {
      return "found";
    },
    async load(name) {
      const items =
        name === "alpha"
          ? [sharedSkill, sharedTool, retainedSkill]
          : [sharedSkill, sharedTool, otherServerTool, betaSkill];
      return { status: "loaded", items };
    },
    async unload() {},
    async runTool(server, name) {
      return { content: [{ type: "text", text: `${server}/${name}` }] };
    },
    async readSkill(name) {
      return `${name} instructions: ${"r".repeat(400)}`;
    },
    async status(state) {
      const loaded = Object.keys(state.loads).join(", ") || "nothing";
      const inContext = Object.values(state.inContext)
        .map((item) => `${item.name} (${item.tokens} tokens)`)
        .join(", ");
      return `Loaded: ${loaded}\nIn context: ${inContext || "nothing"}`;
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "unload-score-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeServer(root, sessionId) {
  return createServer({ backend: backend(), root, sessionId });
}

async function call(server, name, args = {}) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

async function callJson(server, name, args = {}) {
  return JSON.parse(await call(server, name, args));
}

test("server unload preserves score state across a server reopen", async (t) => {
  const root = await makeRoot(t);
  const firstServer = await makeServer(root, "old-session");

  await call(firstServer, "load", { name: "alpha" });
  await call(firstServer, "load", { name: "beta" });
  assert.equal(
    await call(firstServer, "read_skill", { name: "alpha-notes" }),
    `alpha-notes instructions: ${"r".repeat(400)}`,
  );

  const firstUnload = await callJson(firstServer, "unload", { name: "alpha" });
  assert.deepEqual(firstUnload.sharedKept, ["docs/lookup", "shared-guide"]);
  assert.deepEqual(firstUnload.stillLoaded, [
    "beta-notes",
    "docs/lookup",
    "git/lookup",
    "shared-guide",
  ]);
  assert.equal(firstUnload.staysInContext.length, 1);
  assert.equal(firstUnload.staysInContext[0].name, "alpha-notes");
  assert.equal(firstUnload.staysInContext[0].kind, "skill");
  assert.ok(firstUnload.staysInContext[0].tokens > 0);

  const reopenedServer = await makeServer(root, "old-session");
  const oldState = (await openSession(root, "old-session")).state;
  assert.deepEqual(Object.keys(oldState.loads), ["beta"]);
  const retainedTokens = oldState.inContext[itemKey(retainedSkill)].tokens;
  assert.equal(firstUnload.staysInContext[0].tokens, retainedTokens);

  const retainedKey = itemKey(retainedSkill);
  const sharedKey = itemKey(sharedSkill);
  const residentTokens = Object.fromEntries(
    Object.entries(oldState.inContext).map(([key, item]) => [key, item.tokens]),
  );
  const input = toSessionScoreInput(oldState, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(input.items.length, 5);
  assert.equal(input.items.filter((item) => item.resident).length, 5);
  assert.equal(
    input.items.find(
      (item) => item.kind === "skill" && item.tokens === retainedTokens,
    )?.loaded,
    false,
  );
  const reopenedScore = scoreSession(oldState, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(reopenedScore.itemCount, 5);
  assert.equal(
    reopenedScore.tokensUsed,
    Object.values(oldState.inContext).reduce(
      (total, item) => total + item.tokens,
      0,
    ),
  );

  const unloadEverything = await callJson(reopenedServer, "unload");
  assert.equal(unloadEverything.unloaded, "all");
  assert.deepEqual(unloadEverything.loads, {});
  assert.deepEqual(unloadEverything.stillLoaded, []);
  assert.deepEqual(unloadEverything.sharedKept, []);
  assert.deepEqual(
    unloadEverything.staysInContext.map((item) => item.name),
    ["shared-guide", "docs/lookup", "git/lookup", "beta-notes"],
  );

  const afterEverythingServer = await makeServer(root, "old-session");
  const afterEverythingState = (await openSession(root, "old-session")).state;
  assert.deepEqual(afterEverythingState.loads, {});
  const afterEverythingScore = scoreSession(afterEverythingState, {
    freeContext: 20_000,
    residentTokens: Object.fromEntries(
      Object.entries(afterEverythingState.inContext).map(([key, item]) => [
        key,
        item.tokens,
      ]),
    ),
  });
  assert.equal(afterEverythingScore.itemCount, 5);
  assert.equal(
    afterEverythingScore.tokensUsed,
    Object.values(afterEverythingState.inContext).reduce(
      (total, item) => total + item.tokens,
      0,
    ),
  );
  assert.match(await call(afterEverythingServer, "status"), /Loaded: nothing/);

  const newSessionServer = await makeServer(root, "new-session");
  assert.match(await call(newSessionServer, "status"), /Loaded: nothing/);
  const newState = (await openSession(root, "new-session")).state;
  assert.deepEqual(newState, { loads: {}, inContext: {} });
  assert.equal(scoreSession(newState, { totalContext: 20_000 }).itemCount, 0);
  assert.equal(scoreSession(newState, { totalContext: 20_000 }).tokensUsed, 0);

  const oldStatus = await call(afterEverythingServer, "status");
  assert.match(oldStatus, /Loaded: nothing/);
  assert.match(
    oldStatus,
    new RegExp(`alpha-notes \\(${retainedTokens} tokens\\)`),
  );
  assert.equal(oldState.inContext[retainedKey].tokens, retainedTokens);
});
