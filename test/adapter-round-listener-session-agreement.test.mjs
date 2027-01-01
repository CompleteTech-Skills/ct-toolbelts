import assert from "node:assert/strict";
import test from "node:test";
import { checkRoundDisposalContract } from "../packages/adapters/src/adapter-round-disposal-contract.ts";

function createReverseMutableEmitter({
  getSessionIdForCall,
  onUnsubscribe,
  onEndRoundCall,
} = {}) {
  const listeners = [];
  const sharedEvent = { sessionId: "initial-session" };
  let roundCount = 0;
  let subscribeCount = 0;
  const unsubscribeCalls = [];
  const dispatchOrder = [];

  return {
    adapter: {
      rounds: {
        supported: true,
        use(onEnd) {
          subscribeCount++;
          const id = subscribeCount;
          listeners.push({ id, onEnd });
          return () => {
            unsubscribeCalls.push(id);
            const index = listeners.findIndex((entry) => entry.onEnd === onEnd);
            if (index !== -1) listeners.splice(index, 1);
            if (onUnsubscribe) {
              onUnsubscribe({ id, sharedEvent, roundCount });
            }
          };
        },
      },
    },
    endRound() {
      roundCount++;
      if (onEndRoundCall) {
        onEndRoundCall({ roundCount, sharedEvent, listeners });
      }
      const snapshot = [...listeners].reverse();
      let callIndex = 0;
      for (const entry of snapshot) {
        callIndex++;
        dispatchOrder.push({ round: roundCount, id: entry.id });
        if (getSessionIdForCall) {
          const next = getSessionIdForCall({
            round: roundCount,
            callIndex,
            id: entry.id,
            sharedEvent,
          });
          if (next === Symbol.for("delete")) {
            delete sharedEvent.sessionId;
          } else {
            sharedEvent.sessionId = next;
          }
        }
        entry.onEnd(sharedEvent);
      }
    },
    listenerCount() {
      return listeners.length;
    },
    unsubscribeCalls,
    dispatchOrder,
    sharedEvent,
  };
}

test("consistent delivery in reverse order with mutable event passes without expectedSessionId", () => {
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round }) {
      return round === 1 ? "session-round-1" : "session-round-2";
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
  });

  assert.deepEqual(result, { supported: true, problems: [] });
  assert.deepEqual(emitter.dispatchOrder, [
    { round: 1, id: 2 },
    { round: 1, id: 1 },
    { round: 2, id: 3 },
    { round: 2, id: 2 },
  ]);
  assert.deepEqual(emitter.unsubscribeCalls, [1, 2, 3]);
  assert.equal(emitter.listenerCount(), 0);
});

test("unsupported rounds reports advertised reason without subscribing or triggering", () => {
  let triggered = false;
  const result = checkRoundDisposalContract({
    adapter: {
      rounds: {
        supported: false,
        reason: "round events are not supported on this fake adapter",
      },
    },
    endRound() {
      triggered = true;
    },
  });

  assert.deepEqual(result, {
    supported: false,
    reason: "round events are not supported on this fake adapter",
    problems: [],
  });
  assert.equal(triggered, false);
});

test("round-1 disagreement with reused mutable event in reverse order reports phase and listeners without session IDs", () => {
  const secretA = "session-secret-alpha-111";
  const secretB = "session-secret-beta-222";
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round, callIndex }) {
      if (round === 1) {
        return callIndex === 1 ? secretA : secretB;
      }
      return "session-round-2-consistent";
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
  });

  assert.equal(result.supported, true);
  assert.equal(result.problems.length, 1);
  const problem = result.problems[0];
  assert.match(problem, /disagree/i);
  assert.match(problem, /round-1/);
  assert.match(problem, /retiring/);
  assert.match(problem, /continuing/);
  assert.equal(problem.includes(secretA), false);
  assert.equal(problem.includes(secretB), false);
  assert.deepEqual(emitter.dispatchOrder, [
    { round: 1, id: 2 },
    { round: 1, id: 1 },
    { round: 2, id: 3 },
    { round: 2, id: 2 },
  ]);
  assert.deepEqual(emitter.unsubscribeCalls, [1, 2, 3]);
  assert.equal(emitter.listenerCount(), 0);
});

test("round-2 disagreement involving replacement listener reports phase and listeners without session IDs", () => {
  const secretC = "session-secret-gamma-333";
  const secretD = "session-secret-delta-444";
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round, callIndex }) {
      if (round === 1) return "session-round-1-consistent";
      return callIndex === 1 ? secretC : secretD;
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
  });

  assert.equal(result.supported, true);
  assert.equal(result.problems.length, 1);
  const problem = result.problems[0];
  assert.match(problem, /disagree/i);
  assert.match(problem, /round-2/);
  assert.match(problem, /replacement/);
  assert.match(problem, /continuing/);
  assert.equal(problem.includes(secretC), false);
  assert.equal(problem.includes(secretD), false);
  assert.deepEqual(emitter.dispatchOrder, [
    { round: 1, id: 2 },
    { round: 1, id: 1 },
    { round: 2, id: 3 },
    { round: 2, id: 2 },
  ]);
  assert.deepEqual(emitter.unsubscribeCalls, [1, 2, 3]);
  assert.equal(emitter.listenerCount(), 0);
});

