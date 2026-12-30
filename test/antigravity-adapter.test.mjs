import assert from "node:assert/strict";
import test from "node:test";
import { createAntigravityAdapter } from "../packages/adapters/antigravity/src/adapter.ts";
import {
  pinBelt,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

function makeEnv(overrides = {}) {
  const serverPins = [];
  const writes = [];
  const roundListeners = new Set();
  const openedUrls = [];

  const created = createAntigravityAdapter({
    surface: "terminal",
    conversationId: "conv-main",
    openPage: async (url) => {
      openedUrls.push(url);
      return "opened";
    },
    savePin: async (pin) => {
      serverPins.push({ ...pin });
      writes.push({ by: "server" });
    },
    rounds: (onEnd) => {
      roundListeners.add(onEnd);
      return () => {
        roundListeners.delete(onEnd);
      };
    },
    presence: async () => "present",
    ...overrides,
  });

  return {
    ...created,
    serverPins,
    writes,
    roundListeners,
    openedUrls,
    inspectServerPins: async () => serverPins,
    inspectPinWrites: async () => writes,
    endRound() {
      for (const listener of roundListeners) {
        listener({ sessionId: "conv-main" });
      }
    },
  };
}

test("terminal passes the shared adapter checks", async () => {
  const env = makeEnv({ surface: "terminal" });
  assert.deepEqual(
    await checkAdapter(env.adapter, {
      endRound: env.endRound,
      inspectServerPins: env.inspectServerPins,
      inspectPinWrites: env.inspectPinWrites,
    }),
    [],
  );
  assert.equal(env.adapter.agent, "antigravity");
  assert.equal(env.adapter.contextSize.supported, true);
  assert.equal(env.adapter.reload.supported, false);
  assert.ok(env.adapter.reload.reason.trim().length > 0);
});

test("app passes the shared adapter checks", async () => {
  const env = makeEnv({
    surface: "app",
    rounds: undefined,
    presence: undefined,
  });
  assert.deepEqual(
    await checkAdapter(env.adapter, {
      inspectServerPins: env.inspectServerPins,
      inspectPinWrites: env.inspectPinWrites,
    }),
    [],
  );
  assert.equal(env.adapter.contextSize.supported, false);
  assert.match(env.adapter.contextSize.reason, /enter.*size/i);
  assert.equal(env.adapter.rounds.supported, false);
  assert.ok(env.adapter.rounds.reason.trim().length > 0);
  assert.equal(env.adapter.presence.supported, false);
  assert.ok(env.adapter.presence.reason.trim().length > 0);
  assert.equal(env.adapter.reload.supported, false);
  assert.deepEqual(await readContext(env.adapter), {
    totalWindow: null,
    freeSpace: null,
  });
});

test("size zero means unknown", async () => {
  const { adapter, receiveStatusLine } = makeEnv({ surface: "terminal" });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });

  receiveStatusLine(
    { context_window: { context_window_size: 200_000 } },
    "conv-main",
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200_000,
    freeSpace: null,
  });

  for (const bad of [
    null,
    undefined,
    "not-an-object",
    42,
    [],
    {},
    { context_window: null },
    { context_window: [] },
    { context_window: { context_window_size: -1 } },
    { context_window: { context_window_size: Number.NaN } },
    { context_window: { context_window_size: Number.POSITIVE_INFINITY } },
    { context_window: { context_window_size: "200000" } },
  ]) {
    receiveStatusLine(
      { context_window: { context_window_size: 200_000 } },
      "conv-main",
    );
    assert.deepEqual(await readContext(adapter), {
      totalWindow: 200_000,
      freeSpace: null,
    });
    assert.doesNotThrow(() => receiveStatusLine(bad, "conv-main"));
    assert.deepEqual(await readContext(adapter), {
      totalWindow: null,
      freeSpace: null,
    });
  }
});

test("free space is not guessed", async () => {
  const { adapter, receiveStatusLine } = makeEnv({ surface: "terminal" });
  receiveStatusLine(
    {
      context_window: {
        context_window_size: 200_000,
        current_usage: { input_tokens: 10_000, output_tokens: 2_000 },
        total_input_tokens: 30_000,
        total_output_tokens: 5_000,
        used_percentage: 25,
        remaining_percentage: 75,
      },
    },
    "conv-main",
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200_000,
    freeSpace: null,
  });
});

test("another conversation is ignored", async () => {
  const { adapter, receiveStatusLine } = makeEnv({ surface: "terminal" });
  receiveStatusLine(
    { context_window: { context_window_size: 200_000 } },
    "conv-main",
  );
  receiveStatusLine(
    { context_window: { context_window_size: 999_999 } },
    "conv-other",
  );
  receiveStatusLine(
    { context_window: { context_window_size: 0 } },
    "conv-other",
  );
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 200_000,
    freeSpace: null,
  });
});

test("account data is never kept or shown", async () => {
  const email = "person@example.invalid";
  const logs = [];
  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...args) => logs.push(args);
  console.warn = (...args) => logs.push(args);
  console.error = (...args) => logs.push(args);

  try {
    const { adapter, receiveStatusLine } = makeEnv({ surface: "terminal" });
    const payload = {
      account: { email },
      email,
      context_window: {
        context_window_size: 128_000,
      },
    };
    receiveStatusLine(payload, "conv-main");
    // Mutating the original payload does not affect the copied number.
    payload.context_window.context_window_size = 1;
    payload.account.email = "changed@example.invalid";

    const report = await readContext(adapter);
    assert.deepEqual(report, { totalWindow: 128_000, freeSpace: null });
    assert.equal(JSON.stringify(report).includes(email), false);
    assert.equal(logs.length, 0);

    // Throwing getter mentioning the email must not throw or leak.
    const throwingPayload = {};
    Object.defineProperty(throwingPayload, "context_window", {
      get() {
        throw new Error(`failed for ${email}`);
      },
    });
    assert.doesNotThrow(() => receiveStatusLine(throwingPayload, "conv-main"));
    assert.deepEqual(await readContext(adapter), {
      totalWindow: null,
      freeSpace: null,
    });
    assert.equal(logs.length, 0);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }
});

test("pins go only to the server", async () => {
  const env = makeEnv({ surface: "terminal" });
  const pin = {
    belt: "belt-one",
    agent: "antigravity",
    project: "/work/project",
  };

  assert.deepEqual(await env.adapter.pinning.use.select(pin), { by: "server" });
  assert.equal(env.writes.length, 0);
  assert.equal(env.serverPins.length, 0);

  assert.deepEqual(await pinBelt(env.adapter, pin), { by: "server" });
  assert.equal(env.serverPins.length, 1);
  assert.deepEqual(env.serverPins[0], pin);
  assert.deepEqual(env.writes, [{ by: "server" }]);

  await assert.rejects(
    env.adapter.pinning.use.deliver(pin, {
      by: "agent-folder",
      folder: "/work/.agents/skills",
    }),
  );
  assert.equal(env.serverPins.length, 1);
  assert.deepEqual(env.writes, [{ by: "server" }]);
});
