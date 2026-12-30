import assert from "node:assert/strict";
import test from "node:test";
import {
  personIsPresent,
  pinBelt,
  readContext,
} from "../packages/adapters/src/adapter-contract.ts";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function makeAdapter(overrides = {}) {
  const roundListeners = new Set();
  const adapter = {
    agent: "claude-code",
    openPicker: { supported: true, use: async () => "opened" },
    contextSize: {
      supported: true,
      use: async () => ({ totalWindow: 100, freeSpace: 40 }),
    },
    rounds: {
      supported: true,
      use: (onEnd) => {
        roundListeners.add(onEnd);
        return () => roundListeners.delete(onEnd);
      },
    },
    pinning: { supported: true, use: async () => ({ by: "server" }) },
    reload: { supported: true, use: async () => "reloaded" },
    presence: { supported: true, use: async () => "present" },
    ...overrides,
  };
  return { adapter, roundListeners };
}

test("full adapter passes the shared contract checks", async () => {
  const { adapter, roundListeners } = makeAdapter();
  assert.deepEqual(
    await checkAdapter(adapter, {
      endRound() {
        for (const listener of roundListeners) {
          listener({ sessionId: "fake-session" });
        }
      },
    }),
    [],
  );
});

test("fully unsupported adapter passes the shared contract checks", async () => {
  const adapter = {
    agent: "pi",
    openPicker: unsupported,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
  assert.deepEqual(await checkAdapter(adapter), []);
});

test("missing parts, empty reasons and leaking listeners are reported", async () => {
  const { adapter } = makeAdapter({
    reload: undefined,
    presence: { supported: false, reason: "" },
    rounds: {
      supported: true,
      use: (onEnd) => {
        void onEnd;
        return () => {};
      },
    },
  });
  const problems = await checkAdapter(adapter, {
    endRound() {},
  });
  assert.ok(problems.some((problem) => problem.includes("reload")));
  assert.ok(problems.some((problem) => problem.includes("presence")));
  assert.ok(problems.some((problem) => problem.includes("round")));
});

test("unknown presence is not a person", async () => {
  const { adapter } = makeAdapter({
    presence: { supported: true, use: async () => "unknown" },
  });
  assert.equal(await personIsPresent(adapter), false);
});

test("zero context differs from unsupported context", async () => {
  const { adapter } = makeAdapter({
    contextSize: {
      supported: true,
      use: async () => ({ totalWindow: 0, freeSpace: 0 }),
    },
  });
  assert.deepEqual(await readContext(adapter), {
    totalWindow: 0,
    freeSpace: 0,
  });
  adapter.contextSize = unsupported;
  assert.deepEqual(await readContext(adapter), {
    totalWindow: null,
    freeSpace: null,
  });
});

test("pinning refuses the shared Codex and Antigravity folder", async () => {
  const { adapter } = makeAdapter({
    pinning: {
      supported: true,
      use: async () => ({
        by: "agent-folder",
        folder: "C:\\work\\.agents\\skills",
      }),
    },
  });
  const result = await pinBelt(adapter, {
    belt: "made-up-belt",
    agent: "claude-code",
    project: null,
  });
  assert.deepEqual(result, {
    by: "unavailable",
    reason: "shared-agent-folder",
  });
});

test("pinning refuses another agent's pin", async () => {
  const { adapter } = makeAdapter();
  assert.deepEqual(
    await pinBelt(adapter, {
      belt: "made-up-belt",
      agent: "pi",
      project: "/made-up/project",
    }),
    { by: "unavailable", reason: "agent-mismatch" },
  );
});

test("pinning forwards the selected agent and project", async () => {
  let received;
  const { adapter } = makeAdapter({
    pinning: {
      supported: true,
      use: async (pin) => {
        received = pin;
        return { by: "server" };
      },
    },
  });
  const pin = {
    belt: "made-up-belt",
    agent: "claude-code",
    project: "/made-up/project",
  };
  assert.deepEqual(await pinBelt(adapter, pin), { by: "server" });
  assert.deepEqual(received, pin);
});

test("context rejects negative and non-finite values", async () => {
  for (const value of [-1, Number.POSITIVE_INFINITY, Number.NaN]) {
    const { adapter } = makeAdapter({
      contextSize: {
        supported: true,
        use: async () => ({ totalWindow: value, freeSpace: 0 }),
      },
    });
    await assert.rejects(readContext(adapter));
  }
});
