import test from "node:test";
import assert from "node:assert/strict";
import { createPassThrough } from "../packages/server/src/pass-through.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFixtures() {
  const alpha = {
    name: "alpha_tool",
    description: "Inspect alpha records",
    inputSchema: {
      type: "object",
      properties: {
        recordId: { type: "string", description: "Record identifier" },
      },
      required: ["recordId"],
    },
  };
  const beta = {
    name: "beta_tool",
    description: "Summarize beta metrics",
    inputSchema: {
      type: "object",
      properties: {
        windowDays: { type: "integer", minimum: 1 },
      },
      required: ["windowDays"],
    },
  };
  const unselected = {
    name: "unselected_tool",
    description: "Should never enter either response",
    inputSchema: {
      type: "object",
      properties: {
        secretScope: { type: "string" },
      },
    },
  };
  return { alpha, beta, unselected, inventory: [alpha, beta, unselected] };
}

function createHarness(listQueue, decide = async () => "load") {
  let connectCalls = 0;
  let listCalls = 0;
  const toolCalls = [];
  const approveCalls = [];
  const reviewed = [];
  const connection = {
    async listTools() {
      const index = listCalls++;
      const next = listQueue[index];
      assert.ok(next, `unexpected listTools call #${index + 1}`);
      return next.promise;
    },
    async callTool(name, args) {
      toolCalls.push({ name, args });
      throw new Error("Real or fake tool execution must not be called");
    },
    onToolsChanged() {},
    async close() {},
  };
  const pass = createPassThrough({
    connect: async (server) => {
      assert.equal(server, "srv");
      connectCalls++;
      return connection;
    },
    review: async (server, tool, expectedFingerprint) => {
      reviewed.push({
        server,
        name: tool.name,
        tool,
        expectedFingerprint,
      });
      return decide(server, tool, expectedFingerprint);
    },
    approve: async (server, tool, args) => {
      approveCalls.push({ server, name: tool.name, args });
      throw new Error("Approval must not be called");
    },
  });
  return {
    pass,
    reviewed,
    toolCalls,
    approveCalls,
    get connectCalls() {
      return connectCalls;
    },
    get listCalls() {
      return listCalls;
    },
  };
}

test("overlapping disjoint subset loads return only their own definitions when the second finishes first", async () => {
  const { alpha, beta, unselected, inventory } = makeFixtures();
  const alphaFp = await toolFingerprint(alpha);
  const betaFp = await toolFingerprint(beta);
  const list1 = deferred();
  const list2 = deferred();
  const harness = createHarness([list1, list2], async (_server, tool) =>
    tool.name === "beta_tool" ? "warn" : "load",
  );

  const firstLoad = harness.pass.load("srv", [
    { name: "alpha_tool", fingerprint: alphaFp },
    { name: "alpha_missing", fingerprint: "sha256:alpha-missing" },
  ]);
  const secondLoad = harness.pass.load("srv", [
    { name: "beta_tool", fingerprint: betaFp },
    { name: "beta_missing", fingerprint: "sha256:beta-missing" },
  ]);

  // Wait until both inventory reads have started before resolving out of order.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.listCalls, 2);

  list2.resolve(inventory);
  const secondResult = await secondLoad;

  assert.deepEqual(secondResult, {
    items: [
      {
        kind: "tool",
        name: "srv/beta_tool",
        shown: `Warning: beta_tool input schema: ${JSON.stringify(beta.inputSchema)}\nDescription: ${beta.description}`,
      },
    ],
    missing: ["beta_missing"],
    held: [],
  });
  assert.equal(JSON.stringify(secondResult).includes("alpha_tool"), false);
  assert.equal(JSON.stringify(secondResult).includes("unselected_tool"), false);
  assert.deepEqual(
    harness.reviewed.map((entry) => entry.name),
    ["beta_tool"],
  );

  list1.resolve(inventory);
  const firstResult = await firstLoad;

  assert.deepEqual(firstResult, {
    items: [
      {
        kind: "tool",
        name: "srv/alpha_tool",
        shown: `alpha_tool input schema: ${JSON.stringify(alpha.inputSchema)}\nDescription: ${alpha.description}`,
      },
    ],
    missing: ["alpha_missing"],
    held: [],
  });
  assert.equal(JSON.stringify(firstResult).includes("beta_tool"), false);
  assert.equal(JSON.stringify(firstResult).includes("unselected_tool"), false);

  assert.deepEqual(
    harness.reviewed.map(({ server, name, expectedFingerprint }) => ({
      server,
      name,
      expectedFingerprint,
    })),
    [
      { server: "srv", name: "beta_tool", expectedFingerprint: betaFp },
      { server: "srv", name: "alpha_tool", expectedFingerprint: alphaFp },
    ],
  );
  assert.equal(
    harness.reviewed.some((entry) => entry.name === unselected.name),
    false,
  );
  assert.equal(harness.connectCalls, 1);
  assert.equal(harness.toolCalls.length, 0);
  assert.equal(harness.approveCalls.length, 0);
});

