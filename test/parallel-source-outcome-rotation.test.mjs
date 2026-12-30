import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const SOURCE_NAMES = ["alpha", "beta", "gamma", "delta"];
const BASE_OUTCOMES = ["timeout", "empty", "more", "limit"];
const TIME_LIMIT_MS = 50;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer(expectedMs) {
  let callback;
  let calls = 0;
  let cleared = 0;
  let fired = false;
  return {
    get calls() {
      return calls;
    },
    get cleared() {
      return cleared;
    },
    get fired() {
      return fired;
    },
    startTimer(cb, ms) {
      assert.equal(ms, expectedMs);
      calls += 1;
      callback = cb;
      return () => {
        cleared += 1;
      };
    },
    fire() {
      assert.equal(calls, 1);
      assert.equal(fired, false);
      fired = true;
      callback();
    },
  };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

function syntheticListing(sourceName, runTag) {
  return {
    source: sourceName,
    name: `skill-${runTag}`,
    listingUrl: `https://${sourceName}.example/${runTag}`,
    repo: `github.com/example-org/${runTag}`,
    path: `skills/${runTag}`,
    scores: [],
  };
}

function rotate(items, shift) {
  return items.map((_, index) => items[(index + shift) % items.length]);
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function buildScenario(outcomesBySource, runTag) {
  const handles = new Map();
  const sources = SOURCE_NAMES.map((name, index) => {
    const outcome = outcomesBySource[index];
    const gate = deferred();
    const record = { name, outcome, gate, signal: undefined, called: 0 };
    handles.set(name, record);

    if (outcome === "throw") {
      return {
        source: name,
        search(_input, signal) {
          record.called += 1;
          record.signal = signal;
          throw new Error(`private throw from ${name}`);
        },
      };
    }

    return {
      source: name,
      search(_input, signal) {
        record.called += 1;
        record.signal = signal;
        return gate.promise;
      },
    };
  });

  function settle(name) {
    const record = handles.get(name);
    if (record.outcome === "empty") {
      record.gate.resolve({ ok: true, results: [], more: false });
      return;
    }
    if (record.outcome === "more") {
      record.gate.resolve({
        ok: true,
        results: [syntheticListing(name, runTag)],
        more: true,
      });
      return;
    }
    if (record.outcome === "limit") {
      record.gate.resolve({
        ok: false,
        kind: "limit-reached",
        message: `private rate limit detail from ${name}`,
        retryAt: 1_700_000_000 + SOURCE_NAMES.indexOf(name) * 10,
      });
      return;
    }
    throw new Error(`Unexpected settle for outcome: ${record.outcome}`);
  }

  return { sources, handles, settle };
}

function assertSingleAppearance(parallelResult, expectedNames) {
  const foundNames = parallelResult.found.map((entry) => entry.source);
  const skippedNames = parallelResult.skipped.map((entry) => entry.source);
  const allNames = [...foundNames, ...skippedNames];
  assert.equal(allNames.length, expectedNames.length);
  assert.equal(new Set(allNames).size, expectedNames.length);
  assert.deepEqual(
    [...allNames].sort(compareStrings),
    [...expectedNames].sort(compareStrings),
  );
}

function expectedSkippedEntry(name, outcome) {
  if (outcome === "timeout") {
    return {
      source: name,
      reason: "timeout",
      message: "Source search timed out.",
    };
  }
  if (outcome === "limit") {
    return {
      source: name,
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: 1_700_000_000 + SOURCE_NAMES.indexOf(name) * 10,
    };
  }
  if (outcome === "throw") {
    return {
      source: name,
      reason: "error",
      message: "Source search failed.",
    };
  }
  throw new Error(`Not a skipped outcome: ${outcome}`);
}

async function runRotation(shift, orderPicker, runTag) {
  const outcomes = rotate(BASE_OUTCOMES, shift);
  const scenario = buildScenario(outcomes, runTag);
  const timer = manualTimer(TIME_LIMIT_MS);

  const pending = searchAllSources(
    scenario.sources,
    { text: runTag },
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  for (const name of SOURCE_NAMES) {
    assert.equal(scenario.handles.get(name).called, 1);
  }

  const settlingNames = SOURCE_NAMES.filter(
    (_, index) => outcomes[index] !== "timeout",
  );
  const timeoutName = SOURCE_NAMES[outcomes.indexOf("timeout")];
  const emptyName = SOURCE_NAMES[outcomes.indexOf("empty")];
  const moreName = SOURCE_NAMES[outcomes.indexOf("more")];
  const limitName = SOURCE_NAMES[outcomes.indexOf("limit")];

  const completionOrder = orderPicker(settlingNames);
  for (const name of completionOrder) {
    scenario.settle(name);
    await flushMicrotasks();
  }

  assert.equal(timer.calls, 1);
  assert.equal(timer.cleared, 0);
  assert.equal(scenario.handles.get(timeoutName).signal.aborted, false);

  timer.fire();
  assert.equal(scenario.handles.get(timeoutName).signal.aborted, true);
  assert.equal(scenario.handles.get(emptyName).signal.aborted, false);
  assert.equal(scenario.handles.get(moreName).signal.aborted, false);
  assert.equal(scenario.handles.get(limitName).signal.aborted, false);

  const parallel = await pending;
  assert.equal(timer.cleared, 1);

  // Late response and rejection after timeout must not mutate the result.
  scenario.handles.get(timeoutName).gate.resolve({
    ok: true,
    results: [syntheticListing(timeoutName, `${runTag}-late`)],
    more: true,
  });
  await flushMicrotasks();

  const combined = combineSearchResults(parallel);

  assertSingleAppearance(parallel, SOURCE_NAMES);

  const expectedFoundOrder = SOURCE_NAMES.filter(
    (_, index) => outcomes[index] === "empty" || outcomes[index] === "more",
  );
  assert.deepEqual(
    parallel.found.map((entry) => entry.source),
    expectedFoundOrder,
  );

  const emptyFound = parallel.found.find((entry) => entry.source === emptyName);
  assert.deepEqual(emptyFound, { source: emptyName, results: [], more: false });

  const moreFound = parallel.found.find((entry) => entry.source === moreName);
  assert.deepEqual(moreFound, {
    source: moreName,
    results: [syntheticListing(moreName, runTag)],
    more: true,
  });

  const expectedSkipped = [
    expectedSkippedEntry(timeoutName, "timeout"),
    expectedSkippedEntry(limitName, "limit"),
  ].sort((left, right) => compareStrings(left.source, right.source));
  assert.deepEqual(combined.skipped, expectedSkipped);
  assert.equal(
    combined.skipped.some((entry) => entry.source === emptyName),
    false,
  );

  assert.deepEqual(combined.moreSources, [moreName]);
  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.results[0].foundOn, [moreName]);
  assert.equal(combined.results[0].listings.length, 1);
  assert.equal(combined.results[0].listings[0].source, moreName);
  assert.deepEqual(
    combined.results[0].listings[0],
    syntheticListing(moreName, runTag),
  );

  return { parallel, combined };
}

test("rotates timeout, empty, more, and limit across four sources with varied completion orders", async () => {
  const orderPickers = [
    { name: "forward", pick: (names) => [...names] },
    { name: "reverse", pick: (names) => [...names].reverse() },
    { name: "middle-first", pick: (names) => [names[1], names[2], names[0]] },
  ];

  for (let shift = 0; shift < SOURCE_NAMES.length; shift += 1) {
    const runTag = `rotation-${shift}`;
    let baseline;
    for (const { pick } of orderPickers) {
      const outcome = await runRotation(shift, pick, runTag);
      if (!baseline) {
        baseline = outcome;
      } else {
        assert.deepEqual(outcome.parallel, baseline.parallel);
        assert.deepEqual(outcome.combined, baseline.combined);
      }
    }
  }
});

test("isolates an early synchronous exception alongside timeout, empty, and more outcomes", async () => {
  const base = ["throw", "empty", "more", "timeout"];

  for (let shift = 0; shift < SOURCE_NAMES.length; shift += 1) {
    const outcomes = rotate(base, shift);
    const runTag = `sync-throw-timeout-${shift}`;
    const scenario = buildScenario(outcomes, runTag);
    const timer = manualTimer(TIME_LIMIT_MS);

    const throwName = SOURCE_NAMES[outcomes.indexOf("throw")];
    const emptyName = SOURCE_NAMES[outcomes.indexOf("empty")];
    const moreName = SOURCE_NAMES[outcomes.indexOf("more")];
    const timeoutName = SOURCE_NAMES[outcomes.indexOf("timeout")];

    const pending = searchAllSources(
      scenario.sources,
      { text: runTag },
      { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
    );

    for (const name of SOURCE_NAMES) {
      assert.equal(scenario.handles.get(name).called, 1);
    }

    // Settle the surviving sources in reverse order relative to the timeout.
    scenario.settle(moreName);
    await flushMicrotasks();
    scenario.settle(emptyName);
    await flushMicrotasks();

    assert.equal(timer.calls, 1);
    assert.equal(timer.cleared, 0);
    assert.equal(scenario.handles.get(timeoutName).signal.aborted, false);

    timer.fire();
    assert.equal(scenario.handles.get(timeoutName).signal.aborted, true);

    const parallel = await pending;
    assert.equal(timer.cleared, 1);

    const combined = combineSearchResults(parallel);
    assertSingleAppearance(parallel, SOURCE_NAMES);

    assert.deepEqual(
      parallel.found.find((entry) => entry.source === emptyName),
      { source: emptyName, results: [], more: false },
    );
    assert.deepEqual(
      parallel.found.find((entry) => entry.source === moreName),
      {
        source: moreName,
        results: [syntheticListing(moreName, runTag)],
        more: true,
      },
    );

    const expectedSkipped = [
      expectedSkippedEntry(throwName, "throw"),
      expectedSkippedEntry(timeoutName, "timeout"),
    ].sort((left, right) => compareStrings(left.source, right.source));
    assert.deepEqual(combined.skipped, expectedSkipped);
    assert.equal(
      JSON.stringify(combined).includes("private throw from"),
      false,
    );

    assert.deepEqual(combined.moreSources, [moreName]);
    assert.equal(combined.results.length, 1);
    assert.deepEqual(combined.results[0].foundOn, [moreName]);
  }
});

test("clears the injected timer when an early synchronous exception runs alongside empty, more, and limit outcomes", async () => {
  const outcomes = ["throw", "limit", "empty", "more"];
  const runTag = "sync-throw-limit";
  const scenario = buildScenario(outcomes, runTag);
  const timer = manualTimer(TIME_LIMIT_MS);

  const pending = searchAllSources(
    scenario.sources,
    { text: runTag },
    { timeLimitMs: TIME_LIMIT_MS, startTimer: timer.startTimer },
  );

  // Complete in a different order than source declaration.
  scenario.settle("delta");
  await flushMicrotasks();
  scenario.settle("beta");
  await flushMicrotasks();
  scenario.settle("gamma");

  const parallel = await pending;
  const combined = combineSearchResults(parallel);

  assert.equal(timer.calls, 1);
  assert.equal(timer.fired, false);
  assert.equal(timer.cleared, 1);
  assertSingleAppearance(parallel, SOURCE_NAMES);

  assert.deepEqual(
    parallel.found.map((entry) => [
      entry.source,
      entry.results.length,
      entry.more,
    ]),
    [
      ["gamma", 0, false],
      ["delta", 1, true],
    ],
  );
  assert.deepEqual(combined.skipped, [
    expectedSkippedEntry("alpha", "throw"),
    expectedSkippedEntry("beta", "limit"),
  ]);
  assert.deepEqual(combined.moreSources, ["delta"]);
  assert.equal(combined.results.length, 1);
  assert.deepEqual(combined.results[0].foundOn, ["delta"]);
  assert.equal(JSON.stringify(combined).includes("private"), false);
});
