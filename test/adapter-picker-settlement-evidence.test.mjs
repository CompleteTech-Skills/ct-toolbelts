import assert from "node:assert/strict";
import test from "node:test";
import {
  checkPickerOutcomes,
  createDeferred,
  createFakePickerOpener,
} from "../packages/adapters/src/adapter-picker-outcomes.ts";

const unsupported = { supported: false, reason: "not available in this agent" };

function makeAdapter(openPicker) {
  return {
    agent: "claude-code",
    openPicker,
    contextSize: unsupported,
    rounds: unsupported,
    pinning: unsupported,
    reload: unsupported,
    presence: unsupported,
  };
}

const THREE_DESTINATIONS = [
  "http://127.0.0.1:5101/first",
  "http://127.0.0.1:5102/second",
  "http://127.0.0.1:5103/third",
];

function createThreeDeferredRun() {
  const first = createDeferred();
  const second = createDeferred();
  const third = createDeferred();
  const opener = createFakePickerOpener([
    { promise: first.promise },
    { promise: second.promise },
    { promise: third.promise },
  ]);
  const adapter = makeAdapter({
    supported: true,
    use: (url) => opener.open(url),
  });
  return { first, second, third, opener, adapter };
}

test("valid reverse settlement across three deferred requests with shuffled log order", async () => {
  const { first, second, third, opener, adapter } = createThreeDeferredRun();
  let sourceLog = [];

  const checkPromise = checkPickerOutcomes(adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => {
      const recorded = opener.calls;
      sourceLog = [recorded[1], recorded[2], recorded[0]];
      return sourceLog;
    },
  });

  // Settle strictly in reverse order: 2, then 1 (rejects), then 0.
  third.resolve("link-shown");
  await Promise.resolve();
  second.reject(new Error("synthetic second failure"));
  await Promise.resolve();
  first.resolve("opened");

  const report = await checkPromise;
  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.attempts, [
    { index: 0, url: THREE_DESTINATIONS[0], outcome: "opened" },
    {
      index: 1,
      url: THREE_DESTINATIONS[1],
      outcome: "rejected",
      error: "synthetic second failure",
    },
    { index: 2, url: THREE_DESTINATIONS[2], outcome: "link-shown" },
  ]);

  // Call log preserves shuffled log order distinct from call order.
  assert.deepEqual(
    report.calls.map((c) => c.index),
    [1, 0, 2],
  );
  assert.deepEqual(
    report.calls.map((c) => c.settledOrder),
    [2, 3, 1],
  );

  // Returned call log is detached from the inspected source array and objects.
  sourceLog[0].url = "http://127.0.0.1:9999/mutated";
  sourceLog.push({
    index: 99,
    url: "http://127.0.0.1:9999/extra",
    outcome: "opened",
    settledOrder: 99,
  });
  assert.equal(report.calls.length, 3);
  assert.equal(report.calls[0].url, THREE_DESTINATIONS[1]);
  assert.equal(report.calls[1].url, THREE_DESTINATIONS[0]);
  assert.equal(report.calls[2].url, THREE_DESTINATIONS[2]);
});

test("reverse settlement without inspectCalls is reported and preserves outcome diagnostics", async () => {
  const { first, second, third, adapter } = createThreeDeferredRun();

  const checkPromise = checkPickerOutcomes(adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
  });

  third.resolve("link-shown");
  await Promise.resolve();
  second.reject(new Error("synthetic rejection without inspector"));
  await Promise.resolve();
  first.resolve("opened");

  const report = await checkPromise;
  assert.ok(report.problems.some((p) => p.includes("requires inspectCalls")));
  assert.deepEqual(report.attempts, [
    { index: 0, url: THREE_DESTINATIONS[0], outcome: "opened" },
    {
      index: 1,
      url: THREE_DESTINATIONS[1],
      outcome: "rejected",
      error: "synthetic rejection without inspector",
    },
    { index: 2, url: THREE_DESTINATIONS[2], outcome: "link-shown" },
  ]);
  assert.deepEqual(report.calls, []);
});

