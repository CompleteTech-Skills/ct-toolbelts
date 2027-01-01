import assert from "node:assert/strict";
import test from "node:test";
import {
  UnexpectedRequestError,
  checkListing,
  requestJson,
} from "../packages/connectors/src/connector-contract.ts";
import { createReplayFetch } from "../packages/connectors/src/replay-fetch.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const SHARED_URL = "https://shared.example/api/search?q=lint";
const HEALTHY_A_URL = "https://alpha.example/api/search?q=lint";
const HEALTHY_B_URL = "https://beta.example/api/search?q=lint";
const SLOW_A_URL = "https://slow-alpha.example/api/search?q=lint";
const SLOW_B_URL = "https://slow-beta.example/api/search?q=lint";
const TIMEOUT_MESSAGE = "Source search timed out.";
const ERROR_MESSAGE = "Source search failed.";
const DEADLINE_MS = 250;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function deepFreeze(value) {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function createFakeTimers() {
  let nextId = 1;
  let now = 0;
  const active = new Map();

  const startTimer = (callback, ms) => {
    const id = nextId++;
    active.set(id, { callback, dueAt: now + ms });
    return () => {
      active.delete(id);
    };
  };

  const advanceBy = (ms) => {
    now += ms;
    const due = [...active.entries()]
      .filter(([, entry]) => entry.dueAt <= now)
      .sort((a, b) => a[1].dueAt - b[1].dueAt);
    for (const [id, entry] of due) {
      if (!active.delete(id)) continue;
      entry.callback();
    }
  };

  return {
    startTimer,
    advanceBy,
    activeCount: () => active.size,
  };
}

function makeListing(source, name, id) {
  return {
    source,
    name,
    listingUrl: `https://${source}/items/${id}`,
    scores: [{ label: "relevance", value: 90, max: 100 }],
  };
}

function makeExchange(url, source, name, id) {
  return {
    request: { method: "GET", url, auth: "none" },
    response: {
      status: 200,
      headers: { "content-type": "application/json", "x-replay-id": id },
      body: { items: [makeListing(source, name, id)] },
    },
  };
}

function createControlledReplaySource({
  source,
  url,
  replay,
  gateBeforeFetch,
  gateAfterFetch,
}) {
  let calls = 0;
  let unexpectedErrors = 0;
  const signals = [];

  const fetchLike = async (requestUrl, init) => {
    calls += 1;
    signals.push(init.signal);
    const gate = gateBeforeFetch?.();
    if (gate) await gate;

    let response;
    try {
      response = await replay(requestUrl, init);
    } catch (error) {
      if (error instanceof UnexpectedRequestError) unexpectedErrors += 1;
      throw error;
    }

    const afterGate = gateAfterFetch?.();
    if (afterGate) await afterGate;
    return response;
  };

  return {
    connector: {
      source,
      async search(_input, signal) {
        const answer = await requestJson(fetchLike, url, {
          now: () => 0,
          signal,
        });
        if (!answer.ok) return answer;
        const rawItems =
          typeof answer.body === "object" &&
          answer.body !== null &&
          Array.isArray(answer.body.items)
            ? answer.body.items
            : [];
        const results = rawItems
          .map((item) => checkListing(item))
          .filter((item) => item !== null);
        return { ok: true, results, more: false };
      },
    },
    getCalls: () => calls,
    getUnexpectedErrors: () => unexpectedErrors,
    getSignals: () => signals,
  };
}

function assertProgressMatchesSummary(events, summary) {
  const seen = new Set();
  const foundBySource = new Map();
  const skippedBySource = new Map();

  for (const event of events) {
    assert.equal(seen.has(event.source), false, `duplicate ${event.source}`);
    seen.add(event.source);
    if (event.status === "found") {
      foundBySource.set(event.source, {
        source: event.source,
        results: event.results,
        more: event.more,
      });
    } else {
      assert.equal(event.status, "skipped");
      const entry = {
        source: event.source,
        reason: event.reason,
        message: event.message,
      };
      if (event.retryAt !== undefined) entry.retryAt = event.retryAt;
      skippedBySource.set(event.source, entry);
    }
  }

  assert.equal(
    seen.size,
    summary.found.length + summary.skipped.length,
    "notification count must match summary source count",
  );
  assert.deepEqual(
    summary.found.map((item) => foundBySource.get(item.source)),
    summary.found,
  );
  assert.deepEqual(
    summary.skipped.map((item) => skippedBySource.get(item.source)),
    summary.skipped,
  );
}

async function runExhaustedOverlapScenario(winner) {
  const loser = winner === "a" ? "b" : "a";
  const timers = createFakeTimers();

  const sharedReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SHARED_URL, "shared.example", "Shared Warmup", "s-1"),
        makeExchange(SHARED_URL, "shared.example", "Shared Last", "s-2"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );

  // Consume the first exchange so only the last matching response remains.
  const warmupResponse = await sharedReplay(SHARED_URL, {
    method: "GET",
    headers: {},
    redirect: "error",
  });
  assert.equal(warmupResponse.headers.get("x-replay-id"), "s-1");
  assert.equal(sharedReplay.remainingCount, 1);
  assert.deepEqual(sharedReplay.remainingPositions, [2]);

  const sharedGates = [deferred(), deferred()];
  let sharedDispatch = 0;
  const shared = createControlledReplaySource({
    source: "shared.example",
    url: SHARED_URL,
    replay: sharedReplay,
    gateBeforeFetch: () => {
      const gate = sharedGates[sharedDispatch];
      sharedDispatch += 1;
      return gate?.promise;
    },
  });

  const healthyAReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(HEALTHY_A_URL, "alpha.example", "Alpha Healthy", "a-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const healthyBReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(HEALTHY_B_URL, "beta.example", "Beta Healthy", "b-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const slowAReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SLOW_A_URL, "slow-alpha.example", "Alpha Late", "sa-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const slowBReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SLOW_B_URL, "slow-beta.example", "Beta Late", "sb-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );

  const healthyAGate = deferred();
  const healthyBGate = deferred();
  const slowAGate = deferred();
  const slowBGate = deferred();

  const healthyA = createControlledReplaySource({
    source: "alpha.example",
    url: HEALTHY_A_URL,
    replay: healthyAReplay,
    gateAfterFetch: () => healthyAGate.promise,
  });
  const healthyB = createControlledReplaySource({
    source: "beta.example",
    url: HEALTHY_B_URL,
    replay: healthyBReplay,
    gateAfterFetch: () => healthyBGate.promise,
  });
  const slowA = createControlledReplaySource({
    source: "slow-alpha.example",
    url: SLOW_A_URL,
    replay: slowAReplay,
    gateAfterFetch: () => slowAGate.promise,
  });
  const slowB = createControlledReplaySource({
    source: "slow-beta.example",
    url: SLOW_B_URL,
    replay: slowBReplay,
    gateAfterFetch: () => slowBGate.promise,
  });

  const eventsA = [];
  const eventsB = [];

  const searchA = searchAllSources(
    [shared.connector, healthyA.connector, slowA.connector],
    "lint",
    {
      timeLimitMs: DEADLINE_MS,
      startTimer: timers.startTimer,
      onSource: (outcome) => eventsA.push(outcome),
    },
  );
  const searchB = searchAllSources(
    [shared.connector, healthyB.connector, slowB.connector],
    "lint",
    {
      timeLimitMs: DEADLINE_MS,
      startTimer: timers.startTimer,
      onSource: (outcome) => eventsB.push(outcome),
    },
  );

  await flush();
  assert.equal(timers.activeCount(), 2);
  assert.equal(shared.getCalls(), 2);
  assert.equal(healthyA.getCalls(), 1);
  assert.equal(healthyB.getCalls(), 1);
  assert.equal(slowA.getCalls(), 1);
  assert.equal(slowB.getCalls(), 1);
  assert.deepEqual(eventsA, []);
  assert.deepEqual(eventsB, []);

  // Release healthy sources first and verify progressive updates arrive before shared/timeout.
  healthyAGate.resolve();
  healthyBGate.resolve();
  await flush();
  assert.deepEqual(
    eventsA.map((e) => [e.status, e.source]),
    [["found", "alpha.example"]],
  );
  assert.deepEqual(
    eventsB.map((e) => [e.status, e.source]),
    [["found", "beta.example"]],
  );

  // Release the chosen winner's shared gate first, then the loser's gate.
  const winnerGateIndex = winner === "a" ? 0 : 1;
  const loserGateIndex = loser === "a" ? 0 : 1;
  sharedGates[winnerGateIndex].resolve();
  await flush();
  assert.equal(sharedReplay.remainingCount, 0);
  assert.deepEqual(sharedReplay.remainingPositions, []);
  assert.doesNotThrow(() => sharedReplay.assertComplete());

  const winnerEvents = winner === "a" ? eventsA : eventsB;
  const loserEvents = loser === "a" ? eventsA : eventsB;
  assert.equal(winnerEvents.length, 2);
  assert.equal(winnerEvents[1].status, "found");
  assert.equal(winnerEvents[1].source, "shared.example");
  assert.equal(loserEvents.length, 1);

  sharedGates[loserGateIndex].resolve();
  await flush();
  assert.equal(shared.getUnexpectedErrors(), 1);
  assert.equal(loserEvents.length, 2);
  assert.deepEqual(loserEvents[1], {
    status: "skipped",
    source: "shared.example",
    reason: "error",
    message: ERROR_MESSAGE,
  });

  // Neither slow source has timed out yet.
  assert.equal(timers.activeCount(), 2);
  assert.equal(slowA.getSignals()[0].aborted, false);
  assert.equal(slowB.getSignals()[0].aborted, false);

  // Fire the injected deadline and verify both slow sources abort and time out.
  timers.advanceBy(DEADLINE_MS);
  const [summaryA, summaryB] = await Promise.all([searchA, searchB]);
  assert.equal(timers.activeCount(), 0);
  assert.equal(slowA.getSignals()[0].aborted, true);
  assert.equal(slowB.getSignals()[0].aborted, true);

  const expectedSharedFound = {
    source: "shared.example",
    results: [makeListing("shared.example", "Shared Last", "s-2")],
    more: false,
  };
  const expectedSharedSkipped = {
    source: "shared.example",
    reason: "error",
    message: ERROR_MESSAGE,
  };
  const expectedA = {
    found:
      winner === "a"
        ? [
            expectedSharedFound,
            {
              source: "alpha.example",
              results: [makeListing("alpha.example", "Alpha Healthy", "a-1")],
              more: false,
            },
          ]
        : [
            {
              source: "alpha.example",
              results: [makeListing("alpha.example", "Alpha Healthy", "a-1")],
              more: false,
            },
          ],
    skipped:
      winner === "a"
        ? [
            {
              source: "slow-alpha.example",
              reason: "timeout",
              message: TIMEOUT_MESSAGE,
            },
          ]
        : [
            expectedSharedSkipped,
            {
              source: "slow-alpha.example",
              reason: "timeout",
              message: TIMEOUT_MESSAGE,
            },
          ],
  };
  const expectedB = {
    found:
      winner === "b"
        ? [
            expectedSharedFound,
            {
              source: "beta.example",
              results: [makeListing("beta.example", "Beta Healthy", "b-1")],
              more: false,
            },
          ]
        : [
            {
              source: "beta.example",
              results: [makeListing("beta.example", "Beta Healthy", "b-1")],
              more: false,
            },
          ],
    skipped:
      winner === "b"
        ? [
            {
              source: "slow-beta.example",
              reason: "timeout",
              message: TIMEOUT_MESSAGE,
            },
          ]
        : [
            expectedSharedSkipped,
            {
              source: "slow-beta.example",
              reason: "timeout",
              message: TIMEOUT_MESSAGE,
            },
          ],
  };

  assert.deepEqual(summaryA, expectedA);
  assert.deepEqual(summaryB, expectedB);
  assertProgressMatchesSummary(eventsA, summaryA);
  assertProgressMatchesSummary(eventsB, summaryB);

  // Resolve late slow responses and confirm no extra requests, events, or timers appear.
  slowAGate.resolve();
  slowBGate.resolve();
  await flush();

  assert.equal(eventsA.length, 3);
  assert.equal(eventsB.length, 3);
  assert.equal(timers.activeCount(), 0);
  assert.equal(shared.getCalls(), 2);
  assert.equal(healthyA.getCalls(), 1);
  assert.equal(healthyB.getCalls(), 1);
  assert.equal(slowA.getCalls(), 1);
  assert.equal(slowB.getCalls(), 1);

  for (const replay of [
    sharedReplay,
    healthyAReplay,
    healthyBReplay,
    slowAReplay,
    slowBReplay,
  ]) {
    assert.equal(replay.remainingCount, 0);
    assert.deepEqual(replay.remainingPositions, []);
    assert.doesNotThrow(() => replay.assertComplete());
  }
}

