import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";
import { summarizeSearchFailureRecoveryStreaks } from "../packages/core/src/search-failure-recovery-streaks.ts";

const answer = (results, more = false) => ({ ok: true, results, more });
const limited = (retryAt) => ({
  ok: false,
  kind: "limit-reached",
  message: "Connector says to wait",
  retryAt,
});
const limitSkip = (source, retryAt) => ({
  source,
  reason: "limit-reached",
  message: "Source rate limit reached.",
  retryAt,
});
const offline = {
  source: "catalog",
  reason: "offline",
  message: "Source is offline.",
};
const timeout = {
  source: "archive",
  reason: "timeout",
  message: "Source search timed out.",
};

function answered(source, resultCount, more = false) {
  return {
    source,
    latestOutcome: { kind: "answered", resultCount, more },
    consecutiveFailures: 0,
    failureReasons: [],
  };
}

function failed(failure, ...failureReasons) {
  return {
    source: failure.source,
    latestOutcome: { kind: "failed", failure },
    consecutiveFailures: failureReasons.length,
    failureReasons,
  };
}

test("parallel retries preserve a missing source's streak until it answers, separately for each query", async () => {
  const requests = new Map();
  const sources = ["steady", "catalog", "archive"].map((source) => ({
    source,
    search({ text }, signal) {
      const { promise, resolve } = Promise.withResolvers();
      requests.set(source, { text, signal, resolve });
      return promise;
    },
  }));

  function start(text, active = sources) {
    requests.clear();
    let deadline;
    const result = searchAllSources(
      active,
      { text },
      {
        timeLimitMs: 25,
        startTimer(callback, ms) {
          assert.equal(ms, 25);
          deadline = callback;
          return () => {
            deadline = undefined;
          };
        },
      },
    );
    // All active connectors must start before any of them can answer.
    assert.deepEqual(
      Array.from(requests, ([name, call]) => [name, call.text]),
      active.map(({ source }) => [source, text]),
    );
    return {
      ...Object.fromEntries(requests),
      result,
      expire() {
        deadline();
        assert.equal(deadline, undefined);
      },
    };
  }

  const query = "check links";
  const first = start(query);
  first.archive.resolve(limited(1_800_000_010_000));
  first.catalog.resolve({ ok: false, kind: "offline", message: "Unreachable" });
  first.steady.resolve(answer(["one"], true));
  const initial = await first.result;
  const archiveLimit = limitSkip("archive", 1_800_000_010_000);
  assert.deepEqual(initial, {
    found: [{ source: "steady", results: ["one"], more: true }],
    skipped: [offline, archiveLimit],
  });
  assert.deepEqual(summarizeSearchFailureRecoveryStreaks([[initial]]), [
    {
      sources: [
        answered("steady", 1, true),
        failed(offline, "offline"),
        failed(archiveLimit, "limit-reached"),
      ],
    },
  ]);

  const second = start(query);
  second.archive.resolve(answer([]));
  second.steady.resolve(answer(["two", "three"]));
  second.catalog.resolve(limited(1_800_000_020_000));
  const retry = await second.result;
  const catalogLimit = limitSkip("catalog", 1_800_000_020_000);
  assert.deepEqual(retry, {
    found: [
      { source: "steady", results: ["two", "three"], more: false },
      { source: "archive", results: [], more: false },
    ],
    skipped: [catalogLimit],
  });
  const streak = failed(catalogLimit, "offline", "limit-reached");
  assert.deepEqual(summarizeSearchFailureRecoveryStreaks([[initial, retry]]), [
    { sources: [answered("steady", 2), streak, answered("archive", 0)] },
  ]);

  const [steady, catalog, archive] = sources;
  const third = start(query, [archive, steady]);
  third.steady.resolve(answer(["four"]));
  await setImmediate();
  assert.equal(await Promise.race([third.result, "pending"]), "pending");
  assert.equal(third.archive.signal.aborted, false);
  third.expire();
  const hiatus = await third.result;
  assert.equal(third.archive.signal.aborted, true);
  assert.equal(third.steady.signal.aborted, false);
  assert.deepEqual(hiatus, {
    found: [{ source: "steady", results: ["four"], more: false }],
    skipped: [timeout],
  });

  const other = start("check images");
  other.catalog.resolve({
    ok: false,
    kind: "offline",
    message: "No connection",
  });
  other.archive.resolve(answer(["image"], true));
  other.steady.resolve(answer(["thumbnail"]));
  const images = await other.result;
  assert.deepEqual(images, {
    found: [
      { source: "steady", results: ["thumbnail"], more: false },
      { source: "archive", results: ["image"], more: true },
    ],
    skipped: [offline],
  });
  const histories = [[initial, retry, hiatus], [images]];
  const summaries = summarizeSearchFailureRecoveryStreaks(histories);
  const imageSummary = {
    sources: [
      answered("steady", 1),
      answered("archive", 1, true),
      failed(offline, "offline"),
    ],
  };
  assert.deepEqual(summaries, [
    { sources: [answered("steady", 1), streak, failed(timeout, "timeout")] },
    imageSummary,
  ]);
  const snapshot = structuredClone({ histories, summaries });

  const fourth = start(query, [catalog, steady, archive]);
  fourth.catalog.resolve(limited(1_800_000_030_000));
  fourth.steady.resolve(answer(["five"]));
  fourth.archive.resolve(answer(["back"]));
  const resumed = await fourth.result;
  const nextLimit = limitSkip("catalog", 1_800_000_030_000);
  assert.deepEqual(resumed, {
    found: [
      { source: "steady", results: ["five"], more: false },
      { source: "archive", results: ["back"], more: false },
    ],
    skipped: [nextLimit],
  });
  const attempts = [...histories[0], resumed];
  assert.deepEqual(summarizeSearchFailureRecoveryStreaks([attempts]), [
    {
      sources: [
        answered("steady", 1),
        failed(nextLimit, "offline", "limit-reached", "limit-reached"),
        answered("archive", 1),
      ],
    },
  ]);

  const fifth = start(query);
  fifth.catalog.resolve(answer(["six", "seven"], true));
  fifth.steady.resolve(answer(["eight"]));
  fifth.archive.resolve(answer([]));
  const recovered = await fifth.result;
  assert.deepEqual(recovered, {
    found: [
      { source: "steady", results: ["eight"], more: false },
      { source: "catalog", results: ["six", "seven"], more: true },
      { source: "archive", results: [], more: false },
    ],
    skipped: [],
  });
  const finalHistories = [[...attempts, recovered], [images]];
  const finalSummaries = summarizeSearchFailureRecoveryStreaks(finalHistories);
  assert.deepEqual(finalSummaries, [
    {
      sources: [
        answered("steady", 1),
        answered("catalog", 2, true),
        answered("archive", 0),
      ],
    },
    imageSummary,
  ]);

  // The abandoned archive request ignores its abort and answers after recovery.
  third.archive.resolve(answer(["too late"], true));
  await setImmediate();
  assert.deepEqual({ histories, summaries }, snapshot);
  assert.deepEqual(
    summarizeSearchFailureRecoveryStreaks(histories),
    snapshot.summaries,
  );
  assert.deepEqual(
    summarizeSearchFailureRecoveryStreaks(finalHistories),
    finalSummaries,
  );
});