test("reverse settlement requires concurrent mode and at least two calls", async () => {
  const seqOpener = createFakePickerOpener([
    { result: "opened" },
    { rejectWith: new Error("seq reject") },
    { result: "link-shown" },
  ]);
  const seqReport = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => seqOpener.open(url) }),
    {
      destinations: THREE_DESTINATIONS,
      expected: ["opened", "rejected", "link-shown"],
      concurrent: false,
      verifyReverseSettlement: true,
      inspectCalls: () => seqOpener.calls,
    },
  );
  assert.ok(
    seqReport.problems.some((p) =>
      p.includes("concurrent mode and at least two destinations"),
    ),
  );

  const singleOpener = createFakePickerOpener([{ result: "opened" }]);
  const singleReport = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => singleOpener.open(url) }),
    {
      destinations: [THREE_DESTINATIONS[0]],
      expected: ["opened"],
      concurrent: true,
      verifyReverseSettlement: true,
      inspectCalls: () => singleOpener.calls,
    },
  );
  assert.ok(
    singleReport.problems.some((p) =>
      p.includes("concurrent mode and at least two destinations"),
    ),
  );

  const incompleteOpener = createFakePickerOpener([
    { result: "opened" },
    { rejectWith: new Error("incomplete reject") },
    { result: "link-shown" },
  ]);
  const incompleteReport = await checkPickerOutcomes(
    makeAdapter({ supported: true, use: (url) => incompleteOpener.open(url) }),
    {
      destinations: THREE_DESTINATIONS,
      expected: ["opened", "rejected", "link-shown"],
      concurrent: true,
      verifyReverseSettlement: true,
      inspectCalls: () => incompleteOpener.calls.slice(0, 2),
    },
  );
  assert.ok(
    incompleteReport.problems.some((p) => p.includes("recorded 2 call(s)")),
  );
  assert.ok(
    incompleteReport.problems.some((p) =>
      p.includes("cannot verify incomplete call log"),
    ),
  );
});

test("duplicate and invalid call indexes prevent reverse settlement check", async () => {
  const { first, second, third, opener, adapter } = createThreeDeferredRun();

  const dupPromise = checkPickerOutcomes(adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => {
      const recorded = opener.calls;
      return [recorded[0], { ...recorded[1], index: 0 }, recorded[2]];
    },
  });

  third.resolve("link-shown");
  await Promise.resolve();
  second.reject(new Error("dup index reject"));
  await Promise.resolve();
  first.resolve("opened");

  const dupReport = await dupPromise;
  assert.ok(dupReport.problems.some((p) => p.includes("duplicate index 0")));
  assert.ok(dupReport.problems.some((p) => p.includes("missing index 1")));
  assert.ok(
    dupReport.problems.some((p) => p.includes("valid unique call indexes")),
  );

  const invalidIdxRun = createThreeDeferredRun();
  const invalidIdxPromise = checkPickerOutcomes(invalidIdxRun.adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => {
      const recorded = invalidIdxRun.opener.calls;
      return [recorded[0], { ...recorded[1], index: Number.NaN }, recorded[2]];
    },
  });

  invalidIdxRun.third.resolve("link-shown");
  await Promise.resolve();
  invalidIdxRun.second.reject(new Error("nan index reject"));
  await Promise.resolve();
  invalidIdxRun.first.resolve("opened");

  const invalidIdxReport = await invalidIdxPromise;
  assert.ok(
    invalidIdxReport.problems.some((p) => p.includes("invalid call index")),
  );
  assert.ok(
    invalidIdxReport.problems.some((p) =>
      p.includes("valid unique call indexes"),
    ),
  );
});

test("missing, invalid, out-of-range, and duplicate settlement positions fail verification", async () => {
  const cases = [
    {
      name: "missing undefined",
      mutate: (calls) => {
        calls[0].settledOrder = undefined;
      },
      expectText: "invalid settlement position",
    },
    {
      name: "non-numeric string",
      mutate: (calls) => {
        calls[2].settledOrder = "1";
      },
      expectText: "invalid settlement position",
    },
    {
      name: "NaN",
      mutate: (calls) => {
        calls[1].settledOrder = Number.NaN;
      },
      expectText: "invalid settlement position",
    },
    {
      name: "zero-based",
      mutate: (calls) => {
        calls[2].settledOrder = 0;
        calls[1].settledOrder = 1;
        calls[0].settledOrder = 2;
      },
      expectText: "invalid settlement position",
    },
    {
      name: "out of range above length",
      mutate: (calls) => {
        calls[0].settledOrder = 4;
      },
      expectText: "invalid settlement position",
    },
    {
      name: "fractional",
      mutate: (calls) => {
        calls[1].settledOrder = 1.5;
      },
      expectText: "invalid settlement position",
    },
    {
      name: "duplicate position",
      mutate: (calls) => {
        calls[0].settledOrder = 3;
        calls[1].settledOrder = 2;
        calls[2].settledOrder = 2;
      },
      expectText: "duplicate settlement position",
    },
  ];

  for (const entry of cases) {
    const { first, second, third, opener, adapter } = createThreeDeferredRun();
    const checkPromise = checkPickerOutcomes(adapter, {
      destinations: THREE_DESTINATIONS,
      expected: ["opened", "rejected", "link-shown"],
      concurrent: true,
      verifyReverseSettlement: true,
      inspectCalls: () => {
        const copy = opener.calls.map((c) => ({ ...c }));
        entry.mutate(copy);
        return copy;
      },
    });

    third.resolve("link-shown");
    await Promise.resolve();
    second.reject(new Error(`reject for ${entry.name}`));
    await Promise.resolve();
    first.resolve("opened");

    const report = await checkPromise;
    assert.ok(
      report.problems.some((p) => p.includes(entry.expectText)),
      `expected "${entry.expectText}" for ${entry.name}, got: ${report.problems.join("; ")}`,
    );
    assert.ok(
      report.problems.some((p) =>
        p.includes("valid unique one-based settlement positions"),
      ),
      `expected position validation error for ${entry.name}, got: ${report.problems.join("; ")}`,
    );
  }
});

