import assert from "node:assert/strict";
import test from "node:test";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function makeTimer() {
  const scheduled = [];
  return {
    scheduled,
    startTimer(callback, ms) {
      const timer = { callback, ms, cleared: false };
      scheduled.push(timer);
      return () => {
        timer.cleared = true;
      };
    },
    fire(index = 0) {
      const timer = scheduled[index];
      assert.ok(timer, `expected timer ${index}`);
      timer.callback();
    },
  };
}

async function flushMicrotasks() {
  for (let index = 0; index < 5; index += 1) await Promise.resolve();
}

test("keeps absolute retryAt intact when it equals the local timeout duration", async () => {
  const retryAt = 10_100;
  const timeLimitMs = 100;
  const timer = makeTimer();
  const limited = deferred();
  const hanging = deferred();

  const pending = searchAllSources(
    [
      { source: "limited", search: () => limited.promise },
      {
        source: "empty",
        search: async () => ({ ok: true, results: [], more: false }),
      },
      { source: "slow", search: () => hanging.promise },
    ],
    "scripted query",
    { timeLimitMs, startTimer: timer.startTimer },
  );

  limited.resolve({
    ok: false,
    kind: "limit-reached",
    message: "provider supplied a detail",
    retryAt,
  });
  await flushMicrotasks();
  assert.equal(timer.scheduled.length, 1);
  assert.equal(timer.scheduled[0].ms, timeLimitMs);
  assert.equal(timer.scheduled[0].cleared, false);

  timer.fire();
  const result = await pending;
  assert.equal(timer.scheduled[0].cleared, true);
  assert.deepEqual(result.found, [
    { source: "empty", results: [], more: false },
  ]);
  assert.deepEqual(result.skipped, [
    {
      source: "limited",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt,
    },
    {
      source: "slow",
      reason: "timeout",
      message: "Source search timed out.",
    },
  ]);
  assert.equal(result.skipped[0].retryAt, retryAt);
  assert.equal(Object.hasOwn(result.skipped[1], "retryAt"), false);
});

test("keeps two absolute retry times associated with their sources across reversed completion", async () => {
  const retryTimes = { alpha: 20_250, beta: 20_900 };
  for (const order of [
    ["alpha", "beta"],
    ["beta", "alpha"],
  ]) {
    const timer = makeTimer();
    const answers = { alpha: deferred(), beta: deferred() };
    const pending = searchAllSources(
      [
        { source: "alpha", search: () => answers.alpha.promise },
        { source: "beta", search: () => answers.beta.promise },
      ],
      "scripted query",
      { timeLimitMs: 250, startTimer: timer.startTimer },
    );

    for (const source of order) {
      answers[source].resolve({
        ok: false,
        kind: "limit-reached",
        message: `${source} supplied detail`,
        retryAt: retryTimes[source],
      });
    }

    const result = await pending;
    assert.equal(timer.scheduled[0].ms, 250);
    assert.equal(timer.scheduled[0].cleared, true);
    assert.deepEqual(result.skipped, [
      {
        source: "alpha",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryTimes.alpha,
      },
      {
        source: "beta",
        reason: "limit-reached",
        message: "Source rate limit reached.",
        retryAt: retryTimes.beta,
      },
    ]);
  }
});

test("a source recovers without stale retry data while another remains limited", async () => {
  const retryAlpha = 30_400;
  const retryBeta = 30_800;
  const firstTimer = makeTimer();
  const firstAlpha = deferred();
  const firstBeta = deferred();
  const first = searchAllSources(
    [
      { source: "alpha", search: () => firstAlpha.promise },
      { source: "beta", search: () => firstBeta.promise },
    ],
    "scripted query",
    { timeLimitMs: 400, startTimer: firstTimer.startTimer },
  );

  firstBeta.resolve({
    ok: false,
    kind: "limit-reached",
    message: "beta detail",
    retryAt: retryBeta,
  });
  firstAlpha.resolve({
    ok: false,
    kind: "limit-reached",
    message: "alpha detail",
    retryAt: retryAlpha,
  });
  const firstResult = await first;
  assert.deepEqual(
    firstResult.skipped.map(({ source, reason, retryAt }) => [
      source,
      reason,
      retryAt,
    ]),
    [
      ["alpha", "limit-reached", retryAlpha],
      ["beta", "limit-reached", retryBeta],
    ],
  );

  const retryTimer = makeTimer();
  const recovered = deferred();
  const stillLimited = deferred();
  const retry = searchAllSources(
    [
      { source: "alpha", search: () => recovered.promise },
      { source: "beta", search: () => stillLimited.promise },
    ],
    "scripted query",
    { timeLimitMs: 400, startTimer: retryTimer.startTimer },
  );
  recovered.resolve({ ok: true, results: [{ id: "recovered" }], more: false });
  stillLimited.resolve({
    ok: false,
    kind: "limit-reached",
    message: "beta remains limited",
    retryAt: retryBeta,
  });

  const retried = await retry;
  assert.equal(retryTimer.scheduled[0].cleared, true);
  assert.deepEqual(retried.found, [
    { source: "alpha", results: [{ id: "recovered" }], more: false },
  ]);
  assert.deepEqual(retried.skipped, [
    {
      source: "beta",
      reason: "limit-reached",
      message: "Source rate limit reached.",
      retryAt: retryBeta,
    },
  ]);
  assert.equal(
    retried.skipped.some(({ source }) => source === "alpha"),
    false,
  );
  assert.equal(Object.hasOwn(retried.found[0], "retryAt"), false);
});

test("scripted retry attempts before, at, and after retryAt use the injected deadline timer", async () => {
  const retryAt = 40_000;
  const attempts = [
    { now: retryAt - 1, answer: "limited" },
    { now: retryAt, answer: "success" },
    { now: retryAt + 1, answer: "success" },
  ];

  for (const { now, answer } of attempts) {
    const timer = makeTimer();
    const pendingSource = deferred();
    const resultPromise = searchAllSources(
      [
        {
          source: "scripted",
          search: () =>
            answer === "limited"
              ? Promise.resolve({
                  ok: false,
                  kind: "limit-reached",
                  message: "scripted limit",
                  retryAt,
                })
              : Promise.resolve({
                  ok: true,
                  results: [{ id: `at-${now}` }],
                  more: false,
                }),
        },
        { source: "pending", search: () => pendingSource.promise },
      ],
      { now },
      { timeLimitMs: 200, startTimer: timer.startTimer },
    );

    await flushMicrotasks();
    assert.equal(timer.scheduled[0].ms, 200);
    timer.fire();
    const result = await resultPromise;
    assert.equal(timer.scheduled[0].cleared, true);

    if (answer === "limited") {
      assert.deepEqual(result.skipped, [
        {
          source: "scripted",
          reason: "limit-reached",
          message: "Source rate limit reached.",
          retryAt,
        },
        {
          source: "pending",
          reason: "timeout",
          message: "Source search timed out.",
        },
      ]);
    } else {
      assert.deepEqual(result.found, [
        { source: "scripted", results: [{ id: `at-${now}` }], more: false },
      ]);
      assert.equal(result.skipped[0].source, "pending");
      assert.equal(result.skipped[0].reason, "timeout");
      assert.equal(Object.hasOwn(result.found[0], "retryAt"), false);
    }
  }
});
