import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { prepareTools } from "../packages/server/src/belt-item-prepare.ts";
import { loadBelt } from "../packages/server/src/belt-load.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const belt = "review-notes";
const entries = [
  {
    kind: "skill",
    name: "review",
    repo: "github.com/example/skills",
    path: "skills/review",
    commit: "a".repeat(40),
  },
  {
    kind: "tool",
    server: "notes",
    package: "npm:notes@1.0.0",
    tools: [
      { name: "list", fingerprint: "sha256:" + "b".repeat(64) },
      { name: "publish", fingerprint: "sha256:" + "c".repeat(64) },
    ],
  },
];

const skill = { kind: "skill", name: "review", shown: "Review notes" };
const list = {
  kind: "tool",
  server: "notes",
  name: "list",
  shown: "List entries",
};
const publish = {
  kind: "tool",
  server: "notes",
  name: "publish",
  shown: "Publish the reviewed entries to the notes page.",
};
const partial = [skill, list];
const full = [skill, list, publish];
const failures = [
  {
    label: "notes/publish",
    status: "waiting",
    reason: "Tool is held pending approval.",
  },
];

async function session(t, ...attempts) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-retry-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = [];
  const activeTools = new Set();
  const backend = {
    async load(name) {
      assert.equal(name, belt);
      const { held, keep, confirm } = attempts.shift();
      return loadBelt(entries, {
        async prepare(item) {
          if (item.kind === "skill") {
            return {
              ready: [{ ...skill }],
              failed: [],
              async release() {
                events.push(["release", item.name]);
              },
            };
          }
          return prepareTools(item, {
            async load(server, tools) {
              const items = tools
                .filter((tool) => !held || tool.name !== "publish")
                .map(({ name }) => ({
                  kind: "tool",
                  name: `${server}/${name}`,
                  shown: name === "list" ? list.shown : publish.shown,
                }));
              for (const tool of items) activeTools.add(tool.name);
              return { items, missing: [], held: held ? ["publish"] : [] };
            },
            listLoaded: () => [...activeTools],
            isLoaded: (key) => activeTools.has(key),
            unload(key) {
              events.push(["unload", key]);
              activeTools.delete(key);
            },
          });
        },
        async keepRest(failed, ready) {
          events.push(structuredClone(["keepRest", failed, ready]));
          return keep;
        },
        async score(ready) {
          events.push(["score", structuredClone(ready)]);
          // Only the full set crosses the confirmation threshold in this window.
          const score = calculateLoadScore({
            items: ready.map(({ kind, shown }) => ({
              kind,
              tokens: estimateItemSize(shown),
              loaded: true,
            })),
            totalContext: 50,
          });
          return describeScore(score, { estimate: false, personPresent: true });
        },
        async confirmScore(warning, ready) {
          events.push(["confirm", warning.score, structuredClone(ready)]);
          return confirm;
        },
      });
    },
    async status(state) {
      return JSON.stringify(state);
    },
  };
  const server = await createServer({
    root,
    sessionId: "review-session",
    backend,
  });
  let id = 0;
  async function call(name, args) {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(response.error, undefined);
    const text = response.result.content[0].text;
    assert.ok(!response.result.isError, text);
    // The fixed server appends its own tool cost to status on a separate line.
    return JSON.parse(text.split(/\r?\n/)[0]);
  }
  return {
    events,
    load: () => call("load", { name: belt }),
    status: () => call("status", {}),
  };
}

const keepPartial = { held: true, keep: true };
const acceptFull = { confirm: true };

async function loadPartial(client) {
  const result = await client.load();
  assert.deepEqual(client.events.splice(0), [
    ["keepRest", failures, partial],
    ["score", partial],
  ]);
  assert.equal(result.status, "loaded");
  assert.deepEqual(result.failures, failures);
  assert.deepEqual(
    result.items.map((item) => item.name),
    ["review", "notes/list"],
  );
  assert.equal(result.warning.score, "31");
  const state = await client.status();
  assert.deepEqual(state.loads, { [belt]: partial });
  assert.deepEqual(state.inContext, {
    "skill:review": { kind: "skill", name: "review", tokens: 3 },
    "tool:notes/list": { kind: "tool", name: "notes/list", tokens: 3 },
  });
  return state;
}

const fullReview = [
  ["score", full],
  ["confirm", "91.5", full],
];

test("a complete retry replaces the partial belt and matches a clean load", async (t) => {
  const retry = await session(t, keepPartial, acceptFull);
  const before = await loadPartial(retry);
  const result = await retry.load();
  assert.deepEqual(retry.events, fullReview);
  assert.equal(result.status, "loaded");
  assert.deepEqual(result.failures, []);
  assert.deepEqual(
    result.items.map((item) => item.name),
    ["review", "notes/list", "notes/publish"],
  );
  const after = await retry.status();
  assert.deepEqual(after.loads, { [belt]: full });
  assert.deepEqual(after.inContext, {
    ...before.inContext,
    "tool:notes/publish": { kind: "tool", name: "notes/publish", tokens: 12 },
  });

  const clean = await session(t, acceptFull);
  assert.deepEqual(await clean.load(), result);
  assert.deepEqual(clean.events, fullReview);
  assert.deepEqual(await clean.status(), after);
});

for (const [answer, status] of [
  [false, "refused"],
  [null, "waiting"],
]) {
  test(`a ${status} full retry preserves the partial session`, async (t) => {
    const client = await session(t, keepPartial, { confirm: answer });
    const before = await loadPartial(client);
    const result = await client.load();
    assert.equal(result.status, status);
    assert.deepEqual(result.failures, []);
    assert.ok(!Object.hasOwn(result, "items"));
    assert.deepEqual(client.events, [
      ...fullReview,
      ["unload", "notes/publish"],
      ["release", "review"],
    ]);
    assert.deepEqual(await client.status(), before);
  });

  test(`a ${status} keep-rest choice stops before scoring or saving`, async (t) => {
    const client = await session(t, { held: true, keep: answer });
    const result = await client.load();
    assert.equal(result.status, status);
    assert.deepEqual(result.failures, failures);
    assert.deepEqual(client.events, [
      ["keepRest", failures, partial],
      ["unload", "notes/list"],
      ["release", "review"],
    ]);
    assert.deepEqual(await client.status(), { loads: {}, inContext: {} });
  });
}
