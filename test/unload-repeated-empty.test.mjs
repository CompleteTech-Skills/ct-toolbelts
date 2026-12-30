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

const readSkill = {
  kind: "skill",
  name: "read-guide",
  shown: "skill read-guide: synthetic guide",
};
const untouchedSkill = {
  kind: "skill",
  name: "untouched-guide",
  shown: "skill untouched-guide: synthetic guide",
};
const shownTool = {
  kind: "tool",
  server: "docs",
  name: "lookup",
  shown: "tool docs/lookup: synthetic definition",
};

function makeBackend() {
  const cleanupCalls = [];
  const backendCalls = [];
  return {
    cleanupCalls,
    backendCalls,
    backend: {
      async search() {
        backendCalls.push(["search"]);
        return "found";
      },
      async load(name) {
        backendCalls.push(["load", name]);
        return {
          status: "loaded",
          items: [readSkill, untouchedSkill, shownTool],
        };
      },
      async unload(items) {
        cleanupCalls.push(items);
      },
      async runTool(server, name) {
        backendCalls.push(["runTool", server, name]);
        return { content: [{ type: "text", text: `${server}/${name}` }] };
      },
      async readSkill(name) {
        backendCalls.push(["readSkill", name]);
        return `Instructions for ${name}: ${"r".repeat(120)}`;
      },
      async lookUpTool({ server, name }) {
        backendCalls.push(["lookUpTool", server, name]);
        return { name, description: `Definition for ${server}/${name}` };
      },
      async runScript() {
        throw new Error("runScript should not be called");
      },
      async status(state) {
        const loaded = Object.values(state.loads)
          .flat()
          .map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          );
        const inContext = Object.values(state.inContext).map(
          (item) => `${item.name} (${item.tokens} tokens)`,
        );
        return `Available members: ${loaded.join(", ") || "nothing"}\nRetained context: ${inContext.join(", ") || "nothing"}`;
      },
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "unload-repeat-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeServer(root, sessionId, backend) {
  return createServer({ backend, root, sessionId, codeMode: true });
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

function occurrences(text, value) {
  return text.split(value).length - 1;
}

test("repeated unload-all preserves retained context without repeating cleanup", async (t) => {
  const root = await makeRoot(t);
  const firstBackend = makeBackend();
  const firstServer = await makeServer(
    root,
    "same-session",
    firstBackend.backend,
  );

  await call(firstServer, "load", { name: "mixed-guide" });
  assert.equal(
    await call(firstServer, "read_skill", { name: readSkill.name }),
    `Instructions for ${readSkill.name}: ${"r".repeat(120)}`,
  );
  await call(firstServer, "look_up_tool", { name: "docs/lookup" });

  const firstRemoval = await callJson(firstServer, "unload");
  assert.equal(firstRemoval.unloaded, "all");
  assert.deepEqual(firstRemoval.loads, {});
  assert.deepEqual(firstRemoval.stillLoaded, []);
  assert.deepEqual(firstRemoval.sharedKept, []);
  assert.deepEqual(
    firstRemoval.staysInContext.map(({ kind, name }) => ({ kind, name })),
    [
      { kind: "skill", name: "read-guide" },
      { kind: "skill", name: "untouched-guide" },
      { kind: "tool", name: "docs/lookup" },
    ],
  );
  assert.match(firstRemoval.message, /read-guide/);
  assert.match(firstRemoval.message, /docs\/lookup/);
  assert.match(firstRemoval.message, /new session to clear/i);
  assert.equal(firstBackend.cleanupCalls.length, 1);
  assert.deepEqual(firstBackend.cleanupCalls[0], [
    readSkill,
    untouchedSkill,
    shownTool,
  ]);

  const repeatedRemoval = await callJson(firstServer, "unload");
  assert.match(repeatedRemoval.message, /^Nothing was loaded\./);
  for (const name of ["read-guide", "untouched-guide", "docs/lookup"]) {
    assert.equal(occurrences(repeatedRemoval.message, name), 1);
  }
  assert.deepEqual(repeatedRemoval.staysInContext, []);
  assert.equal(firstBackend.cleanupCalls.length, 1);
  const repeatedStatus = await call(firstServer, "status");
  assert.match(repeatedStatus, /Available members: nothing/);
  assert.match(repeatedStatus, /Retained context: read-guide \(/);
  assert.match(repeatedStatus, /untouched-guide \(/);
  assert.match(repeatedStatus, /docs\/lookup \(/);

  const reopenedBackend = makeBackend();
  const reopenedServer = await makeServer(
    root,
    "same-session",
    reopenedBackend.backend,
  );
  const reopenedRemoval = await callJson(reopenedServer, "unload");
  assert.match(reopenedRemoval.message, /^Nothing was loaded\./);
  assert.deepEqual(reopenedRemoval.loads, {});
  assert.deepEqual(reopenedRemoval.staysInContext, []);
  assert.match(
    reopenedRemoval.message,
    /Earlier items still in the conversation/,
  );
  assert.match(reopenedRemoval.message, /read-guide/);
  assert.match(reopenedRemoval.message, /untouched-guide/);
  assert.match(reopenedRemoval.message, /docs\/lookup/);
  for (const name of ["read-guide", "untouched-guide", "docs/lookup"]) {
    assert.equal(occurrences(reopenedRemoval.message, name), 1);
  }
  assert.equal(reopenedBackend.cleanupCalls.length, 0);

  const persisted = (await openSession(root, "same-session")).state;
  assert.deepEqual(persisted.loads, {});
  assert.deepEqual(Object.keys(persisted.inContext).sort(), [
    "skill:read-guide",
    "skill:untouched-guide",
    "tool:docs/lookup",
  ]);
  const residentTokens = Object.fromEntries(
    Object.entries(persisted.inContext).map(([key, item]) => [
      key,
      item.tokens,
    ]),
  );
  const retainedInput = toSessionScoreInput(persisted, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(retainedInput.items.length, 3);
  assert.equal(retainedInput.items.filter((item) => item.resident).length, 3);
  const retainedScore = scoreSession(persisted, {
    freeContext: 20_000,
    residentTokens,
  });
  assert.equal(retainedScore.itemCount, 3);
  assert.equal(
    retainedScore.tokensUsed,
    Object.values(persisted.inContext).reduce(
      (total, item) => total + item.tokens,
      0,
    ),
  );

  const freshBackend = makeBackend();
  const freshServer = await makeServer(
    root,
    "fresh-session",
    freshBackend.backend,
  );
  const freshStatus = await call(freshServer, "status");
  assert.match(freshStatus, /Available members: nothing/);
  assert.match(freshStatus, /Retained context: nothing/);
  const freshState = (await openSession(root, "fresh-session")).state;
  assert.deepEqual(freshState, { loads: {}, inContext: {} });
  const freshScore = scoreSession(freshState, { totalContext: 20_000 });
  assert.equal(freshScore.itemCount, 0);
  assert.equal(freshScore.tokensUsed, 0);
  assert.deepEqual(freshBackend.cleanupCalls, []);
});
