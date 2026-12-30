import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer, fixedTools } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function tool(name) {
  return {
    kind: "tool",
    server: "synthetic",
    name,
    shown: `tool ${name}(): Synthetic test tool`,
  };
}

function makeBackend({ gates = {}, refused = new Set() } = {}) {
  const entered = new Map();
  return {
    entered,
    value: {
      async search() {
        return "synthetic results";
      },
      async load(name) {
        if (gates[name]) {
          entered.set(name, true);
          gates[name].resolve();
          await gates[name].promise;
        }
        if (refused.has(name))
          return { status: "waiting", message: "Synthetic approval pending." };
        return {
          status: "loaded",
          items: [tool(name === "alpha-belt" ? "alpha_tool" : "beta_tool")],
        };
      },
      async unload() {},
      async runTool() {
        return { content: [{ type: "text", text: "synthetic result" }] };
      },
      async readSkill() {
        return "Synthetic skill text.";
      },
      async status(state) {
        return `Loaded: ${Object.keys(state.loads).join(", ") || "nothing"}`;
      },
    },
  };
}

function call(server, name, args = {}) {
  return server.handle({
    jsonrpc: "2.0",
    id: `${name}-${Math.random()}`,
    method: "tools/call",
    params: { name, arguments: args },
  });
}

async function callText(server, name, args = {}) {
  const result = (await call(server, name, args)).result;
  return result.content[0].text;
}

test("independent handles share live state while sessions stay isolated", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mcp-handles-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const alphaGate = deferred();
  const betaGate = deferred();
  const alphaEntered = deferred();
  const betaEntered = deferred();
  const backend = makeBackend({
    gates: {
      "alpha-belt": {
        promise: alphaGate.promise,
        resolve() {
          alphaEntered.resolve();
        },
      },
      "beta-belt": {
        promise: betaGate.promise,
        resolve() {
          betaEntered.resolve();
        },
      },
    },
    refused: new Set(["refused-belt"]),
  });
  const first = await createServer({
    backend: backend.value,
    root,
    sessionId: "shared-session",
  });
  const second = await createServer({
    backend: backend.value,
    root,
    sessionId: "shared-session",
  });
  const control = await createServer({
    backend: backend.value,
    root,
    sessionId: "control-session",
  });

  const originalTools = (
    await first.handle({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
    })
  ).result.tools;
  assert.deepEqual(originalTools, fixedTools(false));

  const alphaLoad = call(first, "load", { name: "alpha-belt" });
  await alphaEntered.promise;
  const betaLoad = call(second, "load", { name: "beta-belt" });

  // The second session can complete while the shared session's first backend
  // load is paused, proving the lock is scoped to the session ID.
  assert.match(
    await callText(control, "load", { name: "control-belt" }),
    /loaded/,
  );
  assert.match(await callText(control, "status"), /control-belt/);

  alphaGate.resolve();
  await betaEntered.promise;
  betaGate.resolve();
  assert.match((await alphaLoad).result.content[0].text, /alpha_tool/);
  assert.match((await betaLoad).result.content[0].text, /beta_tool/);

  assert.match(await callText(first, "status"), /alpha-belt/);
  assert.match(await callText(first, "status"), /beta-belt/);
  const unlisted = await second.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
  });
  assert.deepEqual(unlisted.result.tools, originalTools);

  const refused = await call(second, "load", { name: "refused-belt" });
  assert.match(refused.result.content[0].text, /waiting/);
  const third = await createServer({
    backend: backend.value,
    root,
    sessionId: "shared-session",
  });
  const thirdStatus = await callText(third, "status");
  assert.match(thirdStatus, /alpha-belt/);
  assert.match(thirdStatus, /beta-belt/);
  assert.doesNotMatch(thirdStatus, /refused-belt/);
  const persisted = (await openSession(root, "shared-session")).state;
  assert.deepEqual(Object.keys(persisted.loads).sort(), [
    "alpha-belt",
    "beta-belt",
  ]);

  assert.match(
    await callText(second, "unload", { name: "alpha-belt" }),
    /alpha-belt/,
  );
  const afterUnload = await callText(first, "status");
  assert.doesNotMatch(afterUnload, /alpha-belt/);
  assert.match(afterUnload, /beta-belt/);
  const finalState = (await openSession(root, "shared-session")).state;
  assert.deepEqual(Object.keys(finalState.loads), ["beta-belt"]);
  assert.match(await callText(control, "status"), /control-belt/);
  assert.deepEqual(
    (await second.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" }))
      .result.tools,
    originalTools,
  );
});
