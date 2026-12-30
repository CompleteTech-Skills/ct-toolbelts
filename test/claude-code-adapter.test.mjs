import assert from "node:assert/strict";
import test from "node:test";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";
import {
  personIsPresent,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

function setup(overrides = {}) {
  const serverPins = [];
  const writes = [];
  const openedUrls = [];
  const sessionId = overrides.sessionId ?? "session-1";
  const created = createClaudeCodeAdapter({
    sessionId,
    openPage: async (url) => {
      openedUrls.push(url);
      return "opened";
    },
    savePin: async (pin) => {
      serverPins.push({ ...pin });
      writes.push({ by: "server" });
    },
    ...overrides,
  });
  return {
    ...created,
    sessionId,
    openedUrls,
    inspectServerPins: async () => serverPins,
    inspectPinWrites: async () => writes,
  };
}

test("passes the shared adapter checks", async () => {
  const {
    adapter,
    receiveHook,
    sessionId,
    inspectServerPins,
    inspectPinWrites,
  } = setup();
  const problems = await checkAdapter(adapter, {
    inspectServerPins,
    inspectPinWrites,
    endRound() {
      receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
    },
  });
  assert.deepEqual(problems, []);
  assert.equal(adapter.reload.supported, false);
  assert.ok(adapter.reload.reason.trim().length > 0);
  assert.equal(adapter.presence.supported, false);
  assert.ok(adapter.presence.reason.trim().length > 0);
  assert.equal(await personIsPresent(adapter), false);
});

test("context comes from raw counts", async () => {
  const { adapter, receiveStatus, sessionId } = setup();
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 200000,
      total_input_tokens: 50000,
      // Auto-compact percentages must be ignored.
      used_percentage: 99,
      remaining_percentage: 1,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200000,
    freeSpace: 150000,
  });

  // Tokens exceeding the window clamp freeSpace to 0.
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 1000,
      total_input_tokens: 1500,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 1000,
    freeSpace: 0,
  });
});

test("unknown stays null, not zero", async () => {
  const { adapter, receiveStatus, sessionId } = setup();
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Populate valid counts first.
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 100000,
      total_input_tokens: 20000,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 80000,
  });

  // Newer valid status without tokens resets freeSpace to null.
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 100000,
      used_percentage: 0,
      remaining_percentage: 100,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: null,
  });

  // Zero or missing window size becomes null, not zero.
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 0,
      total_input_tokens: 10,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  // Zero tokens with a positive window size is known.
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 50000,
      total_input_tokens: 0,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 50000,
    freeSpace: 50000,
  });
});

test("another session is ignored", async () => {
  const { adapter, receiveStatus, receiveHook, sessionId } = setup();
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 100000,
      total_input_tokens: 25000,
    },
  });
  receiveStatus({
    session_id: "other-session",
    context_window: {
      context_window_size: 5000,
      total_input_tokens: 4999,
    },
  });
  receiveStatus({
    context_window: {
      context_window_size: 5000,
      total_input_tokens: 4999,
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 100000,
    freeSpace: 75000,
  });

  let ends = 0;
  const unsub = adapter.rounds.use(() => {
    ends++;
  });
  receiveHook({ session_id: "other-session", hook_event_name: "Stop" });
  receiveHook({ hook_event_name: "Stop" });
  unsub();
  assert.equal(ends, 0);
});

test("a subagent does not end a round", async () => {
  const { adapter, receiveHook, sessionId } = setup();
  const events = [];
  const unsub = adapter.rounds.use((event) => {
    events.push(event);
  });
  receiveHook({ session_id: sessionId, hook_event_name: "SubagentStop" });
  assert.deepEqual(events, []);

  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(events, [{ sessionId }]);
  unsub();
});

test("malformed input is harmless", async () => {
  const { adapter, receiveStatus, receiveHook, sessionId } = setup();
  receiveStatus({
    session_id: sessionId,
    context_window: {
      context_window_size: 120000,
      total_input_tokens: 30000,
    },
  });

  let ends = 0;
  const unsub = adapter.rounds.use(() => {
    ends++;
  });

  const malformed = [
    undefined,
    null,
    "not an object",
    42,
    [],
    {},
    {
      session_id: sessionId,
      hook_event_name: 123,
      context_window: {
        context_window_size: 120000,
        total_input_tokens: 30000,
      },
    },
    {
      get session_id() {
        throw new Error("boom");
      },
    },
  ];
  for (const input of malformed) {
    assert.doesNotThrow(() => receiveStatus(input));
    assert.doesNotThrow(() => receiveHook(input));
  }

  assert.deepEqual(await readContext(adapter), {
    totalWindow: 120000,
    freeSpace: 90000,
  });

  for (const context_window of [undefined, null, "bad"]) {
    receiveStatus({ session_id: sessionId, context_window });
    assert.deepEqual(await readContext(adapter), {
      totalWindow: null,
      freeSpace: null,
    });
    receiveStatus({
      session_id: sessionId,
      context_window: {
        context_window_size: 120000,
        total_input_tokens: 30000,
      },
    });
  }

  unsub();
  assert.equal(ends, 0);
});

test("pinning refuses non-server destinations and another agent", async () => {
  const { adapter, inspectServerPins } = setup();
  const pin = {
    belt: "test-belt",
    agent: "claude-code",
    project: "/project",
  };

  assert.deepEqual(await adapter.pinning.use.select(pin), { by: "server" });
  assert.deepEqual(await inspectServerPins(), []);

  await assert.rejects(
    adapter.pinning.use.deliver(pin, {
      by: "agent-folder",
      folder: "/work/.agents/skills",
    }),
  );
  await assert.rejects(
    adapter.pinning.use.deliver({ ...pin, agent: "codex" }, { by: "server" }),
  );
  assert.deepEqual(await inspectServerPins(), []);

  await adapter.pinning.use.deliver(pin, { by: "server" });
  assert.deepEqual(await inspectServerPins(), [pin]);
});

test("round listener errors do not block other listeners", async () => {
  const { adapter, receiveHook, sessionId } = setup();
  const seen = [];
  const unsub1 = adapter.rounds.use(() => {
    seen.push("first");
    throw new Error("listener failed");
  });
  const unsub2 = adapter.rounds.use(() => {
    seen.push("second");
  });

  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(seen, ["first", "second"]);

  unsub1();
  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(seen, ["first", "second", "second"]);
  unsub2();
});

test("rejected async round listeners do not block other listeners", async () => {
  const { adapter, receiveHook, sessionId } = setup();
  const seen = [];
  const unsub1 = adapter.rounds.use(async () => {
    seen.push("first");
    await Promise.resolve();
    throw new Error("async listener failed");
  });
  const unsub2 = adapter.rounds.use(() => {
    seen.push("second");
  });

  receiveHook({ session_id: sessionId, hook_event_name: "Stop" });
  assert.deepEqual(seen, ["first", "second"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(seen, ["first", "second"]);

  unsub1();
  unsub2();
});

test("presence uses provided function and never guesses", async () => {
  const { adapter } = setup({
    presence: async () => "present",
  });
  assert.equal(adapter.presence.supported, true);
  assert.equal(await personIsPresent(adapter), true);

  const absent = setup({
    presence: async () => "absent",
  });
  assert.equal(await personIsPresent(absent.adapter), false);

  const unknown = setup({
    presence: async () => "unknown",
  });
  assert.equal(await personIsPresent(unknown.adapter), false);
});
