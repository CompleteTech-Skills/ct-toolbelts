import assert from "node:assert/strict";
import test from "node:test";
import { checkAdapterPresenceRoundBoundary } from "../packages/adapters/src/adapter-presence-round-boundary.ts";
import { createClaudeCodeAdapter } from "../packages/adapters/claude-code/src/adapter.ts";

const unsupported = {
  supported: false,
  reason: "not available in this fixture",
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFixture(answer) {
  const listeners = new Set();
  const answerPromise = deferred();
  const adapter = {
    presence: { supported: true, use: () => answerPromise.promise },
    rounds: {
      supported: true,
      use(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
  return {
    adapter,
    deliverRound(event) {
      for (const listener of [...listeners]) listener(event);
    },
    settlePresence() {
      if (answer instanceof Error) answerPromise.reject(answer);
      else answerPromise.resolve(answer);
    },
    listeners,
  };
}

test("pending presence keeps round identities and disposal intact", async () => {
  for (const answer of ["unknown", new Error("presence unavailable")]) {
    const fixture = makeFixture(answer);
    const result = await checkAdapterPresenceRoundBoundary(fixture.adapter, {
      deliverRound: fixture.deliverRound,
      settlePresence: fixture.settlePresence,
      expectedPresence: false,
    });
    assert.deepEqual(result, { problems: [], unsupported: [] });
    assert.equal(fixture.listeners.size, 0);
  }
});

test("session-scoped Claude Code rounds use the configured session identity", async () => {
  const sessionId = "synthetic-session-a";
  const answerPromise = deferred();
  const { adapter, receiveHook } = createClaudeCodeAdapter({
    sessionId,
    openPage: async () => "opened",
    savePin: async () => {},
    presence: () => answerPromise.promise,
  });
  let delivered = 0;

  const result = await checkAdapterPresenceRoundBoundary(adapter, {
    sessionId,
    deliverRound(event) {
      assert.equal(event.sessionId, sessionId);
      receiveHook({ session_id: event.sessionId, hook_event_name: "Stop" });
      delivered++;
    },
    settlePresence() {
      answerPromise.resolve("present");
    },
    expectedPresence: true,
  });

  assert.deepEqual(result, { problems: [], unsupported: [] });
  assert.equal(delivered, 3);
});

test("unsupported capabilities are reported and a later query can succeed", async () => {
  const noPresence = {
    presence: unsupported,
    rounds: unsupported,
  };
  assert.deepEqual(
    await checkAdapterPresenceRoundBoundary(noPresence, {
      deliverRound() {
        assert.fail("unsupported rounds must not be triggered");
      },
      settlePresence() {
        assert.fail("unsupported presence must not be settled");
      },
      expectedPresence: false,
    }),
    {
      problems: [],
      unsupported: [
        "presence unsupported (not available in this fixture)",
        "rounds unsupported (not available in this fixture)",
      ],
    },
  );

  const noRounds = makeFixture("present");
  noRounds.adapter.rounds = unsupported;
  assert.deepEqual(
    await checkAdapterPresenceRoundBoundary(noRounds.adapter, {
      deliverRound() {
        assert.fail("unsupported rounds must not be triggered");
      },
      settlePresence: noRounds.settlePresence,
      expectedPresence: true,
    }),
    {
      problems: [],
      unsupported: ["rounds unsupported (not available in this fixture)"],
    },
  );
});
