import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];

const DECLARED_FAILURES = [
  {
    kind: "offline",
    rawMessage: "synthetic offline detail",
    expectedMessage: "Source is offline.",
  },
  {
    kind: "limit-reached",
    rawMessage: "synthetic rate limit detail",
    expectedMessage: "Source rate limit reached.",
    retryAt: 1700000060,
  },
  {
    kind: "sign-in-needed",
    rawMessage: "synthetic sign-in detail",
    expectedMessage: "Source requires sign-in.",
  },
  {
    kind: "bad-response",
    rawMessage: "synthetic bad response detail",
    expectedMessage: "Source returned an invalid response.",
  },
];

const LATE_SETTLEMENTS = [
  {
    label: "stale-page",
    settle(deferred, source, requestId) {
      deferred.resolve({
        ok: true,
        results: [listing(source, requestId, "late-stale")],
        more: true,
      });
    },
  },
  {
    label: "stale-empty",
    settle(deferred) {
      deferred.resolve({ ok: true, results: [], more: false });
    },
  },
  {
    label: "stale-failure",
    settle(deferred) {
      deferred.resolve({
        ok: false,
        kind: "not-installed",
        message: "late synthetic failure",
      });
    },
  },
  {
    label: "stale-rejection",
    settle(deferred) {
      deferred.reject(new Error("late synthetic rejection"));
    },
  },
];

const ROLE_ORDER = ["page", "empty", "failure", "timeout"];

function listing(source, requestId, tag) {
  return {
    source,
    name: `${requestId}-${source}-${tag}`,
    listingUrl: `https://example.test/${requestId}/${source}/${tag}`,
    scores: [],
  };
}

function createManualTimer(expectedMs) {
  let callback;
  let cleared = false;
  let fired = false;
  return {
    startTimer(next, ms) {
      assert.equal(ms, expectedMs);
      callback = next;
      return () => {
        cleared = true;
      };
    },
    fire() {
      assert.equal(typeof callback, "function");
      assert.equal(fired, false);
      fired = true;
      callback();
    },
    get cleared() {
      return cleared;
    },
    get fired() {
      return fired;
    },
  };
}

function buildRoundPlan(round) {
  const requestId = `round-${round}`;
  const failure = DECLARED_FAILURES[round];
  const entries = SOURCE_NAMES.map((source, index) => {
    const role = ROLE_ORDER[(index + round) % ROLE_ORDER.length];
    if (role === "page") {
      return {
        source,
        role,
        answer: {
          ok: true,
          results: [listing(source, requestId, "hit")],
          more: true,
        },
        expectedFound: {
          source,
          results: [listing(source, requestId, "hit")],
          more: true,
        },
      };
    }
    if (role === "empty") {
      return {
        source,
        role,
        answer: {
          ok: true,
          results: [],
          more: false,
        },
        expectedFound: {
          source,
          results: [],
          more: false,
        },
      };
    }
    if (role === "failure") {
      return {
        source,
        role,
        answer: {
          ok: false,
          kind: failure.kind,
          message: failure.rawMessage,
          ...(failure.retryAt === undefined
            ? {}
            : { retryAt: failure.retryAt }),
        },
        expectedSkipped: {
          source,
          reason: failure.kind,
          message: failure.expectedMessage,
          ...(failure.retryAt === undefined
            ? {}
            : { retryAt: failure.retryAt }),
        },
      };
    }
    return {
      source,
      role,
      expectedSkipped: {
        source,
        reason: "timeout",
        message: "Source search timed out.",
      },
    };
  });

  const expectedFound = entries
    .filter((entry) => entry.expectedFound !== undefined)
    .map((entry) => entry.expectedFound);
  const expectedSkipped = entries
    .filter((entry) => entry.expectedSkipped !== undefined)
    .map((entry) => entry.expectedSkipped);
  const expectedEarlyProgress = entries
    .filter((entry) => entry.role !== "timeout")
    .map((entry) =>
      entry.expectedFound !== undefined
        ? { status: "found", ...entry.expectedFound }
        : { status: "skipped", ...entry.expectedSkipped },
    );
  const expectedTimeoutProgress = entries
    .filter((entry) => entry.role === "timeout")
    .map((entry) => ({ status: "skipped", ...entry.expectedSkipped }));

  return {
    requestId,
    round,
    input: { text: "toolbelt audit", requestId, round },
    entries,
    bySource: new Map(entries.map((entry) => [entry.source, entry])),
    expectedFound,
    expectedSkipped,
    expectedEarlyProgress,
    expectedProgress: [...expectedEarlyProgress, ...expectedTimeoutProgress],
  };
}

