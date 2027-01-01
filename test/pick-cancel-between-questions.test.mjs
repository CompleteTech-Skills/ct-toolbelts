import test from "node:test";
import assert from "node:assert/strict";
import { pickItem } from "../packages/core/src/pick-item.ts";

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

function assertIndexFallback(result, expectedOrder) {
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
}

test("pre-cancelled call returns index fallback without calling prepare or model", async () => {
  const controller = new AbortController();
  controller.abort(new Error("secret-abort-reason"));

  let prepareCalls = 0;
  let modelCalls = 0;
  const model = {
    id: "fake-model",
    async ask() {
      modelCalls += 1;
      return ok([]);
    },
  };

  const inputOrder = [...baseOrder];
  const result = await pickItem({
    order: inputOrder,
    prepare: async () => {
      prepareCalls += 1;
      return {
        allowed: true,
        job: "Help with a task",
        options: baseOptions,
        ids: baseIds,
      };
    },
    model,
    signal: controller.signal,
  });
  inputOrder.pop();

  assert.equal(prepareCalls, 0);
  assert.equal(modelCalls, 0);
  assertIndexFallback(result, baseOrder);
  assert.equal(result.reason.includes("secret-abort-reason"), false);
});

test("cancellation during preparation skips model calls and returns index fallback", async () => {
  const controller = new AbortController();
  const prep = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
    async ask(request, signal) {
      calls.push({ request, signal });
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
  prep.resolve({
    allowed: true,
    job: "Help with a task",
    options: baseOptions,
    ids: baseIds,
  });

  const result = await pending;
  assert.equal(calls.length, 0);
  assertIndexFallback(result, baseOrder);
});

test("cancellation during preparation when prepare rejects does not leak error text", async () => {
  const controller = new AbortController();
  const prep = deferred();
  const model = {
    id: "fake-model",
    async ask() {
      throw new Error("should not be called");
    },
  };

  const pending = pickItem({
    order: baseOrder,
    prepare: () => prep.promise,
    model,
    signal: controller.signal,
  });

  controller.abort();
  prep.reject(new Error("SECRET-PREP-ERROR"));

  const result = await pending;
  assertIndexFallback(result, baseOrder);
  assert.equal(result.reason.includes("SECRET-PREP-ERROR"), false);
});

test("cancellation during first question ignores late item answer and does not ask fits", async () => {
  const controller = new AbortController();
  const firstReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
    async ask(request, signal) {
      calls.push({ request, signal });
      if (calls.length === 1) return firstReply.promise;
      throw new Error("second question must not start after cancellation");
    },
  };

  const pending = pickItem({
    order: baseOrder,
    prepare: allowedPrepare(),
    model,
    signal: controller.signal,
  });

  while (calls.length === 0) await Promise.resolve();
  controller.abort();
  firstReply.resolve(
    ok([
      { type: "amount", value: "one", confidence: 0.95 },
      { type: "best", option: "opt-1", confidence: 0.95 },
    ]),
  );

  const result = await pending;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal, controller.signal);
  assertIndexFallback(result, baseOrder);
});

test("cancellation during first question ignores late none answer", async () => {
  const controller = new AbortController();
  const firstReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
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

  while (calls.length === 0) await Promise.resolve();
  controller.abort();
  firstReply.resolve(
    ok([
      { type: "amount", value: "none", confidence: 0.95 },
      { type: "best", option: "opt-1", confidence: 0.95 },
    ]),
  );

  const result = await pending;
  assert.equal(calls.length, 1);
  assertIndexFallback(result, baseOrder);
});

test("cancellation during first question when reply rejects does not leak error text", async () => {
  const controller = new AbortController();
  const firstReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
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

  while (calls.length === 0) await Promise.resolve();
  controller.abort();
  firstReply.reject(new Error("SECRET-FIRST-ERROR"));

  const result = await pending;
  assert.equal(calls.length, 1);
  assertIndexFallback(result, baseOrder);
  assert.equal(result.reason.includes("SECRET-FIRST-ERROR"), false);
});

test("cancellation during fits question ignores late positive reply", async () => {
  const controller = new AbortController();
  const secondReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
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

  while (calls.length < 2) await Promise.resolve();
  controller.abort();
  secondReply.resolve(
    ok([{ type: "fits", option: "opt-1", fits: true, confidence: 0.95 }]),
  );

  const result = await pending;
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].request.questions, [
    { type: "fits", option: "opt-1" },
  ]);
  assertIndexFallback(result, baseOrder);
});

