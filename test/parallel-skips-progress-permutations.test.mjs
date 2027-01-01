import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];
const TIME_LIMIT_MS = 250;
const RETRY_AT = 1_800_000_060_000;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 6) {
  for (let index = 0; index < turns; index += 1) {
    await Promise.resolve();
  }
}

function controlledTimer(expectedMs) {
  const timers = [];
  return {
    timers,
    startTimer(callback, ms) {
      assert.equal(ms, expectedMs);
      const timer = { callback, ms, cleared: 0, fired: 0 };
      timers.push(timer);
      return () => {
        timer.cleared += 1;
      };
    },
    fire() {
      assert.equal(timers.length, 1);
      const timer = timers[0];
      assert.equal(timer.fired, 0);
      timer.fired += 1;
      timer.callback();
    },
  };
}

function permutations(items) {
  if (items.length <= 1) return [[...items]];
  const all = [];
  for (let index = 0; index < items.length; index += 1) {
    const head = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      all.push([head, ...tail]);
    }
  }
  return all;
}

function makeListing(source, tag) {
  return {
    id: `${source}-${tag}`,
    source,
    title: `Synthetic listing ${tag}`,
  };
}

function buildRoleAnswer(role, source, tag) {
  if (role === "usable") {
    return {
      ok: true,
      results: [makeListing(source, tag)],
      more: false,
    };
  }
  if (role === "empty-more") {
    return {
      ok: true,
      results: [],
      more: true,
    };
  }
  if (role === "failed") {
    return {
      ok: false,
      kind: "limit-reached",
      message: `connector text for ${source} must be normalized`,
      retryAt: RETRY_AT,
    };
  }
  throw new Error(`No pre-deadline answer for role: ${role}`);
}

function expectedFoundRow(role, source, tag) {
  if (role === "usable") {
    return {
      source,
      results: [makeListing(source, tag)],
      more: false,
    };
  }
  if (role === "empty-more") {
    return {
      source,
      results: [],
      more: true,
    };
  }
  throw new Error(`Not a found role: ${role}`);
}

function expectedSkippedRow(role, source, timedOut) {
  if (timedOut) {
    return {
      source,
      reason: "timeout",
      message: "Source search timed out.",
    };
  }
  if (role === "failed") {
    return {
      source,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: RETRY_AT,
    };
  }
  throw new Error(`Not a skipped role: ${role}`);
}

function stripStatus(outcome) {
  const { status: _status, ...row } = outcome;
  return row;
}

function indexBySource(entries) {
  const map = new Map();
  for (const entry of entries) {
    assert.equal(
      map.has(entry.source),
      false,
      `duplicate source identity: ${entry.source}`,
    );
    map.set(entry.source, entry);
  }
  return map;
}

function assertSnapshotMatch(observed, result, expectedBySource) {
  assert.equal(observed.length, SOURCE_NAMES.length);
  const observedBySource = indexBySource(observed);
  const foundBySource = indexBySource(result.found);
  const skippedBySource = indexBySource(result.skipped);

  const combinedNames = [...foundBySource.keys(), ...skippedBySource.keys()];
  assert.equal(combinedNames.length, SOURCE_NAMES.length);
  assert.equal(new Set(combinedNames).size, SOURCE_NAMES.length);

  assert.deepEqual(
    result.found.map((entry) => entry.source),
    SOURCE_NAMES.filter((name) => foundBySource.has(name)),
  );
  assert.deepEqual(
    result.skipped.map((entry) => entry.source),
    SOURCE_NAMES.filter((name) => skippedBySource.has(name)),
  );

  for (const source of SOURCE_NAMES) {
    const expected = expectedBySource.get(source);
    const event = observedBySource.get(source);
    assert.ok(event, `missing progress event for ${source}`);
    assert.equal(event.status, expected.status);
    assert.deepEqual(stripStatus(event), expected.row);

    if (expected.status === "found") {
      assert.equal(skippedBySource.has(source), false);
      assert.deepEqual(foundBySource.get(source), expected.row);
    } else {
      assert.equal(foundBySource.has(source), false);
      assert.deepEqual(skippedBySource.get(source), expected.row);
    }
  }
}