function buildRecoveryPlan() {
  const requestId = "round-recovery";
  const entries = SOURCE_NAMES.map((source) => {
    const row = listing(source, requestId, "recovered");
    return {
      source,
      role: "page",
      answer: { ok: true, results: [row], more: false },
      expectedFound: { source, results: [row], more: false },
    };
  });

  const expectedFound = entries.map((entry) => entry.expectedFound);
  return {
    requestId,
    round: ROLE_ORDER.length,
    input: { text: "toolbelt audit", requestId, round: ROLE_ORDER.length },
    entries,
    bySource: new Map(entries.map((entry) => [entry.source, entry])),
    expectedFound,
    expectedSkipped: [],
    expectedEarlyProgress: expectedFound.map((found) => ({
      status: "found",
      ...found,
    })),
    expectedProgress: expectedFound.map((found) => ({
      status: "found",
      ...found,
    })),
  };
}

function assertLedgerSnapshotIntact(record) {
  assert.deepEqual(
    { progress: record.progress, result: record.result },
    record.snapshot,
    `late settlement mutated ledger record ${record.requestId}`,
  );
}

test("rotates page, empty, declared failure, and timeout across four sources with late settlement during next search and final recovery", async () => {
  const ledger = [];
  const roleHistory = new Map(SOURCE_NAMES.map((name) => [name, []]));
  const planByRequestId = new Map();
  const pendingLateByRequestId = new Map();
  const timeLimitMs = 50;

  const sources = SOURCE_NAMES.map((source) => ({
    source,
    search(input, signal) {
      const record = ledger.find(
        (entry) => entry.requestId === input.requestId,
      );
      assert.ok(record, `missing ledger record for ${input.requestId}`);
      record.calls.push({ source, input: structuredClone(input), signal });

      const planEntry = planByRequestId
        .get(input.requestId)
        .bySource.get(source);
      if (planEntry.role === "timeout") {
        // Deliberately ignore abort so we can settle this late response during the next search.
        const deferred = Promise.withResolvers();
        pendingLateByRequestId.set(input.requestId, {
          source,
          requestId: input.requestId,
          deferred,
        });
        return deferred.promise;
      }
      return Promise.resolve(structuredClone(planEntry.answer));
    },
  }));

  async function settlePreviousLateDuringCurrent(
    previousRecord,
    currentRecord,
    latePolicy,
  ) {
    const late = pendingLateByRequestId.get(previousRecord.requestId);
    assert.ok(
      late,
      `expected unresolved late response for ${previousRecord.requestId}`,
    );
    pendingLateByRequestId.delete(previousRecord.requestId);

    const progressBefore = structuredClone(currentRecord.progress);
    latePolicy.settle(late.deferred, late.source, late.requestId);
    await setImmediate();

    assertLedgerSnapshotIntact(previousRecord);
    assert.deepEqual(
      currentRecord.progress,
      progressBefore,
      `late ${latePolicy.label} from ${previousRecord.requestId} leaked into ${currentRecord.requestId} progress`,
    );
    assert.equal(currentRecord.timer.cleared, false);
    assert.equal(currentRecord.timer.fired, false);
  }

  for (let round = 0; round < ROLE_ORDER.length; round += 1) {
    const plan = buildRoundPlan(round);
    planByRequestId.set(plan.requestId, plan);
    const timer = createManualTimer(timeLimitMs);
    const record = {
      requestId: plan.requestId,
      plan,
      timer,
      calls: [],
      progress: [],
      result: undefined,
      snapshot: undefined,
    };
    ledger.push(record);

    const searchPromise = searchAllSources(sources, plan.input, {
      timeLimitMs,
      startTimer: timer.startTimer,
      onSource: (outcome) => record.progress.push(structuredClone(outcome)),
    });

    await setImmediate();
    assert.deepEqual(
      record.calls.map((call) => call.source),
      SOURCE_NAMES,
    );
    assert.deepEqual(record.progress, plan.expectedEarlyProgress);

    if (round > 0) {
      await settlePreviousLateDuringCurrent(
        ledger[round - 1],
        record,
        LATE_SETTLEMENTS[round - 1],
      );
    }

    timer.fire();
    record.result = await searchPromise;
    record.snapshot = structuredClone({
      progress: record.progress,
      result: record.result,
    });

    assert.equal(timer.cleared, true);
    assert.equal(record.result.found.length, 2);
    assert.equal(record.result.skipped.length, 2);
    assert.deepEqual(record.result.found, plan.expectedFound);
    assert.deepEqual(record.result.skipped, plan.expectedSkipped);
    assert.deepEqual(record.progress, plan.expectedProgress);

    const emptyEntry = plan.entries.find((entry) => entry.role === "empty");
    const timeoutEntry = plan.entries.find((entry) => entry.role === "timeout");
    assert.notEqual(emptyEntry.source, timeoutEntry.source);
    assert.deepEqual(
      record.result.found.find((item) => item.source === emptyEntry.source),
      { source: emptyEntry.source, results: [], more: false },
    );
    assert.equal(
      record.result.skipped.some((item) => item.source === emptyEntry.source),
      false,
    );
    assert.deepEqual(
      record.result.skipped.find((item) => item.source === timeoutEntry.source),
      {
        source: timeoutEntry.source,
        reason: "timeout",
        message: "Source search timed out.",
      },
    );
    assert.equal(
      record.result.found.some((item) => item.source === timeoutEntry.source),
      false,
    );
    assert.deepEqual(
      record.progress.find((item) => item.source === emptyEntry.source),
      { status: "found", source: emptyEntry.source, results: [], more: false },
    );
    assert.deepEqual(
      record.progress.find((item) => item.source === timeoutEntry.source),
      {
        status: "skipped",
        source: timeoutEntry.source,
        reason: "timeout",
        message: "Source search timed out.",
      },
    );

    for (const call of record.calls) {
      const entry = plan.bySource.get(call.source);
      assert.equal(call.input.requestId, plan.requestId);
      assert.equal(call.signal.aborted, entry.role === "timeout");
      roleHistory.get(call.source).push(entry.role);
    }

    for (const previous of ledger.slice(0, round)) {
      assertLedgerSnapshotIntact(previous);
    }
  }

  for (const source of SOURCE_NAMES) {
    assert.deepEqual(
      new Set(roleHistory.get(source)),
      new Set(ROLE_ORDER),
      `source ${source} should experience every outcome role exactly once`,
    );
  }

  // Final fully recovered run settles round 3's late rejection while all four sources succeed.
  const recoveryPlan = buildRecoveryPlan();
  planByRequestId.set(recoveryPlan.requestId, recoveryPlan);
  const recoveryTimer = createManualTimer(timeLimitMs);
  const recoveryRecord = {
    requestId: recoveryPlan.requestId,
    plan: recoveryPlan,
    timer: recoveryTimer,
    calls: [],
    progress: [],
    result: undefined,
    snapshot: undefined,
  };
  ledger.push(recoveryRecord);

  const recoveryPromise = searchAllSources(sources, recoveryPlan.input, {
    timeLimitMs,
    startTimer: recoveryTimer.startTimer,
    onSource: (outcome) =>
      recoveryRecord.progress.push(structuredClone(outcome)),
  });

  // Settle the final pending late response before awaiting full recovery.
  const lastRotatedRecord = ledger[ROLE_ORDER.length - 1];
  const lastLate = pendingLateByRequestId.get(lastRotatedRecord.requestId);
  assert.ok(lastLate);
  pendingLateByRequestId.delete(lastRotatedRecord.requestId);
  LATE_SETTLEMENTS[ROLE_ORDER.length - 1].settle(
    lastLate.deferred,
    lastLate.source,
    lastLate.requestId,
  );

  recoveryRecord.result = await recoveryPromise;
  recoveryRecord.snapshot = structuredClone({
    progress: recoveryRecord.progress,
    result: recoveryRecord.result,
  });

  assert.equal(pendingLateByRequestId.size, 0);
  assert.equal(recoveryTimer.fired, false);
  assert.equal(recoveryTimer.cleared, true);
  assert.deepEqual(recoveryRecord.result.found, recoveryPlan.expectedFound);
  assert.deepEqual(recoveryRecord.result.skipped, []);
  assert.deepEqual(recoveryRecord.progress, recoveryPlan.expectedProgress);
  assert.equal(
    recoveryRecord.calls.every((call) => call.signal.aborted === false),
    true,
  );

  // Confirm every request in the ledger retained its exact rows, progress, and skipped reasons.
  for (const record of ledger) {
    assertLedgerSnapshotIntact(record);
    for (const found of record.result.found) {
      for (const row of found.results) {
        assert.ok(
          row.name.startsWith(`${record.requestId}-`),
          `unexpected row ${row.name} in ${record.requestId}`,
        );
      }
    }
  }
});