test("cancellation during fits question ignores late negative reply", async () => {
  const controller = new AbortController();
  const secondReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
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

  while (calls.length < 2) await Promise.resolve();
  controller.abort();
  secondReply.resolve(
    ok([{ type: "fits", option: "opt-1", fits: false, confidence: 0.95 }]),
  );

  const result = await pending;
  assert.equal(calls.length, 2);
  assertIndexFallback(result, baseOrder);
});

test("cancellation during fits question when reply rejects does not leak error text", async () => {
  const controller = new AbortController();
  const secondReply = deferred();
  const calls = [];
  const model = {
    id: "fake-model",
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

  while (calls.length < 2) await Promise.resolve();
  controller.abort();
  secondReply.reject(new Error("SECRET-SECOND-ERROR"));

  const result = await pending;
  assert.equal(calls.length, 2);
  assertIndexFallback(result, baseOrder);
  assert.equal(result.reason.includes("SECRET-SECOND-ERROR"), false);
});

test("separate concurrent search still completes when another search is cancelled", async () => {
  const cancelController = new AbortController();
  const activeController = new AbortController();

  const orderA = ["a-1", "a-2", "a-private"];
  const orderB = ["b-1", "b-2", "b-private"];

  const firstA = deferred();
  const firstB = deferred();
  const secondB = deferred();
  const callsA = [];
  const callsB = [];

  const modelA = {
    id: "fake-model-a",
    async ask(request, signal) {
      callsA.push({ request, signal });
      if (callsA.length === 1) return firstA.promise;
      throw new Error("cancelled search must not start second question");
    },
  };
  const modelB = {
    id: "fake-model-b",
    async ask(request, signal) {
      callsB.push({ request, signal });
      if (callsB.length === 1) return firstB.promise;
      return secondB.promise;
    },
  };

  const pendingA = pickItem({
    order: orderA,
    prepare: allowedPrepare({
      options: [{ id: "opt-a", kind: "skill", name: "Skill A" }],
      ids: new Map([["opt-a", "a-1"]]),
    }),
    model: modelA,
    signal: cancelController.signal,
  });

  const pendingB = pickItem({
    order: orderB,
    prepare: allowedPrepare({
      options: [{ id: "opt-b", kind: "belt", name: "Belt B" }],
      ids: new Map([["opt-b", "b-2"]]),
    }),
    model: modelB,
    signal: activeController.signal,
  });

  while (callsA.length === 0 || callsB.length === 0) {
    await Promise.resolve();
  }

  cancelController.abort();
  firstA.resolve(
    ok([
      { type: "amount", value: "one", confidence: 0.9 },
      { type: "best", option: "opt-a", confidence: 0.9 },
    ]),
  );

  firstB.resolve(
    ok([
      { type: "amount", value: "several", confidence: 0.8 },
      { type: "best", option: "opt-b", confidence: 0.7 },
    ]),
  );
  while (callsB.length < 2) await Promise.resolve();
  secondB.resolve(
    ok([{ type: "fits", option: "opt-b", fits: true, confidence: 0.75 }]),
  );

  const [resultA, resultB] = await Promise.all([pendingA, pendingB]);

  assert.equal(callsA.length, 1);
  assertIndexFallback(resultA, orderA);

  assert.equal(callsB.length, 2);
  assert.deepEqual(resultB.pick, { kind: "item", id: "b-2" });
  assert.equal(resultB.confidence, 0.7);
  assert.equal(resultB.basis, "model");
  assert.deepEqual(resultB.order, orderB);
});

test("uncancelled search with active signal keeps confidence thresholds unchanged", async () => {
  const controller = new AbortController();
  const model = {
    id: "fake-model",
    async ask(request) {
      if (request.questions.length === 2) {
        return ok([
          { type: "amount", value: "one", confidence: 0.6 },
          { type: "best", option: "opt-1", confidence: 0.6 },
        ]);
      }
      return ok([
        { type: "fits", option: "opt-1", fits: true, confidence: 0.6 },
      ]);
    },
  };

  const atThreshold = await pickItem({
    order: baseOrder,
    prepare: allowedPrepare(),
    model,
    minConfidence: 0.6,
    signal: controller.signal,
  });
  assert.deepEqual(atThreshold.pick, { kind: "item", id: "real-1" });
  assert.equal(atThreshold.confidence, 0.6);
  assert.equal(atThreshold.basis, "model");

  const belowThreshold = await pickItem({
    order: baseOrder,
    prepare: allowedPrepare(),
    model,
    minConfidence: 0.61,
    signal: controller.signal,
  });
  assertIndexFallback(belowThreshold, baseOrder);
});
