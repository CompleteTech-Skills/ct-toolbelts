import assert from "node:assert/strict";
import test from "node:test";
import { checkAdapter } from "../packages/adapters/src/adapter-test-kit.ts";
import { checkRoundListenersDuringDispatch } from "../packages/adapters/src/round-listeners-during-dispatch.ts";

function createSyntheticAdapter(rounds, agent = "claude-code") {
  return {
    agent,
    openPicker: { supported: false, reason: "not used in synthetic test" },
    contextSize: { supported: false, reason: "not used in synthetic test" },
    rounds,
    pinning: { supported: false, reason: "not used in synthetic test" },
    reload: { supported: false, reason: "not used in synthetic test" },
    presence: { supported: false, reason: "not used in synthetic test" },
  };
}

function createSyntheticSession({
  label,
  sessionId,
  agent = "claude-code",
  mode = "snapshot",
  sharedListeners = null,
}) {
  const listeners = sharedListeners ?? new Set();
  const arrayListeners = [];
  const useArray = mode === "splice-in-place";

  const rounds = {
    supported: true,
    use(onEnd) {
      if (useArray) {
        arrayListeners.push(onEnd);
        return () => {
          const index = arrayListeners.indexOf(onEnd);
          if (index !== -1) arrayListeners.splice(index, 1);
        };
      }
      listeners.add(onEnd);
      return () => {
        if (mode === "ignore-unsubscribe") return;
        listeners.delete(onEnd);
      };
    },
  };

  return {
    label,
    sessionId,
    adapter: createSyntheticAdapter(rounds, agent),
    deliverRound(event) {
      if (mode === "splice-in-place") {
        for (let i = 0; i < arrayListeners.length; i++) {
          arrayListeners[i](event);
        }
        return;
      }
      if (mode === "live-set") {
        // Live iteration lets a newly added replacement see the current dispatch.
        for (const listener of listeners) {
          listener(event);
        }
        return;
      }
      if (mode === "reversed-order") {
        for (const listener of [...listeners].reverse()) {
          listener(event);
        }
        return;
      }
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
    listenerCount() {
      return useArray ? arrayListeners.length : listeners.size;
    },
  };
}

test("synthetic drivers pass the shared adapter test kit", async () => {
  const primary = createSyntheticSession({
    label: "primary",
    sessionId: "session-primary",
  });
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-secondary",
  });

  const primaryProblems = await checkAdapter(primary.adapter, {
    endRound: () => primary.deliverRound({ sessionId: primary.sessionId }),
  });
  const secondaryProblems = await checkAdapter(secondary.adapter, {
    endRound: () => secondary.deliverRound({ sessionId: secondary.sessionId }),
  });

  assert.deepEqual(primaryProblems, []);
  assert.deepEqual(secondaryProblems, []);
  assert.equal(primary.listenerCount(), 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("snapshot, live-set, and reversed-order emitters pass without assuming order or current dispatch visibility", async () => {
  for (const mode of ["snapshot", "live-set", "reversed-order"]) {
    const primary = createSyntheticSession({
      label: "primary",
      sessionId: "session-a",
      mode,
    });
    const secondary = createSyntheticSession({
      label: "secondary",
      sessionId: "session-b",
      mode,
    });

    const result = await checkRoundListenersDuringDispatch({
      primary,
      secondary,
    });

    assert.deepEqual(
      result,
      {
        supported: true,
        problems: [],
        unsupported: [],
        replacementsCompleted: 3,
      },
      `expected ${mode} emitter to pass`,
    );
    assert.equal(primary.listenerCount(), 0);
    assert.equal(secondary.listenerCount(), 0);
  }
});

test("supports custom repeated replacement counts", async () => {
  const primary = createSyntheticSession({
    label: "primary",
    sessionId: "session-repeat-1",
  });
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-repeat-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 5,
  });

  assert.deepEqual(result, {
    supported: true,
    problems: [],
    unsupported: [],
    replacementsCompleted: 5,
  });
  assert.equal(primary.listenerCount(), 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("catches in-place splice emitter that skips the independent subscriber", async () => {
  const primary = createSyntheticSession({
    label: "primary",
    sessionId: "session-splice-1",
    mode: "splice-in-place",
  });
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-splice-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was not called exactly once on replacement round 1 \(got 0\)/i.test(
        p,
      ),
    ),
  );
  assert.equal(primary.listenerCount(), 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("catches emitter that ignores unsubscribe on later rounds and teardown", async () => {
  const primary = createSyntheticSession({
    label: "primary",
    sessionId: "session-leak-1",
    mode: "ignore-unsubscribe",
  });
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-leak-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /replacement-0 listener was called after disposal/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /continuing listener fired after primary teardown/i.test(p),
    ),
  );
  assert.equal(secondary.listenerCount(), 0);
});

test("catches duplicate invocation of a newly registered replacement during its registration dispatch", async () => {
  const listeners = new Set();
  let subscriptions = 0;
  const primary = {
    label: "primary",
    sessionId: "session-dup-1",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        subscriptions++;
        listeners.add(onEnd);
        return () => listeners.delete(onEnd);
      },
    }),
    deliverRound(event) {
      const snapshot = [...listeners];
      for (const listener of snapshot) {
        listener(event);
      }
      if (subscriptions > 2) {
        const newest = [...listeners].at(-1);
        if (newest) {
          newest(event);
          newest(event);
        }
      }
    },
  };
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-dup-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 1,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /replacement-1 listener was called more than once during its registration dispatch/i.test(
        p,
      ),
    ),
  );
  assert.equal(listeners.size, 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("catches synchronous replay during replacement subscription", async () => {
  const listeners = new Set();
  let count = 0;
  const primary = {
    label: "primary",
    sessionId: "session-replay-1",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        count++;
        listeners.add(onEnd);
        if (count === 3) {
          onEnd({ sessionId: "session-replay-1" });
        }
        return () => listeners.delete(onEnd);
      },
    }),
    deliverRound(event) {
      for (const listener of [...listeners]) {
        listener(event);
      }
    },
  };
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-replay-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 2,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /replacement-1 listener was called during subscription/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("catches cross-session leakage when two sessions share the same agent bus", async () => {
  const sharedListeners = new Set();
  const primary = createSyntheticSession({
    label: "primary",
    sessionId: "session-shared-1",
    sharedListeners,
  });
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-shared-2",
    sharedListeners,
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 2,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /secondary listener was called on primary/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) =>
      /continuing listener was called on secondary/i.test(p),
    ),
  );
  assert.equal(sharedListeners.size, 0);
});