test("forward completion and partially reversed completion fail reverse settlement", async () => {
  const forward = createThreeDeferredRun();
  const forwardPromise = checkPickerOutcomes(forward.adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => forward.opener.calls,
  });

  forward.first.resolve("opened");
  await Promise.resolve();
  forward.second.reject(new Error("forward reject"));
  await Promise.resolve();
  forward.third.resolve("link-shown");

  const forwardReport = await forwardPromise;
  assert.ok(
    forwardReport.problems.some((p) =>
      p.includes("did not settle in reverse order"),
    ),
  );

  const partial = createThreeDeferredRun();
  const partialPromise = checkPickerOutcomes(partial.adapter, {
    destinations: THREE_DESTINATIONS,
    expected: ["opened", "rejected", "link-shown"],
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => partial.opener.calls,
  });

  // Settle 2, then 0, then 1 (not strictly reverse order).
  partial.third.resolve("link-shown");
  await Promise.resolve();
  partial.first.resolve("opened");
  await Promise.resolve();
  partial.second.reject(new Error("partial reject"));

  const partialReport = await partialPromise;
  assert.ok(
    partialReport.problems.some((p) =>
      p.includes("did not settle in reverse order"),
    ),
  );
});

test("mutating supplied destinations and expected arrays mid-flight does not affect verification", async () => {
  const { first, second, third, opener, adapter } = createThreeDeferredRun();
  const mutableDestinations = [...THREE_DESTINATIONS];
  const mutableExpected = ["opened", "rejected", "link-shown"];

  const checkPromise = checkPickerOutcomes(adapter, {
    destinations: mutableDestinations,
    expected: mutableExpected,
    concurrent: true,
    verifyReverseSettlement: true,
    inspectCalls: () => opener.calls,
  });

  // Mutate both caller-owned arrays while promises are still pending.
  mutableDestinations[0] = "http://127.0.0.1:9001/tampered";
  mutableDestinations.push("http://127.0.0.1:9004/extra");
  mutableExpected[0] = "link-shown";
  mutableExpected[1] = "opened";
  mutableExpected[2] = "rejected";

  third.resolve("link-shown");
  await Promise.resolve();
  second.reject(new Error("mid-flight mutation reject"));
  await Promise.resolve();
  first.resolve("opened");

  const report = await checkPromise;
  assert.deepEqual(report.problems, []);
  assert.deepEqual(
    report.attempts.map((a) => a.url),
    THREE_DESTINATIONS,
  );
  assert.deepEqual(
    report.attempts.map((a) => a.outcome),
    ["opened", "rejected", "link-shown"],
  );
});

test("unsupported path remains distinct and returns a detached log", async () => {
  const sourceLog = [];
  const report = await checkPickerOutcomes(
    makeAdapter({
      supported: false,
      reason: "no picker support in this runtime",
    }),
    {
      expected: "unsupported",
      concurrent: true,
      verifyReverseSettlement: true,
      inspectCalls: () => sourceLog,
    },
  );

  assert.deepEqual(report.problems, []);
  assert.deepEqual(report.attempts, [
    { status: "unsupported", reason: "no picker support in this runtime" },
  ]);
  assert.deepEqual(report.calls, []);

  sourceLog.push({
    index: 0,
    url: THREE_DESTINATIONS[0],
    outcome: "opened",
    settledOrder: 1,
  });
  assert.deepEqual(report.calls, []);
});