test("overlapping searches sharing an exhausted sequential source isolate failure and timeout", async () => {
  await runExhaustedOverlapScenario("a");
});

test("reversing shared source scheduling swaps which overlapping search wins the last response", async () => {
  await runExhaustedOverlapScenario("b");
});

test("replaying overlapping searches with fresh sequential fixtures recovers both shared responses", async () => {
  const timers = createFakeTimers();

  const sharedReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SHARED_URL, "shared.example", "Shared Recovery A", "r-1"),
        makeExchange(SHARED_URL, "shared.example", "Shared Recovery B", "r-2"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const healthyAReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(HEALTHY_A_URL, "alpha.example", "Alpha Healthy", "ra-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const healthyBReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(HEALTHY_B_URL, "beta.example", "Beta Healthy", "rb-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const slowAReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SLOW_A_URL, "slow-alpha.example", "Alpha Late", "rsa-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );
  const slowBReplay = createReplayFetch(
    deepFreeze({
      exchanges: [
        makeExchange(SLOW_B_URL, "slow-beta.example", "Beta Late", "rsb-1"),
      ],
    }),
    { mode: "sequential", trackCompletion: true },
  );

  const sharedGates = [deferred(), deferred()];
  let sharedDispatch = 0;
  const shared = createControlledReplaySource({
    source: "shared.example",
    url: SHARED_URL,
    replay: sharedReplay,
    gateBeforeFetch: () => {
      const gate = sharedGates[sharedDispatch];
      sharedDispatch += 1;
      return gate?.promise;
    },
  });
  const healthyA = createControlledReplaySource({
    source: "alpha.example",
    url: HEALTHY_A_URL,
    replay: healthyAReplay,
  });
  const healthyB = createControlledReplaySource({
    source: "beta.example",
    url: HEALTHY_B_URL,
    replay: healthyBReplay,
  });
  const slowAGate = deferred();
  const slowBGate = deferred();
  const slowA = createControlledReplaySource({
    source: "slow-alpha.example",
    url: SLOW_A_URL,
    replay: slowAReplay,
    gateAfterFetch: () => slowAGate.promise,
  });
  const slowB = createControlledReplaySource({
    source: "slow-beta.example",
    url: SLOW_B_URL,
    replay: slowBReplay,
    gateAfterFetch: () => slowBGate.promise,
  });

  const eventsA = [];
  const eventsB = [];
  const searchA = searchAllSources(
    [shared.connector, healthyA.connector, slowA.connector],
    "lint",
    {
      timeLimitMs: DEADLINE_MS,
      startTimer: timers.startTimer,
      onSource: (outcome) => eventsA.push(outcome),
    },
  );
  const searchB = searchAllSources(
    [shared.connector, healthyB.connector, slowB.connector],
    "lint",
    {
      timeLimitMs: DEADLINE_MS,
      startTimer: timers.startTimer,
      onSource: (outcome) => eventsB.push(outcome),
    },
  );

  await flush();
  sharedGates[0].resolve();
  await flush();
  assert.equal(sharedReplay.remainingCount, 1);
  assert.deepEqual(sharedReplay.remainingPositions, [2]);

  sharedGates[1].resolve();
  await flush();
  assert.equal(shared.getUnexpectedErrors(), 0);
  assert.equal(sharedReplay.remainingCount, 0);
  assert.deepEqual(sharedReplay.remainingPositions, []);

  timers.advanceBy(DEADLINE_MS);
  const [summaryA, summaryB] = await Promise.all([searchA, searchB]);
  assert.equal(timers.activeCount(), 0);
  assert.equal(slowA.getSignals()[0].aborted, true);
  assert.equal(slowB.getSignals()[0].aborted, true);

  assert.deepEqual(summaryA, {
    found: [
      {
        source: "shared.example",
        results: [makeListing("shared.example", "Shared Recovery A", "r-1")],
        more: false,
      },
      {
        source: "alpha.example",
        results: [makeListing("alpha.example", "Alpha Healthy", "ra-1")],
        more: false,
      },
    ],
    skipped: [
      {
        source: "slow-alpha.example",
        reason: "timeout",
        message: TIMEOUT_MESSAGE,
      },
    ],
  });
  assert.deepEqual(summaryB, {
    found: [
      {
        source: "shared.example",
        results: [makeListing("shared.example", "Shared Recovery B", "r-2")],
        more: false,
      },
      {
        source: "beta.example",
        results: [makeListing("beta.example", "Beta Healthy", "rb-1")],
        more: false,
      },
    ],
    skipped: [
      {
        source: "slow-beta.example",
        reason: "timeout",
        message: TIMEOUT_MESSAGE,
      },
    ],
  });

  assertProgressMatchesSummary(eventsA, summaryA);
  assertProgressMatchesSummary(eventsB, summaryB);

  slowAGate.resolve();
  slowBGate.resolve();
  await flush();

  assert.equal(eventsA.length, 3);
  assert.equal(eventsB.length, 3);
  assert.equal(timers.activeCount(), 0);
  assert.equal(shared.getCalls(), 2);
  assert.equal(healthyA.getCalls(), 1);
  assert.equal(healthyB.getCalls(), 1);
  assert.equal(slowA.getCalls(), 1);
  assert.equal(slowB.getCalls(), 1);

  for (const replay of [
    sharedReplay,
    healthyAReplay,
    healthyBReplay,
    slowAReplay,
    slowBReplay,
  ]) {
    assert.equal(replay.remainingCount, 0);
    assert.deepEqual(replay.remainingPositions, []);
    assert.doesNotThrow(() => replay.assertComplete());
  }
});
