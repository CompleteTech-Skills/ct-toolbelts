import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";

const shared = {
  kind: "skill",
  name: "shared/common",
  shown: "Synthetic shared skill instructions.",
};
const item = (name) => ({
  kind: "skill",
  name,
  shown: `Synthetic skill instructions for ${name}.`,
});

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-startup-retry-session-"));
  const root = await realpath(raw);
  const settings = join(root, "settings");
  const project = join(root, "project");
  await Promise.all([
    mkdir(settings, { recursive: true }),
    mkdir(project, { recursive: true }),
  ]);
  try {
    return await run({ root, settings, project });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function clientFor(server) {
  let id = 0;
  return async (name, args = {}) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++id,
      method: "tools/call",
      params: { name, arguments: args },
    });
    return response.result.content[0].text;
  };
}

function fixtureBackend(outcomes, calls) {
  return {
    async search() {
      return "";
    },
    async load(belt, options) {
      calls.push({ belt, cause: options.cause });
      const outcome = outcomes[belt];
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
    async unload() {},
    async runTool() {
      return { content: [{ type: "text", text: "unused" }] };
    },
    async readSkill() {
      return "unused";
    },
    async status(state) {
      return `Loaded belts: ${Object.keys(state.loads).sort().join(", ") || "none"}`;
    },
  };
}

test("fresh pinned starts retry the same pins and replace prior partial results", async () => {
  await withFixture(async ({ root, settings, project }) => {
    const store = openPinStore(nodePinFile(settings, project));
    for (const belt of ["alpha", "beta", "gamma"]) {
      await store.pin({ belt, project: null, madeIn: "codex" });
    }
    const firstPins = await store.forSession("codex", project);

    const firstCalls = [];
    const firstServer = await createServer({
      backend: fixtureBackend(
        {
          alpha: { status: "loaded", items: [shared, item("alpha/unique")] },
          beta: { status: "waiting", message: "approval pending" },
          gamma: new Error("synthetic backend error"),
        },
        firstCalls,
      ),
      root,
      sessionId: "first-fresh-session",
      pinned: { belts: firstPins },
    });
    const firstInit = await firstServer.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    const firstInstructions = firstInit.result.instructions;
    const firstRequestStatus = await clientFor(firstServer)("status");

    assert.deepEqual(
      firstCalls,
      ["alpha", "beta", "gamma"].map((belt) => ({ belt, cause: "automatic" })),
    );
    assert.match(firstRequestStatus, /Loaded belts: alpha/);
    assert.match(firstInstructions, /alpha\/unique/);
    assert.match(firstInstructions, /beta \(waiting\)/);
    assert.match(firstInstructions, /gamma \(failed\)/);
    assert.ok(firstInstructions.length <= 250);
    assert.doesNotMatch(firstInstructions, /[\r\n]/);

    const secondPins = await store.forSession("codex", project);
    assert.deepEqual(secondPins, firstPins);
    const secondCalls = [];
    const secondServer = await createServer({
      backend: fixtureBackend(
        {
          alpha: { status: "loaded", items: [shared, item("alpha/unique")] },
          beta: { status: "loaded", items: [shared, item("beta/unique")] },
          gamma: { status: "loaded", items: [item("gamma/unique")] },
        },
        secondCalls,
      ),
      root,
      sessionId: "second-fresh-session",
      pinned: { belts: secondPins },
    });
    const secondInit = await secondServer.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {},
    });
    const secondInstructions = secondInit.result.instructions;
    const secondRequestStatus = await clientFor(secondServer)("status");

    assert.deepEqual(
      secondCalls,
      ["alpha", "beta", "gamma"].map((belt) => ({ belt, cause: "automatic" })),
    );
    assert.match(secondRequestStatus, /Loaded belts: alpha, beta, gamma/);
    assert.match(secondInstructions, /alpha\/unique/);
    assert.match(secondInstructions, /beta\/unique/);
    assert.match(secondInstructions, /gamma\/unique/);
    assert.doesNotMatch(secondInstructions, /Not loaded|waiting|failed/);
    assert.equal(secondInstructions.match(/shared\/common/g)?.length, 1);
    assert.ok(secondInstructions.length <= 250);
    assert.doesNotMatch(secondInstructions, /[\r\n]/);
  });
});
