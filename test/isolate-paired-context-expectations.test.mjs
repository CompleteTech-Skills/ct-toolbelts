import assert from "node:assert/strict";
import test from "node:test";
import { checkPairedAdapterSessions } from "../packages/adapters/src/adapter-paired-session-kit.ts";

function makeContextFixture(
  label,
  {
    rounds = { supported: false, reason: "rounds not tested here" },
    contextUnsupported = null,
    copyInput = false,
    onObserve,
    onRead,
    received = [],
  } = {},
) {
  let current = { totalWindow: null, freeSpace: null };
  let observeCalls = 0;
  let readCalls = 0;
  const listeners = new Set();

  const roundsCap =
    rounds === "supported"
      ? {
          supported: true,
          use(listener) {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        }
      : rounds;

  const contextSize =
    contextUnsupported !== null
      ? { supported: false, reason: contextUnsupported }
      : {
          supported: true,
          async use() {
            readCalls += 1;
            if (onRead) {
              const override = onRead({ call: readCalls, current, received });
              if (override !== undefined) return override;
            }
            return current;
          },
        };

  return {
    received,
    get observeCalls() {
      return observeCalls;
    },
    get readCalls() {
      return readCalls;
    },
    fixture: {
      label,
      adapter: {
        agent: "claude-code",
        rounds: roundsCap,
        contextSize,
      },
      async deliverRound(event) {
        for (const listener of [...listeners]) listener(event);
      },
      async observeContext(report) {
        observeCalls += 1;
        received.push(report);
        if (onObserve) {
          await onObserve({ call: observeCalls, report, received });
        }
        current = copyInput
          ? { totalWindow: report.totalWindow, freeSpace: report.freeSpace }
          : report;
      },
    },
  };
}

test("detects mutating freeSpace on received initial observation", async () => {
  const left = makeContextFixture("alpha", {
    onObserve({ call, report }) {
      if (call === 1) report.freeSpace -= 1;
    },
  });
  const right = makeContextFixture("beta");

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "alpha: contextSize did not return its own initial observation",
  ]);
  assert.deepEqual(result.unsupported, [
    "alpha: rounds unsupported (rounds not tested here)",
    "beta: rounds unsupported (rounds not tested here)",
  ]);
});

test("detects mutating totalWindow on received initial and updated observations", async () => {
  const left = makeContextFixture("alpha", {
    onObserve({ call, report }) {
      if (call === 2) report.totalWindow += 10;
    },
  });
  const right = makeContextFixture("beta", {
    onObserve({ call, report }) {
      if (call === 1) report.totalWindow += 5;
    },
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "beta: contextSize did not return its own initial observation",
    "alpha: contextSize changed after the other instance's interleaved update",
    "beta: contextSize changed after the other instance's interleaved update",
    "alpha: contextSize lost its observation after interleaved updates",
  ]);
});

test("detects mutating a previously received object during interleaved updates", async () => {
  const shared = { firstLeft: null, firstRight: null, secondLeft: null };
  const left = makeContextFixture("alpha", {
    onObserve({ call, report }) {
      if (call === 1) {
        shared.firstLeft = report;
      } else if (call === 2) {
        shared.secondLeft = report;
        if (shared.firstRight !== null) {
          shared.firstRight.freeSpace = 0;
        }
      }
    },
  });
  const right = makeContextFixture("beta", {
    onObserve({ call, report }) {
      if (call === 1) {
        shared.firstRight = report;
      } else if (call === 2) {
        if (shared.secondLeft !== null) {
          shared.secondLeft.totalWindow = 999;
        }
      }
    },
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, [
    "beta: contextSize changed after the other instance's interleaved update",
    "alpha: contextSize lost its observation after interleaved updates",
  ]);
});

test("detects mutation when only one side advertises contextSize support", async () => {
  const leftMutatesInitial = makeContextFixture("only-left", {
    onObserve({ call, report }) {
      if (call === 1) report.freeSpace = 1;
    },
  });
  const rightUnsupported = makeContextFixture("peer-right", {
    contextUnsupported: "context unavailable on right",
  });

  const leftInitial = await checkPairedAdapterSessions([
    leftMutatesInitial.fixture,
    rightUnsupported.fixture,
  ]);
  assert.deepEqual(leftInitial.problems, [
    "only-left: contextSize did not return its own initial observation",
  ]);
  assert.ok(
    leftInitial.unsupported.includes(
      "peer-right: contextSize unsupported (context unavailable on right)",
    ),
  );
  assert.equal(rightUnsupported.observeCalls, 0);
  assert.equal(rightUnsupported.readCalls, 0);

  const leftUnsupported = makeContextFixture("peer-left", {
    contextUnsupported: "context unavailable on left",
  });
  const rightMutatesUpdate = makeContextFixture("only-right", {
    onObserve({ call, report }) {
      if (call === 2) report.totalWindow = 404;
    },
  });

  const rightUpdate = await checkPairedAdapterSessions([
    leftUnsupported.fixture,
    rightMutatesUpdate.fixture,
  ]);
  assert.deepEqual(rightUpdate.problems, [
    "only-right: contextSize did not return its updated observation",
  ]);
  assert.ok(
    rightUpdate.unsupported.includes(
      "peer-left: contextSize unsupported (context unavailable on left)",
    ),
  );
  assert.equal(leftUnsupported.observeCalls, 0);
  assert.equal(leftUnsupported.readCalls, 0);
});

test("supplies fresh mutable observation objects and passes correct adapters that keep or copy input", async () => {
  const keptLeft = makeContextFixture("alpha", { copyInput: false });
  const copiedRight = makeContextFixture("beta", { copyInput: true });

  const result = await checkPairedAdapterSessions([
    keptLeft.fixture,
    copiedRight.fixture,
  ]);

  assert.deepEqual(result.problems, []);
  assert.equal(keptLeft.received.length, 2);
  assert.equal(copiedRight.received.length, 2);
  assert.notEqual(keptLeft.received[0], keptLeft.received[1]);
  assert.notEqual(copiedRight.received[0], copiedRight.received[1]);
  assert.notEqual(keptLeft.received[0], copiedRight.received[0]);
  assert.equal(Object.isFrozen(keptLeft.received[0]), false);
  assert.equal(Object.isFrozen(keptLeft.received[1]), false);
  assert.equal(Object.isFrozen(copiedRight.received[0]), false);
  assert.equal(Object.isFrozen(copiedRight.received[1]), false);
});

test("reports a throwing observeContext without breaking the result contract", async () => {
  const left = makeContextFixture("alpha", {
    rounds: "supported",
    onObserve() {
      throw new Error("observer exploded");
    },
  });
  const right = makeContextFixture("beta", {
    rounds: "supported",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, ["context isolation check threw an error"]);
  assert.deepEqual(result.unsupported, []);
});

test("reports both unsupported when neither side supports contextSize", async () => {
  const left = makeContextFixture("alpha", {
    rounds: "supported",
    contextUnsupported: "no meter in alpha",
  });
  const right = makeContextFixture("beta", {
    rounds: "supported",
    contextUnsupported: "no meter in beta",
  });

  const result = await checkPairedAdapterSessions([
    left.fixture,
    right.fixture,
  ]);

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.unsupported, [
    "alpha: contextSize unsupported (no meter in alpha)",
    "beta: contextSize unsupported (no meter in beta)",
  ]);
  assert.equal(left.observeCalls, 0);
  assert.equal(right.observeCalls, 0);
});
