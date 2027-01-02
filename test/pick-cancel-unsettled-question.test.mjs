import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import {
  DEFAULT_MIN_CONFIDENCE,
  pickItem,
} from "../packages/core/src/pick-item.ts";

const baseOptions = [
  { id: "opt-1", kind: "skill", name: "Skill One", description: "First skill" },
  { id: "opt-2", kind: "belt", name: "Belt Two", description: "Second belt" },
  { id: "opt-3", kind: "tool", name: "Tool Three", description: "Third tool" },
];
const baseOrder = ["real-1", "real-2", "real-3", "private-4"];
const baseIds = new Map([
  ["opt-1", "real-1"],
  ["opt-2", "real-2"],
  ["opt-3", "real-3"],
]);
const CANCELLED_REASON = "Decision model search was cancelled.";

function allowedPrepare(overrides = {}) {
  return async () => ({
    allowed: true,
    job: "Help with a task",
    options: baseOptions,
    ids: baseIds,
    ...overrides,
  });
}

function ok(answers) {
  return {
    ok: true,
    answers,
    usage: { inputTokens: 10, estimatedCostUsd: null },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function trackAbortListeners(signal) {
  const originalAdd = signal.addEventListener.bind(signal);
  const originalRemove = signal.removeEventListener.bind(signal);
  const activeListeners = new Set();
  const stats = {
    added: 0,
    removed: 0,
    maxActive: 0,
    get active() {
      return activeListeners.size;
    },
  };

  signal.addEventListener = (type, listener, options) => {
    if (type === "abort") {
      stats.added += 1;
      activeListeners.add(listener);
      if (activeListeners.size > stats.maxActive) {
        stats.maxActive = activeListeners.size;
      }
    }
    return originalAdd(type, listener, options);
  };

  signal.removeEventListener = (type, listener, options) => {
    if (type === "abort") {
      stats.removed += 1;
      activeListeners.delete(listener);
    }
    return originalRemove(type, listener, options);
  };

  return stats;
}

function assertNoAbortListeners(signal, tracker) {
  assert.equal(getEventListeners(signal, "abort").length, 0);
  if (tracker) {
    assert.equal(tracker.active, 0);
    assert.equal(tracker.removed, tracker.added);
  }
}

function assertIndexFallback(result, expectedOrder, expectedReason) {
  assert.deepEqual(Object.keys(result).sort(), [
    "basis",
    "confidence",
    "order",
    "pick",
    "reason",
  ]);
  assert.equal(result.basis, "index");
  assert.equal(result.pick, null);
  assert.equal(result.confidence, null);
  assert.deepEqual(result.order, expectedOrder);
  assert.equal(typeof result.reason, "string");
  assert.ok(result.reason.length > 0);
  if (expectedReason !== undefined) {
    assert.equal(result.reason, expectedReason);
  }
  for (const forbidden of ["approved", "approval", "trust", "scan", "load"]) {
    assert.equal(forbidden in result, false);
  }
}

async function flushTurns() {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setImmediate(resolve));
  await Promise.resolve();
}

async function waitForCondition(predicate, label) {
  for (let i = 0; i < 20 && !predicate(); i += 1) {
    await Promise.resolve();
  }
  if (!predicate()) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(predicate(), true, label);
}

async function settlePromptlyWhileUnresolved(pending, label) {
  let settled = false;
  let value;
  let failure;
  let rejected = false;
  pending.then(
    (result) => {
      settled = true;
      value = result;
    },
    (err) => {
      settled = true;
      rejected = true;
      failure = err;
    },
  );

  for (let i = 0; i < 16 && !settled; i += 1) {
    await Promise.resolve();
  }
  if (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(
    settled,
    true,
    `${label}: expected fallback before controlled promise settled`,
  );
  if (rejected) throw failure;
  return value;
}

async function captureUnhandledRejections(fn) {
  const unhandled = [];
  const onUnhandled = (reason) => {
    unhandled.push(reason);
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    await fn();
    await flushTurns();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
}

test("cancellation during unsettled preparation returns fallback before prepare settles", async (t) => {
  await t.test("ignores late resolution and never calls model", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const prep = deferred();
      const inputOrder = [...baseOrder];
      let modelCalls = 0;
      const model = {
        id: "in-memory-model",
        async ask() {
          modelCalls += 1;
          return ok([]);
        },
      };

      const pending = pickItem({
        order: inputOrder,
        prepare: () => prep.promise,
        model,
        signal: controller.signal,
      });

      assert.equal(tracker.active, 1);
      inputOrder.pop();
      controller.abort(new Error("SECRET-PREP-ABORT-REASON"));

      const result = await settlePromptlyWhileUnresolved(
        pending,
        "prepare late resolution",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(result.reason.includes("SECRET-PREP-ABORT-REASON"), false);
      assert.equal(modelCalls, 0);
      assertNoAbortListeners(controller.signal, tracker);

      // Settle prepare only after caller already received the fallback.
      prep.resolve({
        allowed: true,
        job: "Help with a task",
        options: baseOptions,
        ids: baseIds,
      });
      await flushTurns();
      assert.equal(modelCalls, 0);
      assertNoAbortListeners(controller.signal, tracker);
    });
  });

  await t.test(
    "ignores late rejection without unhandledRejection",
    async () => {
      await captureUnhandledRejections(async () => {
        const controller = new AbortController();
        const tracker = trackAbortListeners(controller.signal);
        const prep = deferred();
        let modelCalls = 0;
        const model = {
          id: "in-memory-model",
          async ask() {
            modelCalls += 1;
            return ok([]);
          },
        };

        const pending = pickItem({
          order: baseOrder,
          prepare: () => prep.promise,
          model,
          signal: controller.signal,
        });

        controller.abort();
        const result = await settlePromptlyWhileUnresolved(
          pending,
          "prepare late rejection",
        );
        assertIndexFallback(result, baseOrder, CANCELLED_REASON);
        assert.equal(modelCalls, 0);
        assertNoAbortListeners(controller.signal, tracker);

        prep.reject(new Error("SECRET-LATE-PREP-REJECTION"));
        await flushTurns();
        assert.equal(modelCalls, 0);
        assert.equal(
          result.reason.includes("SECRET-LATE-PREP-REJECTION"),
          false,
        );
      });
    },
  );

  await t.test("returns fallback even when prepare never settles", async () => {
    const controller = new AbortController();
    const tracker = trackAbortListeners(controller.signal);
    let modelCalls = 0;
    const model = {
      id: "in-memory-model",
      async ask() {
        modelCalls += 1;
        return ok([]);
      },
    };

    const pending = pickItem({
      order: baseOrder,
      prepare: () => new Promise(() => {}),
      model,
      signal: controller.signal,
    });

    controller.abort();
    const result = await settlePromptlyWhileUnresolved(
      pending,
      "prepare never settles",
    );
    assertIndexFallback(result, baseOrder, CANCELLED_REASON);
    assert.equal(modelCalls, 0);
    assertNoAbortListeners(controller.signal, tracker);
  });
});

test("cancellation during unsettled first question returns fallback without asking fits", async (t) => {
  await t.test(
    "ignores late high-confidence answer and does not ask fits",
    async () => {
      await captureUnhandledRejections(async () => {
        const controller = new AbortController();
        const tracker = trackAbortListeners(controller.signal);
        const firstReply = deferred();
        const calls = [];
        const model = {
          id: "in-memory-model",
          async ask(request, signal) {
            calls.push({ request, signal });
            if (calls.length === 1) return firstReply.promise;
            throw new Error("second question must not start");
          },
        };

        const pending = pickItem({
          order: baseOrder,
          prepare: allowedPrepare(),
          model,
          signal: controller.signal,
        });

        await waitForCondition(
          () => calls.length === 1,
          "first model call should start",
        );
        assert.equal(tracker.active, 1);
        assert.equal(tracker.maxActive, 1);
        assert.equal(calls[0].signal, controller.signal);

        controller.abort(new Error("SECRET-FIRST-ABORT"));
        const result = await settlePromptlyWhileUnresolved(
          pending,
          "first question late resolution",
        );
        assertIndexFallback(result, baseOrder, CANCELLED_REASON);
        assert.equal(result.reason.includes("SECRET-FIRST-ABORT"), false);
        assert.equal(calls.length, 1);
        assertNoAbortListeners(controller.signal, tracker);

        firstReply.resolve(
          ok([
            { type: "amount", value: "one", confidence: 0.99 },
            { type: "best", option: "opt-1", confidence: 0.99 },
          ]),
        );
        await flushTurns();
        assert.equal(calls.length, 1);
        assertNoAbortListeners(controller.signal, tracker);
      });
    },
  );

  await t.test("ignores late none answer", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const firstReply = deferred();
      const calls = [];
      const model = {
        id: "in-memory-model",
        async ask(request, signal) {
          calls.push({ request, signal });
          return firstReply.promise;
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      await waitForCondition(
        () => calls.length === 1,
        "first model call should start",
      );
      controller.abort();
      const result = await settlePromptlyWhileUnresolved(
        pending,
        "first question late none",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assertNoAbortListeners(controller.signal, tracker);

      firstReply.resolve(
        ok([
          { type: "amount", value: "none", confidence: 0.95 },
          { type: "best", option: "opt-1", confidence: 0.95 },
        ]),
      );
      await flushTurns();
      assert.equal(calls.length, 1);
    });
  });

  await t.test(
    "ignores late rejection without unhandledRejection",
    async () => {
      await captureUnhandledRejections(async () => {
        const controller = new AbortController();
        const tracker = trackAbortListeners(controller.signal);
        const firstReply = deferred();
        const calls = [];
        const model = {
          id: "in-memory-model",
          async ask(request, signal) {
            calls.push({ request, signal });
            return firstReply.promise;
          },
        };

        const pending = pickItem({
          order: baseOrder,
          prepare: allowedPrepare(),
          model,
          signal: controller.signal,
        });

        await waitForCondition(
          () => calls.length === 1,
          "first model call should start",
        );
        controller.abort();
        const result = await settlePromptlyWhileUnresolved(
          pending,
          "first question late rejection",
        );
        assertIndexFallback(result, baseOrder, CANCELLED_REASON);
        assertNoAbortListeners(controller.signal, tracker);

        firstReply.reject(new Error("SECRET-LATE-FIRST-REJECTION"));
        await flushTurns();
        assert.equal(calls.length, 1);
        assert.equal(
          result.reason.includes("SECRET-LATE-FIRST-REJECTION"),
          false,
        );
      });
    },
  );

  await t.test(
    "returns fallback even when first question never settles",
    async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      let calls = 0;
      const model = {
        id: "in-memory-model",
        ask() {
          calls += 1;
          return new Promise(() => {});
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      await waitForCondition(
        () => calls === 1,
        "first model call should start",
      );
      controller.abort();
      const result = await settlePromptlyWhileUnresolved(
        pending,
        "first question never settles",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(calls, 1);
      assertNoAbortListeners(controller.signal, tracker);
    },
  );
});

test("cancellation during unsettled fits question returns fallback promptly", async (t) => {
  await t.test("ignores late positive fits answer", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const secondReply = deferred();
      const calls = [];
      const model = {
        id: "in-memory-model",
        async ask(request, signal) {
          calls.push({ request, signal });
          if (calls.length === 1) {
            return ok([
              { type: "amount", value: "one", confidence: 0.9 },
              { type: "best", option: "opt-1", confidence: 0.85 },
            ]);
          }
          return secondReply.promise;
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      await waitForCondition(
        () => calls.length === 2,
        "second model call should start",
      );
      assert.equal(tracker.active, 1);
      assert.equal(tracker.maxActive, 1);
      assert.deepEqual(calls[1].request.questions, [
        { type: "fits", option: "opt-1" },
      ]);

      controller.abort(new Error("SECRET-SECOND-ABORT"));
      const result = await settlePromptlyWhileUnresolved(
        pending,
        "fits question late positive",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(result.reason.includes("SECRET-SECOND-ABORT"), false);
      assertNoAbortListeners(controller.signal, tracker);

      secondReply.resolve(
        ok([{ type: "fits", option: "opt-1", fits: true, confidence: 0.99 }]),
      );
      await flushTurns();
      assert.equal(calls.length, 2);
      assertNoAbortListeners(controller.signal, tracker);
    });
  });

  await t.test("ignores late negative fits answer", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const secondReply = deferred();
      const calls = [];
      const model = {
        id: "in-memory-model",
        async ask(request, signal) {
          calls.push({ request, signal });
          if (calls.length === 1) {
            return ok([
              { type: "amount", value: "several", confidence: 0.8 },
              { type: "best", option: "opt-2", confidence: 0.75 },
            ]);
          }
          return secondReply.promise;
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      await waitForCondition(
        () => calls.length === 2,
        "second model call should start",
      );
      controller.abort();
      const result = await settlePromptlyWhileUnresolved(
        pending,
        "fits question late negative",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assertNoAbortListeners(controller.signal, tracker);

      secondReply.resolve(
        ok([{ type: "fits", option: "opt-2", fits: false, confidence: 0.95 }]),
      );
      await flushTurns();
      assert.equal(calls.length, 2);
    });
  });

  await t.test(
    "ignores late fits rejection without unhandledRejection",
    async () => {
      await captureUnhandledRejections(async () => {
        const controller = new AbortController();
        const tracker = trackAbortListeners(controller.signal);
        const secondReply = deferred();
        const calls = [];
        const model = {
          id: "in-memory-model",
          async ask(request, signal) {
            calls.push({ request, signal });
            if (calls.length === 1) {
              return ok([
                { type: "amount", value: "one", confidence: 0.9 },
                { type: "best", option: "opt-1", confidence: 0.85 },
              ]);
            }
            return secondReply.promise;
          },
        };

        const pending = pickItem({
          order: baseOrder,
          prepare: allowedPrepare(),
          model,
          signal: controller.signal,
        });

        await waitForCondition(
          () => calls.length === 2,
          "second model call should start",
        );
        controller.abort();
        const result = await settlePromptlyWhileUnresolved(
          pending,
          "fits question late rejection",
        );
        assertIndexFallback(result, baseOrder, CANCELLED_REASON);
        assertNoAbortListeners(controller.signal, tracker);

        secondReply.reject(new Error("SECRET-LATE-SECOND-REJECTION"));
        await flushTurns();
        assert.equal(calls.length, 2);
        assert.equal(
          result.reason.includes("SECRET-LATE-SECOND-REJECTION"),
          false,
        );
      });
    },
  );

  await t.test(
    "returns fallback even when fits question never settles",
    async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      let calls = 0;
      const model = {
        id: "in-memory-model",
        ask() {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(
              ok([
                { type: "amount", value: "one", confidence: 0.9 },
                { type: "best", option: "opt-1", confidence: 0.9 },
              ]),
            );
          }
          return new Promise(() => {});
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      await waitForCondition(
        () => calls === 2,
        "second model call should start",
      );
      controller.abort();
      const result = await settlePromptlyWhileUnresolved(
        pending,
        "fits question never settles",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(calls, 2);
      assertNoAbortListeners(controller.signal, tracker);
    },
  );
});

test("synchronous abort inside stage start returns fallback promptly and absorbs late rejection", async (t) => {
  await t.test("during prepare start", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const late = deferred();
      let modelCalls = 0;
      const model = {
        id: "in-memory-model",
        async ask() {
          modelCalls += 1;
          return ok([]);
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: () => {
          controller.abort();
          return late.promise;
        },
        model,
        signal: controller.signal,
      });

      const result = await settlePromptlyWhileUnresolved(
        pending,
        "sync abort during prepare",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(modelCalls, 0);
      assertNoAbortListeners(controller.signal, tracker);

      late.reject(new Error("SECRET-SYNC-ABORT-PREP"));
      await flushTurns();
      assert.equal(modelCalls, 0);
    });
  });

  await t.test("during first question start", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const late = deferred();
      let calls = 0;
      const model = {
        id: "in-memory-model",
        ask() {
          calls += 1;
          controller.abort();
          return late.promise;
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      const result = await settlePromptlyWhileUnresolved(
        pending,
        "sync abort during first ask",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(calls, 1);
      assertNoAbortListeners(controller.signal, tracker);

      late.reject(new Error("SECRET-SYNC-ABORT-FIRST"));
      await flushTurns();
      assert.equal(calls, 1);
    });
  });

  await t.test("during fits question start", async () => {
    await captureUnhandledRejections(async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const late = deferred();
      let calls = 0;
      const model = {
        id: "in-memory-model",
        ask() {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(
              ok([
                { type: "amount", value: "one", confidence: 0.9 },
                { type: "best", option: "opt-1", confidence: 0.9 },
              ]),
            );
          }
          controller.abort();
          return late.promise;
        },
      };

      const pending = pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      const result = await settlePromptlyWhileUnresolved(
        pending,
        "sync abort during fits ask",
      );
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(calls, 2);
      assertNoAbortListeners(controller.signal, tracker);

      late.reject(new Error("SECRET-SYNC-ABORT-FITS"));
      await flushTurns();
      assert.equal(calls, 2);
    });
  });
});

