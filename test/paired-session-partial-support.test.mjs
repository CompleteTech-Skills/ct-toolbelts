import assert from "node:assert/strict";
import test from "node:test";
import { checkPairedAdapterSessions } from "../packages/adapters/src/adapter-paired-session-kit.ts";

function makeFixture(
  label,
  {
    rounds = "supported",
    contextSize = "supported",
    roundReason = "rounds unavailable",
    contextReason = "context unavailable",
    skipCallback = false,
    ignoreUnsubscribe = false,
    missingUnsubscribe = false,
    throwOnUnsubscribe = false,
    throwOnSubscribe = false,
    throwOnContext = false,
    contextOverride = null,
    contextOverrideOnUpdate = null,
  } = {},
) {
  const calls = {
    roundsUse: 0,
    deliverRound: 0,
    unsubscribe: 0,
    contextUse: 0,
    observeContext: 0,
  };
  const listeners = new Set();
  let report = { totalWindow: null, freeSpace: null };
  let observations = 0;

  const roundsCap =
    rounds === "unsupported"
      ? { supported: false, reason: roundReason }
      : rounds === "supported"
        ? {
            supported: true,
            use(listener) {
              calls.roundsUse += 1;
              if (throwOnSubscribe) throw new Error("subscribe failed");
              if (!skipCallback) listeners.add(listener);
              if (missingUnsubscribe) return undefined;
              return () => {
                calls.unsubscribe += 1;
                if (throwOnUnsubscribe) throw new Error("cleanup failed");
                if (!ignoreUnsubscribe) listeners.delete(listener);
              };
            },
          }
        : rounds;

  const contextCap =
    contextSize === "unsupported"
      ? { supported: false, reason: contextReason }
      : contextSize === "supported"
        ? {
            supported: true,
            async use() {
              calls.contextUse += 1;
              if (throwOnContext) throw new Error("context read failed");
              if (observations >= 2 && contextOverrideOnUpdate !== null) {
                return contextOverrideOnUpdate;
              }
              if (contextOverride !== null) return contextOverride;
              return report;
            },
          }
        : contextSize;

  return {
    calls,
    fixture: {
      label,
      adapter: {
        agent: "claude-code",
        rounds: roundsCap,
        contextSize: contextCap,
      },
      async deliverRound(event) {
        calls.deliverRound += 1;
        for (const listener of [...listeners]) listener(event);
      },
      async observeContext(next) {
        calls.observeContext += 1;
        observations += 1;
        report = next;
      },
    },
  };
}

test("opposite support combinations exercise supported halves without calling unsupported operations", async () => {
  const left = makeFixture("session-a", {
    rounds: "supported",
    contextSize: "unsupported",
    contextReason: "no context meter on session-a",
  });
  const right = makeFixture("session-b", {
    rounds: "unsupported",
    roundReason: "no round hook on session-b",
    contextSize: "supported",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-b: rounds unsupported (no round hook on session-b)",
    "session-a: contextSize unsupported (no context meter on session-a)",
  ]);

  assert.equal(left.calls.roundsUse, 1);
  assert.equal(left.calls.deliverRound, 2);
  assert.equal(left.calls.unsubscribe, 1);
  assert.equal(left.calls.contextUse, 0);
  assert.equal(left.calls.observeContext, 0);

  assert.equal(right.calls.roundsUse, 0);
  assert.equal(right.calls.deliverRound, 0);
  assert.equal(right.calls.unsubscribe, 0);
  assert.equal(right.calls.contextUse, 2);
  assert.equal(right.calls.observeContext, 2);
});

test("flipped opposite support combination exercises supported halves without calling unsupported operations", async () => {
  const left = makeFixture("session-a", {
    rounds: "unsupported",
    roundReason: "rounds absent on session-a",
    contextSize: "supported",
  });
  const right = makeFixture("session-b", {
    rounds: "supported",
    contextSize: "unsupported",
    contextReason: "context absent on session-b",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "session-a: rounds unsupported (rounds absent on session-a)",
    "session-b: contextSize unsupported (context absent on session-b)",
  ]);

  assert.equal(left.calls.roundsUse, 0);
  assert.equal(left.calls.deliverRound, 0);
  assert.equal(left.calls.contextUse, 2);
  assert.equal(left.calls.observeContext, 2);

  assert.equal(right.calls.roundsUse, 1);
  assert.equal(right.calls.deliverRound, 2);
  assert.equal(right.calls.unsubscribe, 1);
  assert.equal(right.calls.contextUse, 0);
  assert.equal(right.calls.observeContext, 0);
});

test("single supported rounds detects a missing callback without falsely flagging unsubscribe", async () => {
  const left = makeFixture("session-a", {
    rounds: "supported",
    skipCallback: true,
    contextSize: "unsupported",
  });
  const right = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "supported",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "session-a: rounds did not receive exactly its own session",
  ]);
  assert.equal(right.calls.deliverRound, 0);
  assert.equal(right.calls.observeContext, 2);
  assert.equal(left.calls.unsubscribe, 1);
});

