import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "../packages/server/src/mcp-server.ts";
import { loadPinnedBelts } from "../packages/server/src/pinned-load.ts";
import { openSession } from "../packages/server/src/session-state.ts";

const INSTRUCTION_BUDGET = 250;

const skill = (name, shown) => ({ kind: "skill", name, shown });
const tool = (server, name, shown) => ({ kind: "tool", server, name, shown });

const slowItems = [
  skill("shared", "Late slow-pin shared skill."),
  skill("slow-only", "Late slow-pin unique skill."),
  tool("s1", "check", "Late slow-pin check tool."),
];
const readyItems = [
  skill("shared", "Immediate ready-pin shared skill."),
  skill("ready-only", "Immediate ready-pin unique skill."),
  tool("s2", "check", "Immediate ready-pin check tool."),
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

function flushTurn() {
  return new Promise((resolve) => setImmediate(resolve));
}

function createSyntheticBackend({
  itemsByBelt,
  heldBelts = new Map(),
  skillsByName = new Map(),
}) {
  const loadCalls = [];
  const runToolCalls = [];
  const readSkillCalls = [];
  const abortedBelts = [];

  const backend = {
    async search() {
      return "";
    },
    async load(belt, options) {
      const signal = options?.signal;
      loadCalls.push({ belt, cause: options?.cause });
      if (signal) {
        const onAbort = () => abortedBelts.push(belt);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      const held = heldBelts.get(belt);
      if (held) return held.promise;
      const items = itemsByBelt[belt];
      return items
        ? { status: "loaded", items }
        : { status: "refused", message: `Unknown synthetic belt: ${belt}` };
    },
    async runTool(server, name, args) {
      runToolCalls.push({ server, name, args });
      return { content: [{ type: "text", text: `ran ${server}/${name}` }] };
    },
    async readSkill(name, file) {
      readSkillCalls.push({ name, file });
      return skillsByName.get(name) ?? `read ${name}`;
    },
    async status(state) {
      const belts = Object.keys(state.loads).sort();
      const items = [
        ...new Set(
          Object.values(state.loads)
            .flat()
            .map((entry) =>
              entry.kind === "tool"
                ? `${entry.server}/${entry.name}`
                : entry.name,
            ),
        ),
      ].sort();
      return `Belts: ${belts.join(", ") || "none"}; Items: ${items.join(", ") || "none"}`;
    },
    async lookUpTool({ server, name }) {
      return { server, name, schema: {} };
    },
    async runScript() {
      return { ok: true };
    },
  };

  return { backend, loadCalls, runToolCalls, readSkillCalls, abortedBelts };
}

function createClient(server) {
  let id = 0;
  return async (method, params) => {
    const reqId = `late-pin-${++id}`;
    const response = await server.handle({
      jsonrpc: "2.0",
      id: reqId,
      method,
      ...(params === undefined ? {} : { params }),
    });
    assert.ok(response);
    assert.equal(response.id, reqId);
    assert.equal(response.error, undefined);
    return response.result;
  };
}

async function withTempRoot(t, prefix) {
  const root = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("loadPinnedBelts ignores late resolution after a controlled timeout", async () => {
  const late = deferred();
  const timers = [];
  let cancelled = 0;
  const calls = [];
  const signals = new Map();

  const resultPromise = loadPinnedBelts({
    belts: ["slow-pin", "ready-pin"],
    timeoutMs: 17,
    startTimer(cb, ms) {
      assert.equal(ms, 17);
      timers.push(cb);
      return () => {
        cancelled += 1;
      };
    },
    load(belt, options) {
      calls.push({ belt, cause: options.cause });
      signals.set(belt, options.signal);
      if (belt === "slow-pin") return late.promise;
      return Promise.resolve({ status: "loaded", items: readyItems });
    },
  });

  await Promise.resolve();
  assert.equal(timers.length, 1);
  timers[0]();

  const result = await resultPromise;
  const snapshot = structuredClone(result);
  assert.deepEqual(calls, [
    { belt: "slow-pin", cause: "automatic" },
    { belt: "ready-pin", cause: "automatic" },
  ]);
  assert.equal(signals.get("slow-pin").aborted, true);
  assert.equal(signals.get("ready-pin").aborted, false);
  assert.equal(cancelled, 2);
  assert.deepEqual(result.notLoaded, [
    { belt: "slow-pin", status: "timed-out", reason: "Load timed out." },
  ]);
  assert.deepEqual(result.loaded, [{ belt: "ready-pin", items: readyItems }]);

  late.resolve({ status: "loaded", items: slowItems });
  await flushTurn();
  assert.deepEqual(result, snapshot);
});

test("late automatic pin completion leaves server state, next request, and reopened session unchanged", async (t) => {
  const root = await withTempRoot(t, "ct-pin-late-completion-");
  const itemsByBelt = {
    "slow-pin": slowItems,
    "ready-pin": readyItems,
  };
  const skillsByName = new Map([
    ["shared", "Immediate ready-pin shared skill."],
    ["ready-only", "Immediate ready-pin unique skill."],
    ["slow-only", "Late slow-pin unique skill."],
  ]);

  const lateResult = deferred();
  const lateBackend = createSyntheticBackend({
    itemsByBelt,
    heldBelts: new Map([["slow-pin", lateResult]]),
    skillsByName,
  });

  const lateSessionId = "late-completion-session";
  const lateServer = await createServer({
    backend: lateBackend.backend,
    root,
    sessionId: lateSessionId,
    codeMode: true,
    pinned: { belts: ["slow-pin", "ready-pin"], timeoutMs: 25 },
  });
  const lateClient = createClient(lateServer);

  assert.deepEqual(lateBackend.loadCalls, [
    { belt: "slow-pin", cause: "automatic" },
    { belt: "ready-pin", cause: "automatic" },
  ]);
  assert.deepEqual(lateBackend.abortedBelts, ["slow-pin"]);

  const lateInit = await lateClient("initialize", {});
  assert.equal(typeof lateInit.instructions, "string");
  assert.ok(lateInit.instructions.length <= INSTRUCTION_BUDGET);
  assert.match(lateInit.instructions, /Not loaded: slow-pin \(timed-out\)\./);
  assert.match(lateInit.instructions, /Already loaded:/);
  assert.match(lateInit.instructions, /shared/);
  assert.match(lateInit.instructions, /ready-only/);
  assert.match(lateInit.instructions, /s2\/check/);
  assert.doesNotMatch(lateInit.instructions, /slow-only|s1\/check/);

  const statusBefore = await lateClient("tools/call", {
    name: "status",
    arguments: {},
  });
  const statusTextBefore = statusBefore.content[0].text;
  assert.match(
    statusTextBefore,
    /^Belts: ready-pin; Items: ready-only, s2\/check, shared\n/,
  );
  assert.doesNotMatch(statusTextBefore, /slow-pin|slow-only|s1\/check/);

  // Resolve the timed-out pin late with overlapping and unique items.
  lateResult.resolve({ status: "loaded", items: slowItems });
  await flushTurn();

  const statusAfter = await lateClient("tools/call", {
    name: "status",
    arguments: {},
  });
  assert.equal(statusAfter.content[0].text, statusTextBefore);
  assert.equal(lateBackend.loadCalls.length, 2);

  // Next requests still see only ready-pin; slow-pin members remain denied with no side effects.
  const deniedTool = await lateClient("tools/call", {
    name: "run_tool",
    arguments: { name: "s1/check", arguments: { probe: 1 } },
  });
  assert.equal(deniedTool.isError, true);
  assert.match(deniedTool.content[0].text, /s1\/check is not loaded/);

  const deniedSkill = await lateClient("tools/call", {
    name: "read_skill",
    arguments: { name: "slow-only" },
  });
  assert.equal(deniedSkill.isError, true);
  assert.match(deniedSkill.content[0].text, /slow-only is not loaded/);
  assert.equal(lateBackend.runToolCalls.length, 0);
  assert.equal(lateBackend.readSkillCalls.length, 0);

  // Bare overlapping tool name resolves unambiguously to the surviving belt.
  const bareCheck = await lateClient("tools/call", {
    name: "run_tool",
    arguments: { name: "check", arguments: { afterLate: true } },
  });
  assert.equal(bareCheck.isError, undefined);
  assert.equal(bareCheck.content[0].text, "ran s2/check");
  assert.deepEqual(lateBackend.runToolCalls, [
    { server: "s2", name: "check", args: { afterLate: true } },
  ]);

  // Reopen the persisted temporary session and confirm late completion was never saved.
  const reopenedSession = await openSession(root, lateSessionId);
  assert.deepEqual(Object.keys(reopenedSession.state.loads), ["ready-pin"]);
  assert.deepEqual(reopenedSession.state.loads["ready-pin"], readyItems);

  const reopenedBackend = createSyntheticBackend({
    itemsByBelt,
    skillsByName,
  });
  const reopenedServer = await createServer({
    backend: reopenedBackend.backend,
    root,
    sessionId: lateSessionId,
    codeMode: true,
  });
  const reopenedClient = createClient(reopenedServer);
  const reopenedStatus = await reopenedClient("tools/call", {
    name: "status",
    arguments: {},
  });
  assert.equal(reopenedStatus.content[0].text, statusTextBefore);
  assert.equal(reopenedBackend.loadCalls.length, 0);

  const reopenedShared = await reopenedClient("tools/call", {
    name: "read_skill",
    arguments: { name: "shared" },
  });
  assert.equal(reopenedShared.isError, undefined);
  assert.equal(
    reopenedShared.content[0].text,
    "Immediate ready-pin shared skill.",
  );

  const reopenedDenied = await reopenedClient("tools/call", {
    name: "run_tool",
    arguments: { name: "s1/check", arguments: {} },
  });
  assert.equal(reopenedDenied.isError, true);
  assert.match(reopenedDenied.content[0].text, /s1\/check is not loaded/);
  assert.equal(reopenedBackend.runToolCalls.length, 0);

  // Compare with a fresh start where both fixtures answer promptly.
  const promptBackend = createSyntheticBackend({ itemsByBelt, skillsByName });
  const promptSessionId = "prompt-completion-session";
  const promptServer = await createServer({
    backend: promptBackend.backend,
    root,
    sessionId: promptSessionId,
    codeMode: true,
    pinned: { belts: ["slow-pin", "ready-pin"], timeoutMs: 25 },
  });
  const promptClient = createClient(promptServer);

  assert.deepEqual(promptBackend.loadCalls, [
    { belt: "slow-pin", cause: "automatic" },
    { belt: "ready-pin", cause: "automatic" },
  ]);
  assert.deepEqual(promptBackend.abortedBelts, []);

  const promptInit = await promptClient("initialize", {});
  assert.ok(promptInit.instructions.length <= INSTRUCTION_BUDGET);
  assert.doesNotMatch(promptInit.instructions, /Not loaded|timed-out/);
  assert.equal(promptInit.instructions.match(/shared/g)?.length, 1);
  assert.match(promptInit.instructions, /slow-only/);
  assert.match(promptInit.instructions, /s1\/check/);
  assert.match(promptInit.instructions, /ready-only/);
  assert.match(promptInit.instructions, /s2\/check/);

  const promptStatus = await promptClient("tools/call", {
    name: "status",
    arguments: {},
  });
  assert.match(
    promptStatus.content[0].text,
    /^Belts: ready-pin, slow-pin; Items: ready-only, s1\/check, s2\/check, shared, slow-only\n/,
  );

  const promptSession = await openSession(root, promptSessionId);
  assert.deepEqual(Object.keys(promptSession.state.loads).sort(), [
    "ready-pin",
    "slow-pin",
  ]);

  // With both belts loaded, the bare overlapping tool name is ambiguous.
  const ambiguous = await promptClient("tools/call", {
    name: "run_tool",
    arguments: { name: "check", arguments: {} },
  });
  assert.equal(ambiguous.isError, true);
  assert.match(ambiguous.content[0].text, /check is ambiguous/);
  assert.match(ambiguous.content[0].text, /s1\/check/);
  assert.match(ambiguous.content[0].text, /s2\/check/);
  assert.equal(promptBackend.runToolCalls.length, 0);

  const runSlow = await promptClient("tools/call", {
    name: "run_tool",
    arguments: { name: "s1/check", arguments: { prompt: 1 } },
  });
  const runReady = await promptClient("tools/call", {
    name: "run_tool",
    arguments: { name: "s2/check", arguments: { prompt: 2 } },
  });
  assert.equal(runSlow.isError, undefined);
  assert.equal(runReady.isError, undefined);
  assert.equal(runSlow.content[0].text, "ran s1/check");
  assert.equal(runReady.content[0].text, "ran s2/check");
  assert.deepEqual(promptBackend.runToolCalls, [
    { server: "s1", name: "check", args: { prompt: 1 } },
    { server: "s2", name: "check", args: { prompt: 2 } },
  ]);
});
