import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createServer,
  ownToolTokens,
} from "../packages/server/src/mcp-server.ts";
import { serverInstructions } from "../packages/server/src/search-guidance.ts";

const INSTRUCTION_BUDGET = 250;

const toolItem = (server, name) => ({
  kind: "tool",
  server,
  name,
  shown: `Synthetic tool ${server}/${name}`,
});

const qualifiedNames = (state) => {
  const seen = new Set();
  for (const items of Object.values(state.loads)) {
    for (const item of items) {
      if (item.kind === "tool") seen.add(`${item.server}/${item.name}`);
    }
  }
  return [...seen].sort();
};

function createRecordingBackend({ itemsByBelt, timeoutBelts = new Set() }) {
  const loadCalls = [];
  const runToolCalls = [];
  const abortedBelts = [];
  const statusSnapshots = [];

  const backend = {
    async search() {
      return "no results";
    },
    async load(name, options) {
      loadCalls.push({ name, cause: options?.cause });
      if (timeoutBelts.has(name)) {
        return new Promise((_resolve, reject) => {
          const signal = options?.signal;
          const onAbort = () => {
            abortedBelts.push(name);
            reject(new Error("aborted"));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
      const items = itemsByBelt[name];
      return items
        ? { status: "loaded", items }
        : { status: "refused", message: "Unknown synthetic belt" };
    },
    async runTool(server, name, args) {
      runToolCalls.push({ server, name, args });
      return {
        content: [{ type: "text", text: `ran ${server}/${name}` }],
      };
    },
    async readSkill() {
      return "unused";
    },
    async status(state) {
      const belts = Object.keys(state.loads).sort();
      const tools = qualifiedNames(state);
      statusSnapshots.push({ belts, tools });
      return `Belts: ${belts.join(", ") || "none"}; Tools: ${tools.join(", ") || "none"}`;
    },
    async lookUpTool({ server, name }) {
      return { server, name, schema: {} };
    },
    async runScript() {
      return { ok: true };
    },
  };

  return { backend, loadCalls, runToolCalls, abortedBelts, statusSnapshots };
}

let nextId = 0;

async function request(server, method, params) {
  const id = `qualified-${++nextId}`;
  const response = await server.handle({
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  });
  assert.ok(response);
  assert.equal(response.id, id);
  assert.equal(response.error, undefined);
  return response.result;
}

async function initialize(server) {
  const result = await request(server, "initialize", {});
  assert.equal(typeof result.instructions, "string");
  assert.ok(
    result.instructions.length <= INSTRUCTION_BUDGET,
    `Expected instructions <= ${INSTRUCTION_BUDGET} chars, got ${result.instructions.length}: ${result.instructions}`,
  );
  return result.instructions;
}

async function callStatus(server, codeMode) {
  const result = await request(server, "tools/call", {
    name: "status",
    arguments: {},
  });
  assert.equal(result.isError, undefined);
  const text = result.content[0].text;
  assert.ok(text.endsWith(`\nOwn tools: ${ownToolTokens(codeMode)} tokens`));
  return text;
}

async function callRunTool(server, name, args = {}) {
  return request(server, "tools/call", {
    name: "run_tool",
    arguments: { name, arguments: args },
  });
}

function countOccurrences(text, needle) {
  return text.split(needle).length - 1;
}

async function withTempRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("startup instructions qualify colliding tool names and deduplicate shared tools", async (t) => {
  const root = await withTempRoot(t, "ct-pin-qualified-both-");
  const itemsByBelt = {
    "pin-a": [toolItem("s1", "check"), toolItem("sh", "dup")],
    "pin-b": [toolItem("s2", "check"), toolItem("sh", "dup")],
  };

  for (const codeMode of [false, true]) {
    await t.test(`codeMode=${codeMode}`, async () => {
      const recording = createRecordingBackend({ itemsByBelt });
      const server = await createServer({
        backend: recording.backend,
        root,
        sessionId: `both-${codeMode}`,
        codeMode,
        pinned: { belts: ["pin-a", "pin-b"] },
      });

      assert.deepEqual(recording.loadCalls, [
        { name: "pin-a", cause: "automatic" },
        { name: "pin-b", cause: "automatic" },
      ]);

      const instructions = await initialize(server);
      const expectedPrefix = codeMode
        ? `${serverInstructions} Already loaded:`
        : `${serverInstructions} Pinned tools; definitions unavailable in normal mode:`;
      assert.equal(
        instructions,
        `${expectedPrefix} s1/check, sh/dup, s2/check.`,
      );
      assert.equal(countOccurrences(instructions, "sh/dup"), 1);

      const statusText = await callStatus(server, codeMode);
      assert.match(
        statusText,
        /^Belts: pin-a, pin-b; Tools: s1\/check, s2\/check, sh\/dup\n/,
      );

      // Unqualified colliding name must be rejected without calling the backend.
      const ambiguous = await callRunTool(server, "check", { x: 1 });
      assert.equal(ambiguous.isError, true);
      assert.match(ambiguous.content[0].text, /check is ambiguous/);
      assert.match(ambiguous.content[0].text, /s1\/check/);
      assert.match(ambiguous.content[0].text, /s2\/check/);
      assert.equal(recording.runToolCalls.length, 0);

      // Qualified names route to their respective servers.
      const firstRun = await callRunTool(server, "s1/check", { from: "a" });
      assert.equal(firstRun.isError, undefined);
      assert.equal(firstRun.content[0].text, "ran s1/check");

      const secondRun = await callRunTool(server, "s2/check", { from: "b" });
      assert.equal(secondRun.isError, undefined);
      assert.equal(secondRun.content[0].text, "ran s2/check");

      // Repeated tool shared by both successful pins is callable.
      const sharedQualified = await callRunTool(server, "sh/dup", { n: 1 });
      assert.equal(sharedQualified.isError, undefined);
      assert.equal(sharedQualified.content[0].text, "ran sh/dup");

      const sharedBare = await callRunTool(server, "dup", { n: 2 });
      assert.equal(sharedBare.isError, undefined);
      assert.equal(sharedBare.content[0].text, "ran sh/dup");

      assert.deepEqual(recording.runToolCalls, [
        { server: "s1", name: "check", args: { from: "a" } },
        { server: "s2", name: "check", args: { from: "b" } },
        { server: "sh", name: "dup", args: { n: 1 } },
        { server: "sh", name: "dup", args: { n: 2 } },
      ]);
    });
  }
});

test("second startup with a timed-out pin excludes failed members and keeps other belts usable", async (t) => {
  const root = await withTempRoot(t, "ct-pin-qualified-timeout-");
  const itemsByBelt = {
    "pin-a": [toolItem("s1", "check")],
    "pin-b": [toolItem("s2", "check"), toolItem("sh", "dup")],
    "pin-c": [toolItem("s3", "ok"), toolItem("sh", "dup")],
  };

  for (const codeMode of [false, true]) {
    await t.test(`codeMode=${codeMode}`, async () => {
      const recording = createRecordingBackend({
        itemsByBelt,
        timeoutBelts: new Set(["pin-a"]),
      });
      const server = await createServer({
        backend: recording.backend,
        root,
        sessionId: `timeout-${codeMode}`,
        codeMode,
        pinned: { belts: ["pin-a", "pin-b", "pin-c"], timeoutMs: 25 },
      });

      assert.deepEqual(recording.loadCalls, [
        { name: "pin-a", cause: "automatic" },
        { name: "pin-b", cause: "automatic" },
        { name: "pin-c", cause: "automatic" },
      ]);
      assert.deepEqual(recording.abortedBelts, ["pin-a"]);

      const instructions = await initialize(server);
      const expectedNotice = codeMode
        ? " Already loaded: s2/check, sh/dup, s3/ok. Not loaded: pin-a (timed-out)."
        : " Pinned tools; definitions unavailable in normal mode: s2/check. Not loaded: pin-a (timed-out). and 2 more.";
      assert.equal(instructions, `${serverInstructions}${expectedNotice}`);
      assert.doesNotMatch(instructions, /s1\/check/);
      if (codeMode) {
        assert.equal(countOccurrences(instructions, "sh/dup"), 1);
      }

      const statusText = await callStatus(server, codeMode);
      assert.match(
        statusText,
        /^Belts: pin-b, pin-c; Tools: s2\/check, s3\/ok, sh\/dup\n/,
      );
      assert.doesNotMatch(statusText, /pin-a|s1\/check/);

      // Failed member is not usable and causes no backend side effect.
      const failedRun = await callRunTool(server, "s1/check", { nope: true });
      assert.equal(failedRun.isError, true);
      assert.match(failedRun.content[0].text, /s1\/check is not loaded/);
      assert.equal(recording.runToolCalls.length, 0);

      // Surviving belt's qualified and now-unique bare name both work.
      const survivingQualified = await callRunTool(server, "s2/check", {
        ok: 1,
      });
      assert.equal(survivingQualified.isError, undefined);
      assert.equal(survivingQualified.content[0].text, "ran s2/check");

      const survivingBare = await callRunTool(server, "check", { ok: 2 });
      assert.equal(survivingBare.isError, undefined);
      assert.equal(survivingBare.content[0].text, "ran s2/check");

      // Third belt and shared repeated tool both remain accessible.
      const thirdRun = await callRunTool(server, "s3/ok", { ok: 3 });
      assert.equal(thirdRun.isError, undefined);
      assert.equal(thirdRun.content[0].text, "ran s3/ok");

      const sharedRun = await callRunTool(server, "sh/dup", { ok: 4 });
      assert.equal(sharedRun.isError, undefined);
      assert.equal(sharedRun.content[0].text, "ran sh/dup");

      assert.deepEqual(recording.runToolCalls, [
        { server: "s2", name: "check", args: { ok: 1 } },
        { server: "s2", name: "check", args: { ok: 2 } },
        { server: "s3", name: "ok", args: { ok: 3 } },
        { server: "sh", name: "dup", args: { ok: 4 } },
      ]);
    });
  }
});
