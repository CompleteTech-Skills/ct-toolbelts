import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { openSession } from "../packages/server/src/session-state.ts";

test("loaded tool definitions, saved costs, and estimated usage agree", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "tool-delivery-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const alpha = {
    kind: "tool",
    server: "alpha",
    name: "lookup",
    shown: "🧭abcd",
  };
  const beta = {
    kind: "tool",
    server: "beta",
    name: "lookup",
    shown: "Ωwxyz",
  };
  const belts = {
    both: [alpha, beta],
    betaAgain: [beta],
  };
  const backend = {
    async search() {
      return "";
    },
    async load(name) {
      return { status: "loaded", items: belts[name] };
    },
    async runTool() {
      throw new Error("tool calls are outside this acceptance test");
    },
    async readSkill() {
      throw new Error("skill reads are outside this acceptance test");
    },
    async status() {
      return "";
    },
  };
  const sessionId = "synthetic-tool-delivery-session";
  const server = await createServer({ backend, root, sessionId });
  let requestId = 0;
  const call = async (name, args = {}) => {
    const response = await server.handle({
      jsonrpc: "2.0",
      id: ++requestId,
      method: "tools/call",
      params: { name, arguments: args },
    });
    assert.equal(response.error, undefined);
    return response.result;
  };
  const load = async (name) =>
    JSON.parse((await call("load", { name })).content[0].text);
  const unload = async (name) =>
    JSON.parse((await call("unload", { name })).content[0].text);

  const first = await load("both");
  assert.deepEqual(
    first.items.map(({ kind, name, server, shown }) => ({
      kind,
      name,
      server,
      shown,
    })),
    [
      {
        kind: "tool",
        name: "alpha/lookup",
        server: "alpha",
        shown: alpha.shown,
      },
      { kind: "tool", name: "beta/lookup", server: "beta", shown: beta.shown },
    ],
  );
  const second = await load("betaAgain");
  assert.deepEqual(second.items[0], { ...beta, name: "beta/lookup" });

  const alphaCost = estimateItemSize(alpha.shown);
  const betaCost = estimateItemSize(beta.shown);
  assert.equal(alphaCost + betaCost, 4);
  assert.equal(estimateItemSize(alpha.shown + beta.shown), 3);
  const opened = await openSession(root, sessionId);
  assert.equal(opened.state.inContext["tool:alpha/lookup"].tokens, alphaCost);
  assert.equal(opened.state.inContext["tool:beta/lookup"].tokens, betaCost);
  assert.equal(Object.keys(opened.state.inContext).length, 2);

  const events = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      event: "loaded",
      text: alpha.shown,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      text: beta.shown,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      event: "loaded",
      text: beta.shown,
    },
  ];
  const estimated = contextUsage({ events });
  assert.equal(estimated.basis, "estimated");
  assert.deepEqual(
    estimated.items.map(({ serverId, name, tokens }) => ({
      serverId,
      name,
      tokens,
    })),
    [
      { serverId: "alpha", name: "lookup", tokens: alphaCost },
      { serverId: "beta", name: "lookup", tokens: betaCost },
    ],
  );

  const unloadBoth = await unload("both");
  assert.deepEqual(unloadBoth.sharedKept, ["beta/lookup"]);
  let state = (await openSession(root, sessionId)).state;
  assert.equal(state.inContext["tool:alpha/lookup"].tokens, alphaCost);
  assert.equal(state.inContext["tool:beta/lookup"].tokens, betaCost);
  assert.deepEqual(Object.keys(state.loads), ["betaAgain"]);
  events.push({
    kind: "tool",
    serverId: "alpha",
    name: "lookup",
    event: "unloaded",
  });
  let afterFirstUnload = contextUsage({ events });
  assert.equal(afterFirstUnload.items[0].loaded, false);
  assert.equal(afterFirstUnload.items[1].loaded, true);
  assert.equal(afterFirstUnload.items[0].tokens, alphaCost);

  await unload("betaAgain");
  state = (await openSession(root, sessionId)).state;
  assert.deepEqual(state.loads, {});
  assert.equal(state.inContext["tool:alpha/lookup"].tokens, alphaCost);
  assert.equal(state.inContext["tool:beta/lookup"].tokens, betaCost);
  events.push({
    kind: "tool",
    serverId: "beta",
    name: "lookup",
    event: "unloaded",
  });
  const afterAllUnloaded = contextUsage({ events });
  assert.ok(afterAllUnloaded.items.every((item) => !item.loaded));
  assert.deepEqual(
    afterAllUnloaded.items.map((item) => item.tokens),
    [alphaCost, betaCost],
  );

  const reported = [
    {
      kind: "tool",
      serverId: "alpha",
      name: "lookup",
      tokens: 101,
      loaded: false,
      resident: false,
    },
    {
      kind: "tool",
      serverId: "beta",
      name: "lookup",
      tokens: 202,
      loaded: false,
      resident: false,
    },
  ];
  const reportedUsage = contextUsage({ reported, events });
  assert.equal(reportedUsage.basis, "reported");
  assert.deepEqual(
    reportedUsage.items.map((item) => item.tokens),
    [101, 202],
  );
  assert.notDeepEqual(
    reportedUsage.items.map((item) => item.tokens),
    afterAllUnloaded.items.map((item) => item.tokens),
  );

  const freshId = "fresh-synthetic-session";
  await createServer({ backend, root, sessionId: freshId });
  assert.deepEqual((await openSession(root, freshId)).state, {
    loads: {},
    inContext: {},
  });
  assert.equal(contextUsage({ events: [] }).items.length, 0);
});