test("single supported rounds detects listener firing after unsubscribe and missing unsubscribe", async () => {
  const ignoring = makeFixture("session-a", {
    rounds: "supported",
    ignoreUnsubscribe: true,
    contextSize: "unsupported",
  });
  const unsupportedRight = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "unsupported",
  });

  const ignoreResult = await checkPairedAdapterSessions([
    ignoring.fixture,
    unsupportedRight.fixture,
  ]);
  assert.deepEqual(ignoreResult.problems, [
    "session-a: rounds fired after unsubscribing",
  ]);
  assert.equal(unsupportedRight.calls.deliverRound, 0);
  assert.equal(unsupportedRight.calls.observeContext, 0);

  const missing = makeFixture("session-a", {
    rounds: "supported",
    missingUnsubscribe: true,
    contextSize: "unsupported",
  });
  const missingResult = await checkPairedAdapterSessions([
    missing.fixture,
    unsupportedRight.fixture,
  ]);
  assert.deepEqual(missingResult.problems, [
    "session-a: rounds did not return an unsubscribe function",
  ]);
});

test("single supported contextSize detects incorrect initial and updated values", async () => {
  const wrongInitial = makeFixture("session-a", {
    rounds: "unsupported",
    contextSize: "supported",
    contextOverride: { totalWindow: 999, freeSpace: 1 },
  });
  const wrongUpdate = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "supported",
    contextOverrideOnUpdate: { totalWindow: 500, freeSpace: 0 },
  });
  const unsupportedLeft = makeFixture("session-a", {
    rounds: "unsupported",
    contextSize: "unsupported",
  });
  const unsupportedRight = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "unsupported",
  });

  const initialResult = await checkPairedAdapterSessions([
    wrongInitial.fixture,
    unsupportedRight.fixture,
  ]);
  assert.ok(
    initialResult.problems.includes(
      "session-a: contextSize did not return its own initial observation",
    ),
  );
  assert.equal(unsupportedRight.calls.observeContext, 0);

  const updateResult = await checkPairedAdapterSessions([
    unsupportedLeft.fixture,
    wrongUpdate.fixture,
  ]);
  assert.deepEqual(updateResult.problems, [
    "session-b: contextSize did not return its updated observation",
  ]);
  assert.equal(unsupportedLeft.calls.observeContext, 0);
});

test("failing listener cleanup is reported once and leaves contextSize check runnable", async () => {
  const left = makeFixture("session-a", {
    rounds: "supported",
    throwOnUnsubscribe: true,
    contextSize: "unsupported",
  });
  const right = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "supported",
    contextOverride: { totalWindow: 10, freeSpace: 5 },
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.equal(left.calls.unsubscribe, 1);
  assert.ok(
    result.problems.some((p) => p.includes("round unsubscribe threw an error")),
  );
  assert.ok(
    result.problems.includes(
      "session-b: contextSize did not return its own initial observation",
    ),
  );
});

test("broken rounds or broken contextSize leaves the other capability check runnable", async () => {
  const brokenRounds = makeFixture("session-a", {
    rounds: "supported",
    throwOnSubscribe: true,
    contextSize: "supported",
    contextOverride: { totalWindow: 1, freeSpace: 1 },
  });
  const rightOnlyContext = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: "unsupported",
  });

  const roundsFailResult = await checkPairedAdapterSessions([
    brokenRounds.fixture,
    rightOnlyContext.fixture,
  ]);
  assert.ok(
    roundsFailResult.problems.some((p) => p.includes("threw an error")),
  );
  assert.ok(
    roundsFailResult.problems.includes(
      "session-a: contextSize did not return its own initial observation",
    ),
  );

  const brokenContext = makeFixture("session-a", {
    rounds: "supported",
    skipCallback: true,
    contextSize: "supported",
    throwOnContext: true,
  });
  const contextFailResult = await checkPairedAdapterSessions([
    brokenContext.fixture,
    rightOnlyContext.fixture,
  ]);
  assert.ok(
    contextFailResult.problems.includes(
      "session-a: rounds did not receive exactly its own session",
    ),
  );
  assert.ok(
    contextFailResult.problems.includes(
      "context isolation check threw an error",
    ),
  );
});

test("malformed capability entries report problems without throwing or skipping other checks", async () => {
  const left = makeFixture("session-a", {
    rounds: { supported: true, use: "not-a-function" },
    contextSize: "supported",
  });
  const right = makeFixture("session-b", {
    rounds: "unsupported",
    contextSize: null,
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "session-a: rounds missing or malformed",
    "session-b: contextSize missing or malformed",
  ]);
  assert.deepEqual(result.unsupported, [
    "session-b: rounds unsupported (rounds unavailable)",
  ]);
  assert.equal(left.calls.contextUse, 2);
  assert.equal(left.calls.observeContext, 2);
});

test("when both participate, missing unsubscribe on left does not unsubscribe right", async () => {
  const left = makeFixture("session-a", {
    rounds: "supported",
    missingUnsubscribe: true,
    contextSize: "supported",
  });
  const right = makeFixture("session-b", {
    rounds: "supported",
    contextSize: "supported",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "session-a: rounds did not return an unsubscribe function",
  ]);
  assert.equal(right.calls.unsubscribe, 1);
});

test("when both participate, throwing cleanup on left still checks peer continuity and contextSize", async () => {
  const left = makeFixture("session-a", {
    rounds: "supported",
    throwOnUnsubscribe: true,
    contextSize: "supported",
  });
  const right = makeFixture("session-b", {
    rounds: "supported",
    contextSize: "supported",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.equal(left.calls.unsubscribe, 1);
  assert.equal(right.calls.unsubscribe, 1);
  assert.deepEqual(result.problems, [
    "session-a: round unsubscribe threw an error",
    "session-a: rounds fired after unsubscribing",
  ]);
  assert.equal(left.calls.contextUse, 3);
  assert.equal(right.calls.contextUse, 3);
});