test("normal completion and non-cancel fallbacks clean up listeners and preserve thresholds", async (t) => {
  await t.test(
    "normal item pick cleans up listeners across all stages",
    async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      const calls = [];
      const model = {
        id: "in-memory-model",
        async ask(request, signal) {
          calls.push({ request, signal });
          if (calls.length === 1) {
            return ok([
              { type: "amount", value: "one", confidence: 0.85 },
              {
                type: "best",
                option: "opt-1",
                confidence: DEFAULT_MIN_CONFIDENCE,
              },
            ]);
          }
          return ok([
            {
              type: "fits",
              option: "opt-1",
              fits: true,
              confidence: 0.9,
            },
          ]);
        },
      };

      const result = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      assert.equal(calls.length, 2);
      assert.equal(result.basis, "model");
      assert.deepEqual(result.pick, { kind: "item", id: "real-1" });
      assert.equal(result.confidence, DEFAULT_MIN_CONFIDENCE);
      assert.deepEqual(result.order, baseOrder);
      assert.equal(tracker.maxActive, 1);
      assertNoAbortListeners(controller.signal, tracker);

      // Aborting after completion has no effect and leaves no listeners.
      controller.abort();
      assertNoAbortListeners(controller.signal, tracker);
    },
  );

  await t.test(
    "normal neither and low-confidence fallbacks clean up listeners",
    async () => {
      const noneController = new AbortController();
      const noneTracker = trackAbortListeners(noneController.signal);
      const noneModel = {
        id: "in-memory-model",
        async ask() {
          return ok([
            { type: "amount", value: "none", confidence: 0.8 },
            { type: "best", option: "opt-1", confidence: 0.2 },
          ]);
        },
      };
      const noneResult = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model: noneModel,
        signal: noneController.signal,
      });
      assert.equal(noneResult.basis, "model");
      assert.deepEqual(noneResult.pick, { kind: "neither" });
      assert.equal(noneResult.confidence, 0.8);
      assertNoAbortListeners(noneController.signal, noneTracker);

      const lowController = new AbortController();
      const lowTracker = trackAbortListeners(lowController.signal);
      const lowModel = {
        id: "in-memory-model",
        async ask(request) {
          if (request.questions.length === 2) {
            return ok([
              { type: "amount", value: "one", confidence: 0.8 },
              { type: "best", option: "opt-1", confidence: 0.8 },
            ]);
          }
          return ok([
            {
              type: "fits",
              option: "opt-1",
              fits: true,
              confidence: DEFAULT_MIN_CONFIDENCE - 0.01,
            },
          ]);
        },
      };
      const lowResult = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model: lowModel,
        signal: lowController.signal,
      });
      assertIndexFallback(
        lowResult,
        baseOrder,
        "Decision model confidence was below the minimum.",
      );
      assertNoAbortListeners(lowController.signal, lowTracker);

      const deniedController = new AbortController();
      const deniedTracker = trackAbortListeners(deniedController.signal);
      let deniedModelCalls = 0;
      const deniedResult = await pickItem({
        order: baseOrder,
        prepare: async () => ({ allowed: false, reason: "SECRET-DENY" }),
        model: {
          id: "in-memory-model",
          async ask() {
            deniedModelCalls += 1;
            return ok([]);
          },
        },
        signal: deniedController.signal,
      });
      assert.equal(deniedModelCalls, 0);
      assertIndexFallback(
        deniedResult,
        baseOrder,
        "Decision model use was not allowed.",
      );
      assert.equal(deniedResult.reason.includes("SECRET-DENY"), false);
      assertNoAbortListeners(deniedController.signal, deniedTracker);
    },
  );

  await t.test(
    "asynchronous rejections in each stage fall back and clean up listeners",
    async () => {
      const prepCtrl = new AbortController();
      const prepTracker = trackAbortListeners(prepCtrl.signal);
      const prepResult = await pickItem({
        order: baseOrder,
        prepare: async () => {
          throw new Error("SECRET-ASYNC-PREP");
        },
        model: {
          id: "in-memory-model",
          async ask() {
            throw new Error("should not be called");
          },
        },
        signal: prepCtrl.signal,
      });
      assertIndexFallback(
        prepResult,
        baseOrder,
        "Could not prepare options for the decision model.",
      );
      assert.equal(prepResult.reason.includes("SECRET-ASYNC-PREP"), false);
      assertNoAbortListeners(prepCtrl.signal, prepTracker);

      const firstCtrl = new AbortController();
      const firstTracker = trackAbortListeners(firstCtrl.signal);
      const firstResult = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model: {
          id: "in-memory-model",
          async ask() {
            throw new Error("SECRET-ASYNC-FIRST");
          },
        },
        signal: firstCtrl.signal,
      });
      assertIndexFallback(
        firstResult,
        baseOrder,
        "Decision model request failed.",
      );
      assert.equal(firstResult.reason.includes("SECRET-ASYNC-FIRST"), false);
      assertNoAbortListeners(firstCtrl.signal, firstTracker);

      const secondCtrl = new AbortController();
      const secondTracker = trackAbortListeners(secondCtrl.signal);
      let calls = 0;
      const secondResult = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model: {
          id: "in-memory-model",
          async ask() {
            calls += 1;
            if (calls === 1) {
              return ok([
                { type: "amount", value: "one", confidence: 0.9 },
                { type: "best", option: "opt-1", confidence: 0.9 },
              ]);
            }
            throw new Error("SECRET-ASYNC-SECOND");
          },
        },
        signal: secondCtrl.signal,
      });
      assert.equal(calls, 2);
      assertIndexFallback(
        secondResult,
        baseOrder,
        "Decision model request failed.",
      );
      assert.equal(secondResult.reason.includes("SECRET-ASYNC-SECOND"), false);
      assertNoAbortListeners(secondCtrl.signal, secondTracker);
    },
  );
});

