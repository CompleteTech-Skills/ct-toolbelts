import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixedTools } from "../packages/server/src/mcp-server.ts";

const itemTool = {
  kind: "tool",
  server: "shared",
  name: "format_text",
  shown: "tool format_text(text): Formats text",
};
const itemSkill = {
  kind: "skill",
  name: "shared-guide",
  shown: "skill shared-guide: Shared guide",
};
const expectedNames = [
  "search",
  "load",
  "unload",
  "run_tool",
  "read_skill",
  "status",
];

const worker = String.raw`
import assert from "node:assert/strict";
import { createServer, fixedTools } from ${JSON.stringify(new URL("../packages/server/src/mcp-server.ts", import.meta.url).href)};

const root = process.argv[1];
const phase = process.argv[2];
const itemTool = { kind: "tool", server: "shared", name: "format_text", shown: "tool format_text(text): Formats text" };
const itemSkill = { kind: "skill", name: "shared-guide", shown: "skill shared-guide: Shared guide" };
const calls = [];
const makeBackend = (session) => ({
  async search(args) { calls.push(["search", args]); throw new Error("unexpected search"); },
  async load(name) { calls.push(["load", name]); assert.equal(name, "shared-belt"); return { status: "loaded", items: [itemTool, itemSkill] }; },
  async unload(items) { calls.push(["unload", items]); },
  async runTool(server, name, args) { calls.push(["runTool", server, name, args]); return { content: [{ type: "text", text: session + ":" + server + "/" + name }] }; },
  async readSkill(name, file) { calls.push(["readSkill", name, file]); return session + " instructions for shared guide."; },
  async status(state) {
    calls.push(["status", Object.keys(state.loads).sort(), Object.values(state.inContext).map((entry) => entry.name).sort()]);
    return JSON.stringify({ loads: state.loads, inContext: state.inContext });
  },
});
const send = (server, id, method, params) => server.handle({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
const call = async (server, id, name, args = {}) => (await send(server, id, "tools/call", { name, arguments: args })).result;
const snapshot = async (sessionId) => {
  const server = await createServer({ backend: makeBackend(sessionId), root, sessionId, codeMode: false });
  const listed = (await send(server, sessionId + "-list", "tools/list")).result.tools;
  assert.deepEqual(listed, fixedTools(false));
  return { server, listed };
};

if (phase === "load") {
  const primary = await snapshot("primary");
  const loaded = JSON.parse((await call(primary.server, "primary-load", "load", { name: "shared-belt" })).content[0].text);
  const read = (await call(primary.server, "primary-read", "read_skill", { name: "shared-guide" })).content[0].text;
  const peer = await snapshot("peer");
  const peerLoaded = JSON.parse((await call(peer.server, "peer-load", "load", { name: "shared-belt" })).content[0].text);
  const peerRead = (await call(peer.server, "peer-read", "read_skill", { name: "shared-guide" })).content[0].text;
  process.stdout.write(JSON.stringify({
    descriptors: { primary: primary.listed, peer: peer.listed },
    loaded, read, peerLoaded, peerRead,
    calls,
  }));
} else if (phase === "unload") {
  const primary = await snapshot("primary");
  const status = (await call(primary.server, "primary-status", "status")).content[0].text;
  const unloaded = JSON.parse((await call(primary.server, "primary-unload", "unload", { name: "shared-belt" })).content[0].text);
  const peer = await snapshot("peer");
  const peerStatus = (await call(peer.server, "peer-status", "status")).content[0].text;
  process.stdout.write(JSON.stringify({ descriptors: { primary: primary.listed, peer: peer.listed }, status, unloaded, peerStatus, calls }));
} else if (phase === "verify") {
  const primary = await snapshot("primary");
  const status = (await call(primary.server, "primary-status", "status")).content[0].text;
  const read = await call(primary.server, "primary-read", "read_skill", { name: "shared-guide" });
  const peer = await snapshot("peer");
  const peerStatus = (await call(peer.server, "peer-status", "status")).content[0].text;
  const peerRead = (await call(peer.server, "peer-read", "read_skill", { name: "shared-guide" })).content[0].text;
  process.stdout.write(JSON.stringify({ descriptors: { primary: primary.listed, peer: peer.listed }, status, read, peerStatus, peerRead, calls }));
} else {
  throw new Error("unknown phase " + phase);
}
`;

