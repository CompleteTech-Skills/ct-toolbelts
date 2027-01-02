import assert from "node:assert/strict";
import test from "node:test";
import { pinBelt } from "../packages/adapters/src/adapter-contract.ts";
import { checkRoundDisposalContract } from "../packages/adapters/src/adapter-round-disposal-contract.ts";

const UNSUPPORTED_PICKER = {
  supported: false,
  reason: "picker is disabled in synthetic adapter tests",
};
const UNSUPPORTED_CONTEXT = {
  supported: false,
  reason: "context size is not used in synthetic adapter tests",
};
const UNSUPPORTED_RELOAD = {
  supported: false,
  reason: "reload is not used in synthetic adapter tests",
};
const UNSUPPORTED_PRESENCE = {
  supported: false,
  reason: "presence is not used in synthetic adapter tests",
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSyntheticAdapter({
  agent = "claude-code",
  sessionId = "session-primary",
  pinning,
  spliceInPlace = false,
} = {}) {
  const listeners = spliceInPlace ? [] : new Set();
  const calls = {
    openPicker: 0,
    select: 0,
    deliver: 0,
  };
  const observedPins = [];

  const rounds = {
    supported: true,
    use(onEnd) {
      if (spliceInPlace) {
        listeners.push(onEnd);
        return () => {
          const index = listeners.indexOf(onEnd);
          if (index !== -1) listeners.splice(index, 1);
        };
      }
      listeners.add(onEnd);
      return () => {
        listeners.delete(onEnd);
      };
    },
  };

  const defaultPinning = {
    supported: true,
    use: {
      async select(pin) {
        calls.select += 1;
        observedPins.push({ ...pin });
        return { by: "agent-folder", folder: "/synthetic/unverified" };
      },
      async deliver() {
        calls.deliver += 1;
        throw new Error("pin delivery must never run in this test");
      },
    },
  };

  const adapter = {
    agent,
    openPicker: UNSUPPORTED_PICKER,
    contextSize: UNSUPPORTED_CONTEXT,
    rounds,
    pinning: pinning ?? defaultPinning,
    reload: UNSUPPORTED_RELOAD,
    presence: UNSUPPORTED_PRESENCE,
  };

  return {
    adapter,
    calls,
    observedPins,
    endRound(id = sessionId) {
      const snapshot = spliceInPlace ? listeners : [...listeners];
      for (let i = 0; i < snapshot.length; i += 1) {
        snapshot[i]({ sessionId: id });
      }
    },
    listenerCount() {
      return spliceInPlace ? listeners.length : listeners.size;
    },
  };
}

function runReplacementIntervalScenario(emitter, sessionId) {
  const events = {
    retiring: [],
    continuing: [],
    replacement: [],
  };
  let phase = "round-1";

  let unsubscribeRetiring = () => {};
  let unsubscribeContinuing = () => {};
  let unsubscribeReplacement = () => {};

  unsubscribeRetiring = emitter.adapter.rounds.use((event) => {
    events.retiring.push({ phase, sessionId: event.sessionId });
  });
  unsubscribeContinuing = emitter.adapter.rounds.use((event) => {
    events.continuing.push({ phase, sessionId: event.sessionId });
  });

  return {
    events,
    runRound1() {
      phase = "round-1";
      emitter.endRound(sessionId);
    },
    retireAndReplace() {
      unsubscribeRetiring();
      unsubscribeReplacement = emitter.adapter.rounds.use((event) => {
        events.replacement.push({ phase, sessionId: event.sessionId });
      });
    },
    runRound2() {
      phase = "round-2";
      emitter.endRound(sessionId);
    },
    cleanup() {
      phase = "after-cleanup";
      unsubscribeRetiring();
      unsubscribeContinuing();
      unsubscribeReplacement();
      emitter.endRound(sessionId);
    },
  };
}

test("round disposal contract passes while pin selection is unresolved and never delivers", async (t) => {
  const modes = [
    {
      name: "resolves to unverified folder destination",
      settle(deferred) {
        deferred.resolve({
          by: "agent-folder",
          folder: "/synthetic/unverified",
        });
      },
      async verify(pinPromise) {
        const result = await pinPromise;
        assert.deepEqual(result, {
          by: "unavailable",
          reason: "unverified-destination",
        });
      },
    },
    {
      name: "resolves after mutating pin copy",
      mutatePin: true,
      settle(deferred) {
        deferred.resolve({ by: "server" });
      },
      async verify(pinPromise) {
        const result = await pinPromise;
        assert.deepEqual(result, {
          by: "unavailable",
          reason: "pin-changed",
        });
      },
    },
    {
      name: "rejects with deterministic error",
      settle(deferred) {
        deferred.reject(new Error("synthetic selection failure"));
      },
      async verify(pinPromise) {
        await assert.rejects(pinPromise, /synthetic selection failure/);
      },
    },
  ];

  for (const mode of modes) {
    await t.test(mode.name, async () => {
      const deferred = createDeferred();
      const synthetic = createSyntheticAdapter({
        sessionId: "session-alpha",
        pinning: {
          supported: true,
          use: {
            async select(pin) {
              synthetic.calls.select += 1;
              synthetic.observedPins.push({ ...pin });
              if (mode.mutatePin) {
                pin.project = "/mutated-by-selector";
              }
              return deferred.promise;
            },
            async deliver() {
              synthetic.calls.deliver += 1;
              throw new Error("deliver must not be called");
            },
          },
        },
      });

      const pinRequest = {
        belt: "team/example-belt",
        agent: "claude-code",
        project: "/work/project-a",
      };
      const pinPromise = pinBelt(synthetic.adapter, pinRequest);

      assert.equal(synthetic.calls.select, 1);
      assert.equal(synthetic.calls.deliver, 0);
      assert.equal(synthetic.calls.openPicker, 0);

      const contractResult = checkRoundDisposalContract({
        adapter: synthetic.adapter,
        endRound: () => synthetic.endRound("session-alpha"),
        expectedSessionId: "session-alpha",
      });

      assert.deepEqual(contractResult, { supported: true, problems: [] });
      assert.equal(synthetic.listenerCount(), 0);
      assert.equal(synthetic.calls.deliver, 0);

      mode.settle(deferred);
      await mode.verify(pinPromise);

      assert.equal(synthetic.calls.deliver, 0);
      assert.equal(synthetic.calls.openPicker, 0);
      assert.deepEqual(synthetic.observedPins, [pinRequest]);
      assert.deepEqual(pinRequest, {
        belt: "team/example-belt",
        agent: "claude-code",
        project: "/work/project-a",
      });
    });
  }
});

test("listener replacement preserves each interval when delayed pin selection settles between rounds", async (t) => {
  const settlements = [
    {
      name: "resolved unverified destination between rounds",
      settle(deferred) {
        deferred.resolve({
          by: "agent-folder",
          folder: "/synthetic/unverified",
        });
      },
      async assertPinResult(pinPromise) {
        assert.deepEqual(await pinPromise, {
          by: "unavailable",
          reason: "unverified-destination",
        });
      },
    },
    {
      name: "rejected selection between rounds",
      settle(deferred) {
        deferred.reject(new Error("delayed selection rejected"));
      },
      async assertPinResult(pinPromise) {
        await assert.rejects(pinPromise, /delayed selection rejected/);
      },
    },
  ];

  for (const scenario of settlements) {
    await t.test(scenario.name, async () => {
      const deferred = createDeferred();
      const synthetic = createSyntheticAdapter({
        sessionId: "session-interval",
        pinning: {
          supported: true,
          use: {
            async select(pin) {
              synthetic.calls.select += 1;
              synthetic.observedPins.push({ ...pin });
              return deferred.promise;
            },
            async deliver() {
              synthetic.calls.deliver += 1;
              throw new Error("deliver must not be called");
            },
          },
        },
      });

      const interval = runReplacementIntervalScenario(
        synthetic,
        "session-interval",
      );
      assert.equal(synthetic.listenerCount(), 2);

      const pinPromise = pinBelt(synthetic.adapter, {
        belt: "team/interval-belt",
        agent: "claude-code",
        project: "/work/project-interval",
      });
      assert.equal(synthetic.calls.select, 1);
      assert.equal(synthetic.calls.deliver, 0);

      interval.runRound1();
      interval.retireAndReplace();
      assert.equal(synthetic.listenerCount(), 2);

      scenario.settle(deferred);
      await scenario.assertPinResult(pinPromise);
      assert.equal(synthetic.calls.deliver, 0);

      interval.runRound2();
      interval.cleanup();

      assert.equal(synthetic.listenerCount(), 0);
      assert.deepEqual(interval.events.retiring, [
        { phase: "round-1", sessionId: "session-interval" },
      ]);
      assert.deepEqual(interval.events.continuing, [
        { phase: "round-1", sessionId: "session-interval" },
        { phase: "round-2", sessionId: "session-interval" },
      ]);
      assert.deepEqual(interval.events.replacement, [
        { phase: "round-2", sessionId: "session-interval" },
      ]);
      assert.equal(synthetic.calls.deliver, 0);
      assert.equal(synthetic.calls.openPicker, 0);
    });
  }
});

test("defective in-place splice emitter still fails round disposal contract while pin selection is pending", async () => {
  const deferred = createDeferred();
  const synthetic = createSyntheticAdapter({
    sessionId: "session-splice",
    spliceInPlace: true,
    pinning: {
      supported: true,
      use: {
        async select() {
          synthetic.calls.select += 1;
          return deferred.promise;
        },
        async deliver() {
          synthetic.calls.deliver += 1;
          throw new Error("deliver must not be called");
        },
      },
    },
  });

  const pinPromise = pinBelt(synthetic.adapter, {
    belt: "team/splice-belt",
    agent: "claude-code",
    project: null,
  });

  const result = checkRoundDisposalContract({
    adapter: synthetic.adapter,
    endRound: () => synthetic.endRound("session-splice"),
    expectedSessionId: "session-splice",
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((problem) =>
      /continuing listener was not called exactly once on round-1 \(got 0\)/i.test(
        problem,
      ),
    ),
  );
  assert.equal(synthetic.listenerCount(), 0);

  deferred.resolve({ by: "agent-folder", folder: "/synthetic/unverified" });
  assert.deepEqual(await pinPromise, {
    by: "unavailable",
    reason: "unverified-destination",
  });
  assert.equal(synthetic.calls.deliver, 0);
});

test("unsupported pinning control preserves clean round listener replacement and disposal", async () => {
  const synthetic = createSyntheticAdapter({
    sessionId: "session-unsupported-pin",
    pinning: {
      supported: false,
      reason: "pinning is unavailable in this synthetic adapter",
    },
  });

  const pinResult = await pinBelt(synthetic.adapter, {
    belt: "team/unsupported-belt",
    agent: "claude-code",
    project: null,
  });
  assert.deepEqual(pinResult, {
    by: "unavailable",
    reason: "pinning is unavailable in this synthetic adapter",
  });

  const contractResult = checkRoundDisposalContract({
    adapter: synthetic.adapter,
    endRound: () => synthetic.endRound("session-unsupported-pin"),
    expectedSessionId: "session-unsupported-pin",
  });
  assert.deepEqual(contractResult, { supported: true, problems: [] });
  assert.equal(synthetic.listenerCount(), 0);
  assert.equal(synthetic.calls.select, 0);
  assert.equal(synthetic.calls.deliver, 0);
});

test("separate session control isolates round notifications and disposal from pending pin selection", async () => {
  const deferred = createDeferred();
  const primary = createSyntheticAdapter({
    sessionId: "session-one",
    pinning: {
      supported: true,
      use: {
        async select(pin) {
          primary.calls.select += 1;
          primary.observedPins.push({ ...pin });
          return deferred.promise;
        },
        async deliver() {
          primary.calls.deliver += 1;
          throw new Error("deliver must not be called");
        },
      },
    },
  });
  const separate = createSyntheticAdapter({
    sessionId: "session-two",
    pinning: {
      supported: false,
      reason: "separate control session does not pin",
    },
  });

  const primaryInterval = runReplacementIntervalScenario(
    primary,
    "session-one",
  );
  const separateInterval = runReplacementIntervalScenario(
    separate,
    "session-two",
  );

  const pinPromise = pinBelt(primary.adapter, {
    belt: "team/isolated-belt",
    agent: "claude-code",
    project: "/work/project-one",
  });

  primaryInterval.runRound1();
  separateInterval.runRound1();
  primaryInterval.retireAndReplace();

  deferred.resolve({ by: "agent-folder", folder: "/synthetic/unverified" });
  assert.deepEqual(await pinPromise, {
    by: "unavailable",
    reason: "unverified-destination",
  });

  primaryInterval.runRound2();
  separateInterval.retireAndReplace();
  separateInterval.runRound2();

  primaryInterval.cleanup();
  separateInterval.cleanup();

  assert.equal(primary.listenerCount(), 0);
  assert.equal(separate.listenerCount(), 0);
  assert.equal(primary.calls.deliver, 0);
  assert.equal(separate.calls.deliver, 0);

  assert.deepEqual(primaryInterval.events.retiring, [
    { phase: "round-1", sessionId: "session-one" },
  ]);
  assert.deepEqual(primaryInterval.events.continuing, [
    { phase: "round-1", sessionId: "session-one" },
    { phase: "round-2", sessionId: "session-one" },
  ]);
  assert.deepEqual(primaryInterval.events.replacement, [
    { phase: "round-2", sessionId: "session-one" },
  ]);

  assert.deepEqual(separateInterval.events.retiring, [
    { phase: "round-1", sessionId: "session-two" },
  ]);
  assert.deepEqual(separateInterval.events.continuing, [
    { phase: "round-1", sessionId: "session-two" },
    { phase: "round-2", sessionId: "session-two" },
  ]);
  assert.deepEqual(separateInterval.events.replacement, [
    { phase: "round-2", sessionId: "session-two" },
  ]);
});
