import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  codexThread,
  createSessionRouter,
} from "../packages/adapters/src/session-router.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const beltName = "shared-synthetic-belt";
const inventories = {
  "thread-alpha": [
    {
      kind: "skill",
      name: "alpha-skill",
      shown: "skill alpha-skill: Synthetic alpha instructions",
    },
    {
      kind: "skill",
      name: "alpha-companion",
      shown: "skill alpha-companion: Synthetic alpha companion",
    },
  ],
  "thread-beta": [
    {
      kind: "skill",
      name: "beta-skill",
      shown: "skill beta-skill: Synthetic beta instructions",
    },
    {
      kind: "skill",
      name: "beta-companion",
      shown: "skill beta-companion: Synthetic beta companion",
    },
  ],
};

function makeBackend(items) {
  return {
    async search() {
      return "Synthetic catalog results";
    },
    async load(name) {
      assert.equal(name, beltName);
      return { status: "loaded", items };
    },
    async unload() {},
    async runTool() {
      return { content: [{ type: "text", text: "Synthetic tool result" }] };
    },
    async readSkill(name) {
      return `Synthetic instructions for ${name}`;
    },
    async status(state) {
      const skills = Object.values(state.loads)
        .flat()
        .map((item) => item.name);
      return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}\nSkills: ${skills.join(", ") || "nothing"}`;
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "codex-reopen-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function call(id, name, args = {}, threadId) {
  const params = { name, arguments: args };
  if (threadId !== undefined) params._meta = { threadId };
  return { jsonrpc: "2.0", id, method: "tools/call", params };
}

async function result(handler, message) {
  const response = await handler.handle(message);
  assert.equal(
    response.result.isError,
    undefined,
    response.result.content?.[0]?.text,
  );
  return response.result.content[0].text;
}

async function makeRouter(root, { failThread, failures } = {}) {
  const backends = new Map(
    Object.entries(inventories).map(([thread, items]) => [
      JSON.stringify(["codex", thread]),
      makeBackend(items),
    ]),
  );
  const base = await createServer({
    backend: makeBackend([]),
    root,
    sessionId: "catalog-base",
  });
  return createSessionRouter({
    agent: "codex",
    sessionOf: codexThread,
    base,
    async open(sessionKey) {
      const thread = JSON.parse(sessionKey)[1];
      if (thread === failThread && failures.remaining > 0) {
        failures.remaining -= 1;
        throw new Error("synthetic temporary open failure");
      }
      return createServer({
        backend: backends.get(sessionKey),
        root,
        sessionId: sessionKey,
      });
    },
  });
}

test("Codex thread state survives router reopen and reverse discovery order", async (t) => {
  const root = await makeRoot(t);
  const first = await makeRouter(root);

  await result(first, call(1, "load", { name: beltName }, "thread-alpha"));
  await result(first, call(2, "load", { name: beltName }, "thread-beta"));
  const initialAlphaStatus = await result(
    first,
    call(3, "status", {}, "thread-alpha"),
  );
  const initialBetaStatus = await result(
    first,
    call(4, "status", {}, "thread-beta"),
  );
  const initialAlphaRead = await result(
    first,
    call(5, "read_skill", { name: "alpha-skill" }, "thread-alpha"),
  );
  const initialBetaRead = await result(
    first,
    call(6, "read_skill", { name: "beta-skill" }, "thread-beta"),
  );

  assert.match(initialAlphaStatus, /shared-synthetic-belt/);
  assert.match(initialBetaStatus, /shared-synthetic-belt/);
  assert.match(initialAlphaRead, /alpha-skill/);
  assert.match(initialBetaRead, /beta-skill/);

  const reopened = await makeRouter(root, {
    failThread: "thread-beta",
    failures: { remaining: 1 },
  });
  const catalog = await reopened.handle({
    jsonrpc: "2.0",
    id: 7,
    method: "tools/list",
  });
  assert.deepEqual(
    catalog.result.tools.map((tool) => tool.name),
    ["search", "load", "unload", "run_tool", "read_skill", "status"],
  );

  const failedBeta = await reopened.handle(
    call(8, "status", {}, "thread-beta"),
  );
  assert.equal(failedBeta.result.isError, true);
  const reopenedAlphaStatus = await result(
    reopened,
    call(9, "status", {}, "thread-alpha"),
  );
  const reopenedAlphaRead = await result(
    reopened,
    call(10, "read_skill", { name: "alpha-skill" }, "thread-alpha"),
  );
  assert.equal(reopenedAlphaStatus, initialAlphaStatus);
  assert.equal(reopenedAlphaRead, initialAlphaRead);

  const alphaUnload = JSON.parse(
    await result(
      reopened,
      call(11, "unload", { name: "skill:alpha-skill" }, "thread-alpha"),
    ),
  );
  assert.deepEqual(alphaUnload.stillLoaded, ["alpha-companion"]);
  assert.deepEqual(alphaUnload.sharedKept, []);

  // The failed thread can retry, and it is discovered after alpha on this router.
  const reopenedBetaStatus = await result(
    reopened,
    call(12, "status", {}, "thread-beta"),
  );
  const reopenedBetaRead = await result(
    reopened,
    call(13, "read_skill", { name: "beta-skill" }, "thread-beta"),
  );
  assert.equal(reopenedBetaStatus, initialBetaStatus);
  assert.equal(reopenedBetaRead, initialBetaRead);
  const betaUnload = JSON.parse(
    await result(
      reopened,
      call(14, "unload", { name: "skill:beta-skill" }, "thread-beta"),
    ),
  );
  assert.deepEqual(betaUnload.stillLoaded, ["beta-companion"]);
  assert.deepEqual(betaUnload.sharedKept, []);

  assert.match(
    await result(reopened, call(15, "status", {}, "thread-alpha")),
    /alpha-companion/,
  );
  assert.doesNotMatch(
    await result(reopened, call(16, "status", {}, "thread-alpha")),
    /beta-companion/,
  );
  assert.match(
    await result(reopened, call(17, "status", {}, "thread-beta")),
    /beta-companion/,
  );
  assert.doesNotMatch(
    await result(reopened, call(18, "status", {}, "thread-beta")),
    /alpha-companion/,
  );
});