test("handles primary teardown breaking secondary session", async () => {
  const primaryListeners = new Set();
  const secondaryListeners = new Set();
  const primary = {
    label: "primary",
    sessionId: "session-teardown-1",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        primaryListeners.add(onEnd);
        return () => {
          primaryListeners.delete(onEnd);
          secondaryListeners.clear();
        };
      },
    }),
    deliverRound(event) {
      for (const listener of [...primaryListeners]) listener(event);
    },
  };
  const secondary = {
    label: "secondary",
    sessionId: "session-teardown-2",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        secondaryListeners.add(onEnd);
        return () => secondaryListeners.delete(onEnd);
      },
    }),
    deliverRound(event) {
      for (const listener of [...secondaryListeners]) listener(event);
    },
  };

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 1,
  });

  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /secondary listener was not called exactly once on secondary round/i.test(
        p,
      ),
    ),
  );
  assert.equal(primaryListeners.size, 0);
  assert.equal(secondaryListeners.size, 0);
});

test("handles throwing unsubscribe and throwing deliverRound while cleaning up", async () => {
  const listeners = new Set();
  let index = 0;
  const primary = {
    label: "primary",
    sessionId: "session-throw-1",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        const current = ++index;
        listeners.add(onEnd);
        return () => {
          listeners.delete(onEnd);
          if (current === 1) throw new Error("unsubscribe boom");
        };
      },
    }),
    deliverRound(event) {
      for (const listener of [...listeners]) listener(event);
    },
  };
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-throw-2",
  });

  const unsubResult = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 1,
  });
  assert.equal(unsubResult.supported, true);
  assert.ok(
    unsubResult.problems.some((p) =>
      /replacement-0 unsubscribe threw an error/i.test(p),
    ),
  );
  assert.equal(listeners.size, 0);
  assert.equal(secondary.listenerCount(), 0);

  const throwingPrimary = createSyntheticSession({
    label: "primary",
    sessionId: "session-throw-3",
  });
  const throwingDeliverResult = await checkRoundListenersDuringDispatch({
    primary: {
      ...throwingPrimary,
      deliverRound() {
        throw new Error("deliver boom");
      },
    },
    secondary,
    replacements: 2,
  });
  assert.equal(throwingDeliverResult.supported, true);
  assert.deepEqual(throwingDeliverResult.problems, [
    "round listener dispatch check threw an error",
  ]);
  assert.equal(throwingPrimary.listenerCount(), 0);
  assert.equal(secondary.listenerCount(), 0);
});

