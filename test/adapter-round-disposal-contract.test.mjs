import assert from "node:assert/strict";
import test from "node:test";
import { checkRoundDisposalContract } from "../packages/adapters/src/adapter-round-disposal-contract.ts";

function createSafeEmitter(sessionId = "session-1") {
  const listeners = new Set();
  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          return () => {
            listeners.delete(onEnd);
          };
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId });
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };
}

function createSpliceInPlaceEmitter(sessionId = "session-1") {
  const listeners = [];
  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.push(onEnd);
          return () => {
            const index = listeners.indexOf(onEnd);
            if (index !== -1) listeners.splice(index, 1);
          };
        },
      },
    },
    endRound() {
      for (let i = 0; i < listeners.length; i++) {
        listeners[i]({ sessionId });
      }
    },
    listenerCount() {
      return listeners.length;
    },
  };
}

test("well-behaved emitter passes self-disposal contract and cleans up", () => {
  const emitter = createSafeEmitter("session-alpha");
  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
    expectedSessionId: "session-alpha",
  });

  assert.deepEqual(result, { supported: true, problems: [] });
  assert.equal(emitter.listenerCount(), 0);
});

test("unsupported rounds returns advertised reason without throwing", () => {
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: false,
        reason: "round events are not available on this host",
      },
    },
  });

  assert.deepEqual(result, {
    supported: false,
    reason: "round events are not available on this host",
    problems: [],
  });
});

test("empty unsupported reason is reported while preserving reason", () => {
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: false,
        reason: "   ",
      },
    },
  });

  assert.equal(result.supported, false);
  assert.equal(result.reason, "   ");
  assert.ok(result.problems.some((p) => /empty unsupported reason/i.test(p)));
});

test("malformed adapter, rounds, missing endRound, and invalid expectedSessionId are rejected", () => {
  assert.equal(checkRoundDisposalContract({}).supported, false);
  assert.ok(
    checkRoundDisposalContract({ adapter: {} }).problems.some((p) =>
      /malformed/i.test(p),
    ),
  );
  assert.ok(
    checkRoundDisposalContract({
      adapter: { rounds: { supported: true, use: "nope" } },
    }).problems.some((p) => /malformed/i.test(p)),
  );
  const emitter = createSafeEmitter();
  assert.ok(
    checkRoundDisposalContract({ adapter: emitter.adapter }).problems.some(
      (p) => /endRound/i.test(p),
    ),
  );
  assert.ok(
    checkRoundDisposalContract({
      adapter: emitter.adapter,
      endRound: emitter.endRound,
      expectedSessionId: "bad\nid",
    }).problems.some((p) => /expectedSessionId/i.test(p)),
  );
  assert.equal(emitter.listenerCount(), 0);
});

test("in-place splice emitter skips continuing consumer and still cleans up", () => {
  const emitter = createSpliceInPlaceEmitter();
  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was not called exactly once on round-1 \(got 0\)/i.test(
        p,
      ),
    ),
  );
  assert.equal(emitter.listenerCount(), 0);
});

test("emitter ignoring unsubscribe keeps firing retired and leaked listeners", () => {
  const listeners = [];
  const adapter = {
    rounds: {
      supported: true,
      use(onEnd) {
        listeners.push(onEnd);
        return () => {};
      },
    },
  };
  const result = checkRoundDisposalContract({
    adapter,
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) => /retired listener was called/i.test(p)),
  );
  assert.ok(
    result.problems.some((p) =>
      /retiring listener was called after cleanup/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was called after cleanup/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /replacement listener was called after cleanup/i.test(p),
    ),
  );
});

test("emitter replaying previous events during replacement subscription is caught", () => {
  const listeners = new Set();
  let emitted = 0;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          if (emitted > 0) {
            onEnd({ sessionId: "session-1" });
          }
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      emitted++;
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /replacement listener was called during subscription/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
});

test("replay to the retiring consumer during continuing subscription is caught", () => {
  const listeners = new Set();
  let subscriptions = 0;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          subscriptions++;
          if (subscriptions === 2) {
            for (const listener of [...listeners]) {
              listener({ sessionId: "session-1" });
            }
          }
          listeners.add(onEnd);
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /retiring listener was called during subscription/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
});

test("replay to the continuing consumer during replacement subscription is caught", () => {
  const listeners = new Set();
  let subscriptions = 0;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          subscriptions++;
          if (subscriptions === 3) {
            for (const listener of [...listeners]) {
              listener({ sessionId: "session-1" });
            }
          }
          listeners.add(onEnd);
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was called during subscription/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
});

test("duplicate delivery in a round is caught and listeners are cleaned up", () => {
  const listeners = new Set();
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
        if (listeners.has(listener)) listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was not called exactly once on round-1 \(got 2\)/i.test(
        p,
      ),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /replacement listener was not called exactly once on round-2 \(got 2\)/i.test(
        p,
      ),
    ),
  );
  assert.equal(listeners.size, 0);
});

test("invalid and mismatched session identifiers are reported with cleanup", () => {
  const badValues = [
    undefined,
    null,
    { sessionId: "" },
    { sessionId: "   " },
    { sessionId: "bad\u0000id" },
    { sessionId: "x".repeat(301) },
    { sessionId: "wrong-session" },
  ];

  for (const event of badValues) {
    const listeners = new Set();
    const result = checkRoundDisposalContract({
      adapter: {
        rounds: {
          supported: true,
          use(onEnd) {
            listeners.add(onEnd);
            return () => listeners.delete(onEnd);
          },
        },
      },
      expectedSessionId: "expected-session",
      endRound() {
        for (const listener of [...listeners]) {
          listener(event);
        }
      },
    });

    assert.equal(result.supported, true);
    assert.ok(
      result.problems.some((p) => /sessionId/i.test(p)),
      `expected sessionId problem for ${String(JSON.stringify(event))}`,
    );
    assert.equal(listeners.size, 0);
  }
});

test("non-function unsubscribe handles are reported while valid handles clean up", () => {
  const listeners = new Set();
  let calls = 0;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          calls++;
          listeners.add(onEnd);
          if (calls === 1) return "not-a-function";
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /did not return an unsubscribe function for retiring/i.test(p),
    ),
  );
  assert.equal(listeners.size, 1);
});

test("throwing unsubscribe does not prevent cleaning up other listeners", () => {
  const listeners = new Set();
  let count = 0;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          count++;
          const index = count;
          listeners.add(onEnd);
          return () => {
            listeners.delete(onEnd);
            if (index === 1 || index === 2) {
              throw new Error(`unsubscribe failed for ${index}`);
            }
          };
        },
      },
    },
    endRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "session-1" });
      }
    },
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) => /retiring unsubscribe threw an error/i.test(p)),
  );
  assert.ok(
    result.problems.some((p) =>
      /continuing unsubscribe threw an error/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
});

test("throwing endRound cleans up subscribed listeners without crashing", () => {
  const listeners = new Set();
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          listeners.add(onEnd);
          return () => listeners.delete(onEnd);
        },
      },
    },
    endRound() {
      throw new Error("boom");
    },
  });

  assert.equal(result.supported, true);
  assert.deepEqual(result.problems, ["rounds threw an error"]);
  assert.equal(listeners.size, 0);
});