test("value is captured at callback time before retiring self-unsubscribe mutates the shared event", () => {
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round }) {
      return round === 1 ? "session-r1" : "session-r2";
    },
    onUnsubscribe({ id, sharedEvent, roundCount }) {
      if (id === 1 && roundCount === 1) {
        sharedEvent.sessionId = "mutated-after-callback";
      }
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
  });

  assert.deepEqual(result, { supported: true, problems: [] });
  assert.equal(emitter.listenerCount(), 0);
});

test("missing or malformed session ID is distinguished from disagreement and never printed", () => {
  const validId = "session-valid-only-999";
  const cases = [
    { name: "missing", value: Symbol.for("delete") },
    { name: "empty", value: "" },
    { name: "whitespace", value: "   " },
    { name: "control char", value: "bad\u0007secret-id" },
  ];

  for (const testCase of cases) {
    const emitter = createReverseMutableEmitter({
      getSessionIdForCall({ round, callIndex }) {
        if (round === 1) {
          return callIndex === 1 ? validId : testCase.value;
        }
        return "session-round-2";
      },
    });

    const result = checkRoundDisposalContract({
      adapter: emitter.adapter,
      endRound: emitter.endRound,
    });

    assert.equal(result.supported, true, testCase.name);
    assert.ok(
      result.problems.some((p) => /invalid sessionId on round-1/i.test(p)),
      `${testCase.name}: expected invalid sessionId problem, got ${JSON.stringify(result.problems)}`,
    );
    assert.equal(
      result.problems.some((p) => /disagree/i.test(p)),
      false,
      `${testCase.name}: should not report disagreement for invalid ID`,
    );
    for (const problem of result.problems) {
      assert.equal(problem.includes(validId), false, testCase.name);
      if (typeof testCase.value === "string" && testCase.value.length > 0) {
        assert.equal(problem.includes(testCase.value), false, testCase.name);
      }
    }
    assert.equal(emitter.listenerCount(), 0, testCase.name);
  }
});

test("explicit expectedSessionId check is kept without false disagreement when listeners agree on wrong ID", () => {
  const expected = "expected-session-555";
  const wrong = "wrong-session-666";
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall() {
      return wrong;
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
    expectedSessionId: expected,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /continuing listener received unexpected sessionId on round-1/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /retiring listener received unexpected sessionId on round-1/i.test(p),
    ),
  );
  assert.equal(
    result.problems.some((p) => /disagree/i.test(p)),
    false,
  );
  for (const problem of result.problems) {
    assert.equal(problem.includes(expected), false);
    assert.equal(problem.includes(wrong), false);
  }
  assert.equal(emitter.listenerCount(), 0);
});

test("explicit expectedSessionId reports both mismatch and disagreement when listeners observe different valid IDs", () => {
  const expected = "expected-session-777";
  const other = "other-session-888";
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round, callIndex }) {
      if (round === 1) return callIndex === 1 ? expected : other;
      return expected;
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
    expectedSessionId: expected,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /retiring listener received unexpected sessionId on round-1/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) => /disagree/i.test(p) && /round-1/.test(p)),
  );
  for (const problem of result.problems) {
    assert.equal(problem.includes(expected), false);
    assert.equal(problem.includes(other), false);
  }
  assert.equal(emitter.listenerCount(), 0);
});

test("disagreement on round-1 still cleans up all listeners when round-2 throws and unsubscribe fails", () => {
  const secretOne = "secret-failure-one";
  const secretTwo = "secret-failure-two";
  const emitter = createReverseMutableEmitter({
    getSessionIdForCall({ round, callIndex }) {
      if (round === 1) return callIndex === 1 ? secretOne : secretTwo;
      return "session-round-2";
    },
    onEndRoundCall({ roundCount }) {
      if (roundCount === 2) {
        throw new Error("round-2 failure");
      }
    },
    onUnsubscribe({ id }) {
      if (id === 2) {
        throw new Error("continuing cleanup failure");
      }
    },
  });

  const result = checkRoundDisposalContract({
    adapter: emitter.adapter,
    endRound: emitter.endRound,
    detailedDiagnostics: true,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some(
      (p) =>
        /disagree/i.test(p) &&
        /round-1/.test(p) &&
        /retiring/.test(p) &&
        /continuing/.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /endRound threw an error during round-2: round-2 failure/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /continuing unsubscribe threw an error during after-cleanup: continuing cleanup failure/i.test(
        p,
      ),
    ),
  );
  for (const problem of result.problems) {
    assert.equal(problem.includes(secretOne), false);
    assert.equal(problem.includes(secretTwo), false);
  }
  assert.deepEqual(emitter.unsubscribeCalls, [1, 2, 3]);
  assert.equal(emitter.listenerCount(), 0);
});