test("failed inventory read and retry keep the independent subset's review state isolated", async () => {
  const { alpha, beta, unselected, inventory } = makeFixtures();
  const alphaFp = await toolFingerprint(alpha);
  const betaFp = await toolFingerprint(beta);
  const list1 = deferred();
  const list2 = deferred();
  const list3 = deferred();
  const harness = createHarness([list1, list2, list3], async (_server, tool) =>
    tool.name === "beta_tool" ? "hold" : "load",
  );

  const firstLoad = harness.pass.load("srv", [
    { name: "alpha_tool", fingerprint: alphaFp },
    { name: "alpha_missing", fingerprint: "sha256:alpha-missing" },
  ]);
  const secondLoad = harness.pass.load("srv", [
    { name: "beta_tool", fingerprint: betaFp },
    { name: "beta_missing", fingerprint: "sha256:beta-missing" },
  ]);

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.listCalls, 2);

  // Finish the second subset first with a held review decision.
  list2.resolve(inventory);
  const secondResult = await secondLoad;

  assert.deepEqual(secondResult, {
    items: [],
    missing: ["beta_missing"],
    held: ["beta_tool"],
  });
  assert.equal(JSON.stringify(secondResult).includes("alpha_tool"), false);
  assert.equal(JSON.stringify(secondResult).includes("unselected_tool"), false);
  await assert.rejects(harness.pass.run("srv/beta_tool", {}), /Tool is held/);

  // Fail the first subset's inventory read and confirm no state leaks across subsets.
  list1.reject(new Error("inventory read failed"));
  await assert.rejects(firstLoad, /inventory read failed/);
  await assert.rejects(
    harness.pass.run("srv/alpha_tool", {}),
    /Tool is not loaded/,
  );
  await assert.rejects(harness.pass.run("srv/beta_tool", {}), /Tool is held/);

  // Retry the first subset and verify the response and the held subset's state.
  const retryLoad = harness.pass.load("srv", [
    { name: "alpha_tool", fingerprint: alphaFp },
    { name: "alpha_missing", fingerprint: "sha256:alpha-missing" },
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(harness.listCalls, 3);

  list3.resolve(inventory);
  const retryResult = await retryLoad;

  assert.deepEqual(retryResult, {
    items: [
      {
        kind: "tool",
        name: "srv/alpha_tool",
        shown: `alpha_tool input schema: ${JSON.stringify(alpha.inputSchema)}\nDescription: ${alpha.description}`,
      },
    ],
    missing: ["alpha_missing"],
    held: [],
  });
  assert.equal(JSON.stringify(retryResult).includes("beta_tool"), false);
  assert.equal(JSON.stringify(retryResult).includes("unselected_tool"), false);
  await assert.rejects(harness.pass.run("srv/beta_tool", {}), /Tool is held/);

  assert.deepEqual(
    harness.reviewed.map(({ server, name, expectedFingerprint }) => ({
      server,
      name,
      expectedFingerprint,
    })),
    [
      { server: "srv", name: "beta_tool", expectedFingerprint: betaFp },
      { server: "srv", name: "alpha_tool", expectedFingerprint: alphaFp },
    ],
  );
  assert.equal(
    harness.reviewed.some((entry) => entry.name === unselected.name),
    false,
  );
  assert.equal(harness.connectCalls, 1);
  assert.equal(harness.toolCalls.length, 0);
  assert.equal(harness.approveCalls.length, 0);
});
