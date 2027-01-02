import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const OVERLAPPING_BELT = "shared-belt";
const OVERLAPPING_TOOL = {
  kind: "tool",
  server: "overlap",
  name: "shared_tool",
  shown: "tool shared_tool(text): Overlapping synthetic tool",
};
const OVERLAPPING_SKILL = {
  kind: "skill",
  name: "shared-skill",
  shown: "skill shared-skill: Overlapping synthetic skill",
};
const OVERLAPPING_ITEMS = [OVERLAPPING_TOOL, OVERLAPPING_SKILL];
const EXPECTED_TOOL_NAMES = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];
const BARRIER_TIMEOUT_MS = 5_000;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function withTimeout(promise, label, ms = BARRIER_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms waiting for ${label}`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function createSyntheticBackend({ loadBarriers = {} } = {}) {
  const calls = [];
  return {
    calls,
    backend: {
      async search(args) {
        calls.push(["search", args.query]);
        return `found ${args.query}`;
      },
      async load(name) {
        calls.push(["load", name]);
        const barrier = loadBarriers[name];
        if (barrier) {
          barrier.entered.resolve();
          await barrier.release.promise;
        }
        if (name === OVERLAPPING_BELT) {
          return {
            status: "loaded",
            items: structuredClone(OVERLAPPING_ITEMS),
          };
        }
        return { status: "refused", message: `Unexpected belt: ${name}` };
      },
      async unload(items) {
        calls.push([
          "unload",
          items.map((item) =>
            item.kind === "tool" ? `${item.server}/${item.name}` : item.name,
          ),
        ]);
      },
      async runTool(server, name, args) {
        calls.push(["runTool", server, name, args]);
        return { content: [{ type: "text", text: `${server}/${name}` }] };
      },
      async readSkill(name, file) {
        calls.push(["readSkill", name, file]);
        return "Synthetic overlapping skill instructions.";
      },
      async status(state) {
        const names = Object.keys(state.loads).sort();
        calls.push(["status", names]);
        return `Loaded: ${names.join(", ") || "nothing"}`;
      },
    },
  };
}

function callTool(server, id, name, args = {}) {
  return server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

async function listTools(server, id) {
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method: "tools/list",
  });
  assert.equal(response.error, undefined);
  return response.result.tools;
}

function responseText(response) {
  assert.equal(response.error, undefined);
  assert.equal(response.result?.isError, undefined);
  return response.result.content[0].text;
}

function assertSixTools(tools, expectedTools) {
  assert.equal(tools.length, 6);
  assert.deepEqual(
    tools.map((tool) => tool.name),
    EXPECTED_TOOL_NAMES,
  );
  assert.deepEqual(tools, expectedTools);
}

async function persistedLoadNames(root, sessionId) {
  const session = await openSession(root, sessionId);
  return Object.keys(session.state.loads).sort();
}

test("one busy session does not stall another, orders its own queued call, and preserves parity when roles reverse", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-fanout-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedTools = structuredClone(fixedTools(false));
  const sessionA = "session-alpha";
  const sessionB = "session-beta";

  // Phase 1: session A holds a pending load while session B completes
  // search, load, status, and unload with overlapping item names.
  const barrierA = { entered: deferred(), release: deferred() };
  const backendA = createSyntheticBackend({
    loadBarriers: { [OVERLAPPING_BELT]: barrierA },
  });
  const backendB = createSyntheticBackend();

  const [serverA, serverB] = await Promise.all([
    createServer({ backend: backendA.backend, root, sessionId: sessionA }),
    createServer({ backend: backendB.backend, root, sessionId: sessionB }),
  ]);

  assertSixTools(await listTools(serverA, "a-list-before"), expectedTools);
  assertSixTools(await listTools(serverB, "b-list-before"), expectedTools);

  const pendingA = [];
  let statusASettled = false;
  try {
    const loadAPromise = callTool(serverA, "a-load-1", "load", {
      name: OVERLAPPING_BELT,
    });
    pendingA.push(loadAPromise);

    await withTimeout(barrierA.entered.promise, "session A load barrier entry");

    const statusAPromise = callTool(serverA, "a-status-queued", "status").then(
      (response) => {
        statusASettled = true;
        return response;
      },
    );
    pendingA.push(statusAPromise);

    // Session B must finish all operations while session A is still blocked.
    const bSearch = await withTimeout(
      callTool(serverB, "b-search", "search", { query: OVERLAPPING_BELT }),
      "session B search",
    );
    assert.equal(responseText(bSearch), `found ${OVERLAPPING_BELT}`);

    const bLoad = await withTimeout(
      callTool(serverB, "b-load", "load", { name: OVERLAPPING_BELT }),
      "session B load",
    );
    const bLoadPayload = JSON.parse(responseText(bLoad));
    assert.equal(bLoadPayload.status, "loaded");
    assert.deepEqual(
      bLoadPayload.items.map((item) => [item.kind, item.name]),
      [
        ["tool", "overlap/shared_tool"],
        ["skill", "shared-skill"],
      ],
    );

    const bStatusLoaded = await withTimeout(
      callTool(serverB, "b-status-loaded", "status"),
      "session B status after load",
    );
    assert.match(responseText(bStatusLoaded), /^Loaded: shared-belt\n/);
    assert.deepEqual(await persistedLoadNames(root, sessionB), [
      OVERLAPPING_BELT,
    ]);
    assert.deepEqual(await persistedLoadNames(root, sessionA), []);

    const bUnload = await withTimeout(
      callTool(serverB, "b-unload", "unload", { name: OVERLAPPING_BELT }),
      "session B unload",
    );
    const bUnloadPayload = JSON.parse(responseText(bUnload));
    assert.equal(bUnloadPayload.unloaded, OVERLAPPING_BELT);
    assert.deepEqual(bUnloadPayload.stillLoaded, []);
    assert.deepEqual(bUnloadPayload.loads, {});

    const bStatusUnloaded = await withTimeout(
      callTool(serverB, "b-status-unloaded", "status"),
      "session B status after unload",
    );
    assert.match(responseText(bStatusUnloaded), /^Loaded: nothing\n/);

    // Session A's second request must still be waiting behind its own pending load.
    assert.equal(statusASettled, false);

    barrierA.release.resolve();
    const loadAResponse = await withTimeout(
      loadAPromise,
      "session A load completion",
    );
    const statusAResponse = await withTimeout(
      statusAPromise,
      "session A queued status completion",
    );

    const loadAPayload = JSON.parse(responseText(loadAResponse));
    assert.equal(loadAPayload.status, "loaded");
    assert.deepEqual(
      loadAPayload.items.map((item) => [item.kind, item.name]),
      [
        ["tool", "overlap/shared_tool"],
        ["skill", "shared-skill"],
      ],
    );
    assert.match(responseText(statusAResponse), /^Loaded: shared-belt\n/);
  } finally {
    barrierA.release.resolve();
    await Promise.allSettled(
      pendingA.map((promise) => withTimeout(promise, "phase 1 cleanup")),
    );
  }

  assert.deepEqual(backendA.calls, [
    ["load", OVERLAPPING_BELT],
    ["status", [OVERLAPPING_BELT]],
  ]);
  assert.deepEqual(backendB.calls, [
    ["search", OVERLAPPING_BELT],
    ["load", OVERLAPPING_BELT],
    ["status", [OVERLAPPING_BELT]],
    ["unload", ["overlap/shared_tool", "shared-skill"]],
    ["status", []],
  ]);
  assert.deepEqual(await persistedLoadNames(root, sessionA), [
    OVERLAPPING_BELT,
  ]);
  assert.deepEqual(await persistedLoadNames(root, sessionB), []);
  assertSixTools(await listTools(serverA, "a-list-after"), expectedTools);
  assertSixTools(await listTools(serverB, "b-list-after"), expectedTools);

  // Phase 2: reopen both sessions and reverse roles. Session B holds a pending
  // load while session A completes status, search, unload, load, and status.
  const barrierB = { entered: deferred(), release: deferred() };
  const backendA2 = createSyntheticBackend();
  const backendB2 = createSyntheticBackend({
    loadBarriers: { [OVERLAPPING_BELT]: barrierB },
  });

  const [reopenedA, reopenedB] = await Promise.all([
    createServer({ backend: backendA2.backend, root, sessionId: sessionA }),
    createServer({ backend: backendB2.backend, root, sessionId: sessionB }),
  ]);

  assertSixTools(await listTools(reopenedA, "a2-list-before"), expectedTools);
  assertSixTools(await listTools(reopenedB, "b2-list-before"), expectedTools);

  const pendingB = [];
  let statusBSettled = false;
  try {
    const loadBPromise = callTool(reopenedB, "b2-load-1", "load", {
      name: OVERLAPPING_BELT,
    });
    pendingB.push(loadBPromise);

    await withTimeout(
      barrierB.entered.promise,
      "reopened session B load barrier entry",
    );

    const statusBPromise = callTool(
      reopenedB,
      "b2-status-queued",
      "status",
    ).then((response) => {
      statusBSettled = true;
      return response;
    });
    pendingB.push(statusBPromise);

    const aInitialStatus = await withTimeout(
      callTool(reopenedA, "a2-status-initial", "status"),
      "reopened session A initial status",
    );
    assert.match(responseText(aInitialStatus), /^Loaded: shared-belt\n/);

    const aSearch = await withTimeout(
      callTool(reopenedA, "a2-search", "search", { query: OVERLAPPING_BELT }),
      "reopened session A search",
    );
    assert.equal(responseText(aSearch), `found ${OVERLAPPING_BELT}`);

    const aUnload = await withTimeout(
      callTool(reopenedA, "a2-unload", "unload", { name: OVERLAPPING_BELT }),
      "reopened session A unload",
    );
    assert.equal(JSON.parse(responseText(aUnload)).unloaded, OVERLAPPING_BELT);
    assert.deepEqual(await persistedLoadNames(root, sessionA), []);
    assert.deepEqual(await persistedLoadNames(root, sessionB), []);

    const aReload = await withTimeout(
      callTool(reopenedA, "a2-load", "load", { name: OVERLAPPING_BELT }),
      "reopened session A reload",
    );
    assert.equal(JSON.parse(responseText(aReload)).status, "loaded");

    const aFinalStatus = await withTimeout(
      callTool(reopenedA, "a2-status-final", "status"),
      "reopened session A final status",
    );
    assert.match(responseText(aFinalStatus), /^Loaded: shared-belt\n/);

    // Session B's second request must still be waiting behind its own pending load.
    assert.equal(statusBSettled, false);

    barrierB.release.resolve();
    const loadBResponse = await withTimeout(
      loadBPromise,
      "reopened session B load completion",
    );
    const statusBResponse = await withTimeout(
      statusBPromise,
      "reopened session B queued status completion",
    );

    const loadBPayload = JSON.parse(responseText(loadBResponse));
    assert.equal(loadBPayload.status, "loaded");
    assert.deepEqual(
      loadBPayload.items.map((item) => [item.kind, item.name]),
      [
        ["tool", "overlap/shared_tool"],
        ["skill", "shared-skill"],
      ],
    );
    assert.match(responseText(statusBResponse), /^Loaded: shared-belt\n/);
  } finally {
    barrierB.release.resolve();
    await Promise.allSettled(
      pendingB.map((promise) => withTimeout(promise, "phase 2 cleanup")),
    );
  }

  assert.deepEqual(backendA2.calls, [
    ["status", [OVERLAPPING_BELT]],
    ["search", OVERLAPPING_BELT],
    ["unload", ["overlap/shared_tool", "shared-skill"]],
    ["load", OVERLAPPING_BELT],
    ["status", [OVERLAPPING_BELT]],
  ]);
  assert.deepEqual(backendB2.calls, [
    ["load", OVERLAPPING_BELT],
    ["status", [OVERLAPPING_BELT]],
  ]);
  assert.deepEqual(await persistedLoadNames(root, sessionA), [
    OVERLAPPING_BELT,
  ]);
  assert.deepEqual(await persistedLoadNames(root, sessionB), [
    OVERLAPPING_BELT,
  ]);
  assertSixTools(await listTools(reopenedA, "a2-list-after"), expectedTools);
  assertSixTools(await listTools(reopenedB, "b2-list-after"), expectedTools);
});