test("synchronous failure in each stage falls back cleanly without leaking listeners or error text", async (t) => {
  await t.test("synchronous throw in prepare", async () => {
    const controller = new AbortController();
    const tracker = trackAbortListeners(controller.signal);
    let modelCalls = 0;
    const model = {
      id: "in-memory-model",
      async ask() {
        modelCalls += 1;
        return ok([]);
      },
    };

    const result = await pickItem({
      order: baseOrder,
      prepare: () => {
        throw new Error("SECRET-SYNC-PREP-THROW");
      },
      model,
      signal: controller.signal,
    });

    assert.equal(modelCalls, 0);
    assertIndexFallback(
      result,
      baseOrder,
      "Could not prepare options for the decision model.",
    );
    assert.equal(result.reason.includes("SECRET-SYNC-PREP-THROW"), false);
    assert.equal(tracker.added, 0);
    assertNoAbortListeners(controller.signal, tracker);
  });

  await t.test("synchronous throw in first question", async () => {
    const controller = new AbortController();
    const tracker = trackAbortListeners(controller.signal);
    let calls = 0;
    const model = {
      id: "in-memory-model",
      ask() {
        calls += 1;
        throw new Error("SECRET-SYNC-FIRST-THROW");
      },
    };

    const result = await pickItem({
      order: baseOrder,
      prepare: allowedPrepare(),
      model,
      signal: controller.signal,
    });

    assert.equal(calls, 1);
    assertIndexFallback(result, baseOrder, "Decision model request failed.");
    assert.equal(result.reason.includes("SECRET-SYNC-FIRST-THROW"), false);
    assertNoAbortListeners(controller.signal, tracker);
  });

  await t.test("synchronous throw in fits question", async () => {
    const controller = new AbortController();
    const tracker = trackAbortListeners(controller.signal);
    let calls = 0;
    const model = {
      id: "in-memory-model",
      ask() {
        calls += 1;
        if (calls === 1) {
          return Promise.resolve(
            ok([
              { type: "amount", value: "one", confidence: 0.9 },
              { type: "best", option: "opt-1", confidence: 0.9 },
            ]),
          );
        }
        throw new Error("SECRET-SYNC-SECOND-THROW");
      },
    };

    const result = await pickItem({
      order: baseOrder,
      prepare: allowedPrepare(),
      model,
      signal: controller.signal,
    });

    assert.equal(calls, 2);
    assertIndexFallback(result, baseOrder, "Decision model request failed.");
    assert.equal(result.reason.includes("SECRET-SYNC-SECOND-THROW"), false);
    assertNoAbortListeners(controller.signal, tracker);
  });

  await t.test(
    "synchronous abort followed by synchronous throw reports cancellation",
    async () => {
      const controller = new AbortController();
      const tracker = trackAbortListeners(controller.signal);
      let calls = 0;
      const model = {
        id: "in-memory-model",
        ask() {
          calls += 1;
          controller.abort();
          throw new Error("SECRET-ABORT-AND-THROW");
        },
      };

      const result = await pickItem({
        order: baseOrder,
        prepare: allowedPrepare(),
        model,
        signal: controller.signal,
      });

      assert.equal(calls, 1);
      assertIndexFallback(result, baseOrder, CANCELLED_REASON);
      assert.equal(result.reason.includes("SECRET-ABORT-AND-THROW"), false);
      assertNoAbortListeners(controller.signal, tracker);
    },
  );
});