test("reports non-function unsubscribe handles and invalid sessionIds", async () => {
  const listeners = new Set();
  let calls = 0;
  const primary = {
    label: "primary",
    sessionId: "session-bad-1",
    adapter: createSyntheticAdapter({
      supported: true,
      use(onEnd) {
        calls++;
        listeners.add(onEnd);
        if (calls === 1) return "not-a-function";
        return () => listeners.delete(onEnd);
      },
    }),
    deliverRound() {
      for (const listener of [...listeners]) {
        listener({ sessionId: "wrong-session" });
      }
    },
  };
  const secondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-bad-2",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 1,
  });
  assert.equal(result.supported, true);
  assert.ok(
    result.problems.some((p) =>
      /did not return an unsubscribe function for replacement-0/i.test(p),
    ),
  );
  assert.ok(
    result.problems.some((p) => /unexpected sessionId wrong-session/i.test(p)),
  );
  assert.equal(secondary.listenerCount(), 0);
});

test("handles unsupported rounds cleanly for primary and secondary sessions", async () => {
  const unsupportedPrimary = {
    label: "primary",
    sessionId: "session-unsup-1",
    adapter: createSyntheticAdapter({
      supported: false,
      reason: "host does not emit round events",
    }),
    deliverRound() {},
  };
  const supportedSecondary = createSyntheticSession({
    label: "secondary",
    sessionId: "session-unsup-2",
  });

  const primaryUnsupported = await checkRoundListenersDuringDispatch({
    primary: unsupportedPrimary,
    secondary: supportedSecondary,
  });
  assert.deepEqual(primaryUnsupported, {
    supported: false,
    reason: "host does not emit round events",
    problems: [],
    unsupported: [
      "primary: rounds unsupported (host does not emit round events)",
    ],
  });

  const blankReason = await checkRoundListenersDuringDispatch({
    primary: {
      ...unsupportedPrimary,
      adapter: createSyntheticAdapter({ supported: false, reason: "   " }),
    },
    secondary: supportedSecondary,
  });
  assert.equal(blankReason.supported, false);
  assert.ok(
    blankReason.problems.some((p) => /empty unsupported reason/i.test(p)),
  );

  const supportedPrimary = createSyntheticSession({
    label: "primary",
    sessionId: "session-unsup-3",
  });
  const secondaryUnsupported = await checkRoundListenersDuringDispatch({
    primary: supportedPrimary,
    secondary: {
      label: "secondary",
      sessionId: "session-unsup-4",
      adapter: createSyntheticAdapter({
        supported: false,
        reason: "secondary rounds disabled",
      }),
      deliverRound() {},
    },
  });
  assert.deepEqual(secondaryUnsupported, {
    supported: true,
    problems: [],
    unsupported: ["secondary: rounds unsupported (secondary rounds disabled)"],
    replacementsCompleted: 3,
  });
  assert.equal(supportedPrimary.listenerCount(), 0);
});

test("rejects malformed options, mismatched agents, duplicate ids, and bad replacement counts", async () => {
  assert.equal(
    (await checkRoundListenersDuringDispatch(null)).supported,
    false,
  );

  const primary = createSyntheticSession({
    label: "same",
    sessionId: "same-id",
    agent: "claude-code",
  });
  const secondary = createSyntheticSession({
    label: "same",
    sessionId: "same-id",
    agent: "codex",
  });

  const result = await checkRoundListenersDuringDispatch({
    primary,
    secondary,
    replacements: 0,
  });
  assert.equal(result.supported, true);
  assert.ok(result.problems.some((p) => /distinct labels/i.test(p)));
  assert.ok(result.problems.some((p) => /distinct sessionIds/i.test(p)));
  assert.ok(result.problems.some((p) => /different agents/i.test(p)));
  assert.ok(result.problems.some((p) => /positive safe integer/i.test(p)));
  assert.equal(primary.listenerCount(), 0);
  assert.equal(secondary.listenerCount(), 0);
});
