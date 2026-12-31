import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  fixedTools,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";

const sessionA = "search-reentry-a";
const sessionB = "search-reentry-b";
const guardTimeoutMs = 5_000;
const expectedNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function withTimeout(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}`)),
          guardTimeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

let nextId = 0;

async function send(server, method, params) {
  const id = `reentry-${++nextId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.ok(response);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response;
}

async function call(server, name, args = {}) {
  return send(server, "tools/call", { name, arguments: args });
}

function text(response) {
  return response.result.content[0].text;
}

async function assertTools(server) {
  const response = await send(server, "tools/list");
  assert.deepEqual(response.result.tools, fixedTools(false));
  assert.deepEqual(
    response.result.tools.map(({ name }) => name),
    expectedNames,
  );
}

function loadedItems(state) {
  return Object.keys(state.loads).sort();
}

function statusText(loads) {
  return `Loaded: ${loads}\nOwn tools: ${ownToolTokens(false)} tokens`;
}

test("search completion and retry leave reopened session membership isolated", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-session-search-reentry-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const pending = new Map();
  const entered = new Map();
  const backend = {
    async search({ query }) {
      const gate = pending.get(query);
      assert.ok(gate, `unexpected query: ${query}`);
      entered.get(query).resolve();
      return gate.promise;
    },
    async load(name) {
      return {
        status: "loaded",
        items: [
          {
            kind: "skill",
            name: `${name}-guide`,
            shown: `skill ${name}-guide: Synthetic guidance for ${name}`,
          },
        ],
      };
    },
    async unload() {},
    async runTool() {
      return { content: [{ type: "text", text: "synthetic" }] };
    },
    async readSkill(name) {
      return `Synthetic guidance for ${name}`;
    },
    async status(state) {
      return `Loaded: ${loadedItems(state).join(", ") || "nothing"}`;
    },
  };

  let serverA = await createServer({ backend, root, sessionId: sessionA });
  let serverB = await createServer({ backend, root, sessionId: sessionB });
  for (const [server, name] of [
    [serverA, "alpha-belt"],
    [serverB, "beta-belt"],
  ]) {
    const loaded = await call(server, "load", { name });
    assert.equal(JSON.parse(text(loaded)).status, "loaded");
  }

  await assertTools(serverA);
  await assertTools(serverB);
  const firstGate = deferred();
  const firstEntered = deferred();
  pending.set("slow-success", firstGate);
  entered.set("slow-success", firstEntered);
  const firstSearch = call(serverA, "search", { query: "slow-success" });
  await withTimeout(firstEntered.promise, "first search to enter backend");

  const extraLoad = await call(serverB, "load", { name: "gamma-belt" });
  assert.equal(JSON.parse(text(extraLoad)).status, "loaded");
  serverB = await createServer({ backend, root, sessionId: sessionB });
  await assertTools(serverB);
  assert.equal(
    text(await call(serverB, "status")),
    statusText("beta-belt, gamma-belt"),
  );

  firstGate.resolve("synthetic success results");
  const firstResponse = await withTimeout(firstSearch, "first search response");
  assert.equal(firstResponse.result.isError, undefined);
  assert.equal(text(firstResponse), "synthetic success results");
  assert.equal(text(await call(serverA, "status")), statusText("alpha-belt"));

  const failedGate = deferred();
  const failedEntered = deferred();
  pending.set("slow-failure", failedGate);
  entered.set("slow-failure", failedEntered);
  const failedSearch = call(serverA, "search", { query: "slow-failure" });
  await withTimeout(failedEntered.promise, "rejected search to enter backend");

  // Reopen and inspect the other session while the first query is still pending.
  serverB = await createServer({ backend, root, sessionId: sessionB });
  await assertTools(serverB);
  assert.equal(
    text(await call(serverB, "status")),
    statusText("beta-belt, gamma-belt"),
  );
  failedGate.reject(new Error("synthetic search failure"));
  const failedResponse = await withTimeout(
    failedSearch,
    "rejected search response",
  );
  assert.equal(failedResponse.result.isError, true);
  assert.equal(text(failedResponse), "synthetic search failure");
  assert.equal(text(await call(serverA, "status")), statusText("alpha-belt"));

  const retryGate = deferred();
  const retryEntered = deferred();
  pending.set("retry", retryGate);
  entered.set("retry", retryEntered);
  const retrySearch = call(serverA, "search", { query: "retry" });
  await withTimeout(retryEntered.promise, "retry search to enter backend");
  retryGate.resolve("synthetic retry results");
  const retryResponse = await withTimeout(retrySearch, "retry search response");
  assert.equal(retryResponse.result.isError, undefined);
  assert.equal(text(retryResponse), "synthetic retry results");

  serverA = await createServer({ backend, root, sessionId: sessionA });
  serverB = await createServer({ backend, root, sessionId: sessionB });
  await assertTools(serverA);
  await assertTools(serverB);
  assert.equal(text(await call(serverA, "status")), statusText("alpha-belt"));
  assert.equal(
    text(await call(serverB, "status")),
    statusText("beta-belt, gamma-belt"),
  );
});