function runWorker(root, phase) {
  const output = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      worker,
      root,
      phase,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  return JSON.parse(output);
}

test("fixed tools and session state survive three process handoffs", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "fixed-tools-process-handoff-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const expectedDescriptors = fixedTools(false);
  assert.deepEqual(
    expectedDescriptors.map((tool) => tool.name),
    expectedNames,
  );
  const first = runWorker(root, "load");
  assert.deepEqual(first.descriptors, {
    primary: expectedDescriptors,
    peer: expectedDescriptors,
  });
  assert.deepEqual(first.loaded, {
    status: "loaded",
    items: [
      {
        kind: "tool",
        server: "shared",
        name: "shared/format_text",
        shown: itemTool.shown,
      },
      itemSkill,
    ],
  });
  assert.equal(first.read, "primary instructions for shared guide.");
  assert.deepEqual(first.peerLoaded, first.loaded);
  assert.equal(first.peerRead, "peer instructions for shared guide.");
  assert.deepEqual(first.calls, [
    ["load", "shared-belt"],
    ["readSkill", "shared-guide", null],
    ["load", "shared-belt"],
    ["readSkill", "shared-guide", null],
  ]);

  const second = runWorker(root, "unload");
  assert.deepEqual(second.descriptors, {
    primary: expectedDescriptors,
    peer: expectedDescriptors,
  });
  const primaryStatus = JSON.parse(second.status.split("\nOwn tools:")[0]);
  assert.deepEqual(Object.keys(primaryStatus.loads), ["shared-belt"]);
  assert.deepEqual(Object.keys(primaryStatus.inContext).sort(), [
    "skill:shared-guide",
    "tool:shared/format_text",
  ]);
  assert.deepEqual(
    second.unloaded.staysInContext.map((item) => item.name).sort(),
    ["shared-guide", "shared/format_text"],
  );
  const peerStatus = JSON.parse(second.peerStatus.split("\nOwn tools:")[0]);
  assert.deepEqual(Object.keys(peerStatus.loads), ["shared-belt"]);
  assert.deepEqual(Object.keys(peerStatus.inContext).sort(), [
    "skill:shared-guide",
    "tool:shared/format_text",
  ]);
  assert.deepEqual(second.calls, [
    ["status", ["shared-belt"], ["shared-guide", "shared/format_text"]],
    ["unload", [itemTool, itemSkill]],
    ["status", ["shared-belt"], ["shared-guide", "shared/format_text"]],
  ]);

  const third = runWorker(root, "verify");
  assert.deepEqual(third.descriptors, {
    primary: expectedDescriptors,
    peer: expectedDescriptors,
  });
  const removedStatus = JSON.parse(third.status.split("\nOwn tools:")[0]);
  assert.deepEqual(removedStatus.loads, {});
  assert.deepEqual(Object.keys(removedStatus.inContext).sort(), [
    "skill:shared-guide",
    "tool:shared/format_text",
  ]);
  assert.equal(third.read.isError, true);
  assert.match(third.read.content[0].text, /shared-guide is not loaded/);
  const stillLoadedPeer = JSON.parse(third.peerStatus.split("\nOwn tools:")[0]);
  assert.deepEqual(Object.keys(stillLoadedPeer.loads), ["shared-belt"]);
  assert.equal(third.peerRead, "peer instructions for shared guide.");
  assert.deepEqual(third.calls, [
    ["status", [], ["shared-guide", "shared/format_text"]],
    ["status", ["shared-belt"], ["shared-guide", "shared/format_text"]],
    ["readSkill", "shared-guide", null],
  ]);
});