test("concurrent independent searches stay isolated when unsettled searches are cancelled", async (t) => {
  await t.test(
    "cancelling unsettled prepare, first, and fits searches does not affect active search",
    async () => {
      await captureUnhandledRejections(async () => {
        const ctrlPrep = new AbortController();
        const ctrlFirst = new AbortController();
        const ctrlFits = new AbortController();
        const ctrlActive = new AbortController();

        const trackPrep = trackAbortListeners(ctrlPrep.signal);
        const trackFirst = trackAbortListeners(ctrlFirst.signal);
        const trackFits = trackAbortListeners(ctrlFits.signal);
        const trackActive = trackAbortListeners(ctrlActive.signal);

        const orderPrep = ["prep-1", "prep-2", "prep-private"];
        const orderFirst = ["first-1", "first-2", "first-private"];
        const orderFits = ["fits-1", "fits-2", "fits-private"];
        const orderActive = ["active-1", "active-2", "active-private"];

        const prepGate = deferred();
        const firstGate = deferred();
        const fitsGate = deferred();
        const activeFirstGate = deferred();
        const activeFitsGate = deferred();

        let prepModelCalls = 0;
        let firstModelCalls = 0;
        let fitsModelCalls = 0;
        let activeModelCalls = 0;

        const pendingPrep = pickItem({
          order: orderPrep,
          prepare: () => prepGate.promise,
          model: {
            id: "model-prep",
            async ask() {
              prepModelCalls += 1;
              return ok([]);
            },
          },
          signal: ctrlPrep.signal,
        });

        const pendingFirst = pickItem({
          order: orderFirst,
          prepare: allowedPrepare({
            options: [{ id: "opt-f", kind: "skill", name: "First Skill" }],
            ids: new Map([["opt-f", "first-1"]]),
          }),
          model: {
            id: "model-first",
            async ask() {
              firstModelCalls += 1;
              if (firstModelCalls === 1) return firstGate.promise;
              throw new Error("cancelled first search must not ask fits");
            },
          },
          signal: ctrlFirst.signal,
        });

        const pendingFits = pickItem({
          order: orderFits,
          prepare: allowedPrepare({
            options: [{ id: "opt-s", kind: "skill", name: "Fits Skill" }],
            ids: new Map([["opt-s", "fits-1"]]),
          }),
          model: {
            id: "model-fits",
            async ask() {
              fitsModelCalls += 1;
              if (fitsModelCalls === 1) {
                return ok([
                  { type: "amount", value: "one", confidence: 0.9 },
                  { type: "best", option: "opt-s", confidence: 0.9 },
                ]);
              }
              return fitsGate.promise;
            },
          },
          signal: ctrlFits.signal,
        });

        const pendingActive = pickItem({
          order: orderActive,
          prepare: allowedPrepare({
            options: [{ id: "opt-a", kind: "belt", name: "Active Belt" }],
            ids: new Map([["opt-a", "active-2"]]),
          }),
          model: {
            id: "model-active",
            async ask() {
              activeModelCalls += 1;
              if (activeModelCalls === 1) return activeFirstGate.promise;
              return activeFitsGate.promise;
            },
          },
          signal: ctrlActive.signal,
        });

        await waitForCondition(
          () =>
            firstModelCalls === 1 &&
            fitsModelCalls === 2 &&
            activeModelCalls === 1,
          "all concurrent searches should reach their target stages",
        );

        ctrlPrep.abort();
        ctrlFirst.abort();
        ctrlFits.abort();

        const [resPrep, resFirst, resFits] = await Promise.all([
          settlePromptlyWhileUnresolved(pendingPrep, "concurrent prepare"),
          settlePromptlyWhileUnresolved(pendingFirst, "concurrent first"),
          settlePromptlyWhileUnresolved(pendingFits, "concurrent fits"),
        ]);

        assertIndexFallback(resPrep, orderPrep, CANCELLED_REASON);
        assertIndexFallback(resFirst, orderFirst, CANCELLED_REASON);
        assertIndexFallback(resFits, orderFits, CANCELLED_REASON);
        assertNoAbortListeners(ctrlPrep.signal, trackPrep);
        assertNoAbortListeners(ctrlFirst.signal, trackFirst);
        assertNoAbortListeners(ctrlFits.signal, trackFits);

        // Late settlements of cancelled searches happen before active search completes.
        prepGate.reject(new Error("SECRET-CONCURRENT-PREP-LATE"));
        firstGate.resolve(
          ok([
            { type: "amount", value: "one", confidence: 0.95 },
            { type: "best", option: "opt-f", confidence: 0.95 },
          ]),
        );
        fitsGate.resolve(
          ok([{ type: "fits", option: "opt-s", fits: true, confidence: 0.95 }]),
        );
        await flushTurns();

        assert.equal(prepModelCalls, 0);
        assert.equal(firstModelCalls, 1);
        assert.equal(fitsModelCalls, 2);

        // Active search finishes normally.
        activeFirstGate.resolve(
          ok([
            { type: "amount", value: "several", confidence: 0.85 },
            { type: "best", option: "opt-a", confidence: 0.72 },
          ]),
        );
        await waitForCondition(
          () => activeModelCalls === 2,
          "active search should ask fits",
        );
        activeFitsGate.resolve(
          ok([{ type: "fits", option: "opt-a", fits: true, confidence: 0.78 }]),
        );

        const resActive = await pendingActive;
        assert.equal(activeModelCalls, 2);
        assert.equal(resActive.basis, "model");
        assert.deepEqual(resActive.pick, { kind: "item", id: "active-2" });
        assert.equal(resActive.confidence, 0.72);
        assert.deepEqual(resActive.order, orderActive);
        assertNoAbortListeners(ctrlActive.signal, trackActive);
      });
    },
  );

  await t.test(
    "shared AbortController cancels multiple unsettled searches and removes all listeners",
    async () => {
      const shared = new AbortController();
      const tracker = trackAbortListeners(shared.signal);
      const orderOne = ["shared-a1", "shared-a2"];
      const orderTwo = ["shared-b1", "shared-b2"];
      let callsTwo = 0;

      const pendingOne = pickItem({
        order: orderOne,
        prepare: () => new Promise(() => {}),
        model: {
          id: "shared-model-1",
          ask: () => new Promise(() => {}),
        },
        signal: shared.signal,
      });

      const pendingTwo = pickItem({
        order: orderTwo,
        prepare: allowedPrepare({
          options: [{ id: "opt-b", kind: "skill", name: "Skill B" }],
          ids: new Map([["opt-b", "shared-b1"]]),
        }),
        model: {
          id: "shared-model-2",
          ask() {
            callsTwo += 1;
            return new Promise(() => {});
          },
        },
        signal: shared.signal,
      });

      await waitForCondition(
        () => callsTwo === 1,
        "second shared search should reach first question",
      );
      assert.equal(tracker.active, 2);

      shared.abort();
      const [resOne, resTwo] = await Promise.all([
        settlePromptlyWhileUnresolved(pendingOne, "shared cancel 1"),
        settlePromptlyWhileUnresolved(pendingTwo, "shared cancel 2"),
      ]);

      assertIndexFallback(resOne, orderOne, CANCELLED_REASON);
      assertIndexFallback(resTwo, orderTwo, CANCELLED_REASON);
      assert.equal(callsTwo, 1);
      assertNoAbortListeners(shared.signal, tracker);
    },
  );
});