async function runScenario({ roleBySource, completionOrder, cutIndex, tag }) {
  const gates = new Map(SOURCE_NAMES.map((name) => [name, deferred()]));
  const signals = new Map();
  const calls = new Map(SOURCE_NAMES.map((name) => [name, 0]));
  const timer = controlledTimer(TIME_LIMIT_MS);
  const observed = [];

  const sources = SOURCE_NAMES.map((source) => ({
    source,
    search(_input, signal) {
      calls.set(source, calls.get(source) + 1);
      signals.set(source, signal);
      return gates.get(source).promise;
    },
  }));

  const search = searchAllSources(sources, "offline-query", {
    timeLimitMs: TIME_LIMIT_MS,
    startTimer: timer.startTimer,
    onSource(outcome) {
      observed.push(outcome);
    },
  });

  for (const source of SOURCE_NAMES) {
    assert.equal(calls.get(source), 1);
  }
  assert.equal(timer.timers.length, 1);

  const settledBeforeDeadline = completionOrder.slice(0, cutIndex);
  const outstandingAtDeadline = new Set(
    SOURCE_NAMES.filter((name) => !settledBeforeDeadline.includes(name)),
  );

  for (const source of settledBeforeDeadline) {
    const role = roleBySource.get(source);
    gates.get(source).resolve(buildRoleAnswer(role, source, tag));
    await flushMicrotasks();
    assert.equal(observed.at(-1)?.source, source);
    assert.equal(signals.get(source).aborted, false);
  }

  assert.equal(observed.length, settledBeforeDeadline.length);
  assert.equal(timer.timers[0].cleared, 0);
  assert.equal(timer.timers[0].fired, 0);

  timer.fire();
  assert.equal(timer.timers[0].fired, 1);

  for (const source of SOURCE_NAMES) {
    assert.equal(
      signals.get(source).aborted,
      outstandingAtDeadline.has(source),
    );
  }

  const result = await search;
  assert.equal(timer.timers[0].cleared, 1);

  const expectedBySource = new Map();
  for (const source of SOURCE_NAMES) {
    const role = roleBySource.get(source);
    const timedOut = outstandingAtDeadline.has(source);
    if (!timedOut && (role === "usable" || role === "empty-more")) {
      expectedBySource.set(source, {
        status: "found",
        row: expectedFoundRow(role, source, tag),
      });
    } else {
      expectedBySource.set(source, {
        status: "skipped",
        row: expectedSkippedRow(role, source, timedOut),
      });
    }
  }

  assert.deepEqual(
    observed.slice(0, settledBeforeDeadline.length).map((e) => e.source),
    settledBeforeDeadline,
  );
  assert.deepEqual(
    observed.slice(settledBeforeDeadline.length).map((e) => e.source),
    SOURCE_NAMES.filter((name) => outstandingAtDeadline.has(name)),
  );
  assertSnapshotMatch(observed, result, expectedBySource);

  const resultBeforeLate = structuredClone(result);
  const observedBeforeLate = structuredClone(observed);

  let lateIndex = 0;
  for (const source of outstandingAtDeadline) {
    const gate = gates.get(source);
    if (lateIndex === 0) {
      gate.resolve({
        ok: true,
        results: [makeListing(source, `${tag}-late`)],
        more: true,
      });
    } else if (lateIndex === 1) {
      gate.resolve({
        ok: false,
        kind: "offline",
        message: "late offline failure",
        retryAt: RETRY_AT + 99,
      });
    } else if (lateIndex === 2) {
      gate.reject(new Error("late rejection"));
    } else {
      gate.resolve({
        ok: true,
        results: [],
        more: false,
      });
    }
    lateIndex += 1;
  }
  await flushMicrotasks();

  assert.deepEqual(result, resultBeforeLate);
  assert.deepEqual(observed, observedBeforeLate);
  assert.equal(timer.timers[0].cleared, 1);
  assert.equal(timer.timers[0].fired, 1);
}

test("reconciles progress callbacks and final rows across all completion orders and deadline positions", async () => {
  const roleBySource = new Map([
    ["alpha", "usable"],
    ["beta", "empty-more"],
    ["gamma", "failed"],
    ["delta", "pending"],
  ]);
  const completionOrders = permutations(["alpha", "beta", "gamma"]);
  assert.equal(completionOrders.length, 6);

  for (const completionOrder of completionOrders) {
    for (let cutIndex = 0; cutIndex <= completionOrder.length; cutIndex += 1) {
      await runScenario({
        roleBySource,
        completionOrder,
        cutIndex,
        tag: `${completionOrder.join("-")}-cut-${cutIndex}`,
      });
    }
  }
});

test("preserves identity reconciliation across all 24 role assignments and deadline positions", async () => {
  const rolePermutations = permutations([
    "usable",
    "empty-more",
    "failed",
    "pending",
  ]);
  assert.equal(rolePermutations.length, 24);

  for (let roleIdx = 0; roleIdx < rolePermutations.length; roleIdx += 1) {
    const roles = rolePermutations[roleIdx];
    const roleBySource = new Map(
      SOURCE_NAMES.map((source, index) => [source, roles[index]]),
    );
    const settlingSources = SOURCE_NAMES.filter(
      (source) => roleBySource.get(source) !== "pending",
    );
    const reversedOrder = [...settlingSources].reverse();

    for (let cutIndex = 0; cutIndex <= reversedOrder.length; cutIndex += 1) {
      await runScenario({
        roleBySource,
        completionOrder: reversedOrder,
        cutIndex,
        tag: `perm-${roleIdx}-cut-${cutIndex}`,
      });
    }
  }
});
