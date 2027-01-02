import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";

const skipped = (source, reason) => ({ source, reason, message: reason });
const found = (source, results = []) => ({ source, results, more: false });
const report = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

const REASONS = [
  "timeout",
  "offline",
  "limit-reached",
  "sign-in-needed",
  "bad-response",
  "not-installed",
  "error",
];

function referenceSummarize(attempts) {
  const sources = [];
  const known = new Set();
  for (const attempt of attempts) {
    for (const entry of attempt.found) {
      if (!known.has(entry.source)) {
        known.add(entry.source);
        sources.push(entry.source);
      }
    }
    for (const entry of attempt.skipped) {
      if (!known.has(entry.source)) {
        known.add(entry.source);
        sources.push(entry.source);
      }
    }
  }

  return sources.flatMap((source) => {
    const stretches = [];
    let active;
    const finish = (endedBySuccess) => {
      if (!active) return;
      active.endedBySuccess = endedBySuccess;
      stretches.push(active);
      active = undefined;
    };

    attempts.forEach((attempt, index) => {
      const position = index + 1;
      const failure = attempt.skipped.find((entry) => entry.source === source);
      if (failure) {
        if (!active) {
          active = {
            firstAttempt: position,
            lastAttempt: position,
            endedBySuccess: false,
            reasonRuns: [
              {
                reason: failure.reason,
                firstAttempt: position,
                lastAttempt: position,
              },
            ],
          };
          return;
        }
        active.lastAttempt = position;
        const lastRun = active.reasonRuns.at(-1);
        if (lastRun.reason === failure.reason) {
          lastRun.lastAttempt = position;
        } else {
          active.reasonRuns.push({
            reason: failure.reason,
            firstAttempt: position,
            lastAttempt: position,
          });
        }
        return;
      }

      if (attempt.found.some((entry) => entry.source === source)) {
        finish(true);
      } else {
        finish(false);
      }
    });
    finish(false);

    return stretches.length === 0 ? [] : [{ source, stretches }];
  });
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

test("timeouts changing to limits stay in one stretch with separate reason runs", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report([], [skipped("alpha", "timeout")]),
    report([], [skipped("alpha", "timeout")]),
    report([], [skipped("alpha", "limit-reached")]),
    report([], [skipped("alpha", "limit-reached")]),
    report([found("alpha", [{ id: "1" }])]),
  ]);

  assert.deepEqual(summary, [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 4,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 2 },
            { reason: "limit-reached", firstAttempt: 3, lastAttempt: 4 },
          ],
        },
      ],
    },
  ]);
});

test("a successful empty response directly after a failure closes the stretch as recovered", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report([], [skipped("alpha", "timeout")]),
    report([found("alpha", [])]),
  ]);

  assert.deepEqual(summary, [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
        },
      ],
    },
  ]);
});

test("an omitted attempt before success closes the stretch as absent", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report([], [skipped("alpha", "timeout")]),
    report([], []),
    report([found("alpha", [{ id: "ok" }])]),
  ]);

  assert.deepEqual(summary, [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: false,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
        },
      ],
    },
  ]);
});

test("simultaneous failures and unfinished last stretch preserve first appearance order", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report(
      [found("healthy-first"), found("beta")],
      [skipped("alpha", "timeout"), skipped("beta", "offline")],
    ),
    report(
      [found("gamma")],
      [
        skipped("beta", "limit-reached"),
        skipped("alpha", "timeout"),
        skipped("gamma", "bad-response"),
      ],
    ),
  ]);

  assert.deepEqual(summary, [
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "offline", firstAttempt: 1, lastAttempt: 1 },
            { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
          ],
        },
      ],
    },
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "gamma",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "bad-response", firstAttempt: 2, lastAttempt: 2 },
          ],
        },
      ],
    },
  ]);
});

test("multiple entries for one source in a report keep skipped precedence and first reason", () => {
  const summary = summarizeParallelRetryFailureRuns([
    report([], [skipped("alpha", "timeout"), skipped("alpha", "offline")]),
    report(
      [found("alpha", [{ id: "1" }]), found("alpha", [{ id: "2" }])],
      [skipped("alpha", "limit-reached"), skipped("alpha", "bad-response")],
    ),
    report([found("alpha", []), found("alpha", [{ id: "3" }])]),
  ]);

  assert.deepEqual(summary, [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 2,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
          ],
        },
      ],
    },
  ]);
});

test("empty history and healthy-only sources produce no failure stretches", () => {
  assert.deepEqual(summarizeParallelRetryFailureRuns([]), []);
  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([found("a"), found("b")]),
      report([found("b"), found("a", [{ id: "1" }])]),
    ]),
    [],
  );
});

test("generated small histories match the straightforward reference", () => {
  const rng = makeRng(0x5eed2027);
  const pool = ["s0", "s1", "s2", "s3", "s4", "s5"];

  for (let trial = 0; trial < 250; trial += 1) {
    const attemptCount = Math.floor(rng() * 9);
    const sourceCount = Math.floor(rng() * (pool.length + 1));
    const attempts = [];

    for (let i = 0; i < attemptCount; i += 1) {
      const foundCount = Math.floor(rng() * 5);
      const skippedCount = Math.floor(rng() * 5);
      const foundEntries = [];
      const skippedEntries = [];

      for (let f = 0; f < foundCount; f += 1) {
        if (sourceCount === 0) break;
        const source = pool[Math.floor(rng() * sourceCount)];
        const results = rng() < 0.5 ? [] : [{ id: `${i}-${f}` }];
        foundEntries.push(found(source, results));
      }

      for (let s = 0; s < skippedCount; s += 1) {
        if (sourceCount === 0) break;
        const source = pool[Math.floor(rng() * sourceCount)];
        const reason = REASONS[Math.floor(rng() * REASONS.length)];
        skippedEntries.push(skipped(source, reason));
      }

      attempts.push(report(foundEntries, skippedEntries));
    }

    assert.deepEqual(
      summarizeParallelRetryFailureRuns(attempts),
      referenceSummarize(attempts),
      `mismatch on trial ${trial}`,
    );
  }
});

test("sparse histories are traversed once without rescanning per source", () => {
  const sourceCount = 120;
  const attemptsPerSource = 3;
  const attemptCount = sourceCount * attemptsPerSource;
  let foundReads = 0;
  let skippedReads = 0;

  const attempts = Array.from({ length: attemptCount }, (_, index) => {
    const sourceIndex = index % sourceCount;
    const round = Math.floor(index / sourceCount);
    const source = `s-${sourceIndex}`;
    const foundEntries = round === 2 ? [found(source)] : [];
    const skippedEntries =
      round === 0
        ? [skipped(source, "timeout")]
        : round === 1
          ? [skipped(source, "limit-reached")]
          : [];

    return {
      get found() {
        foundReads += 1;
        return foundEntries;
      },
      get skipped() {
        skippedReads += 1;
        return skippedEntries;
      },
    };
  });

  const summary = summarizeParallelRetryFailureRuns(attempts);

  assert.equal(summary.length, sourceCount);
  assert.deepEqual(summary[0], {
    source: "s-0",
    stretches: [
      {
        firstAttempt: 1,
        lastAttempt: 1,
        endedBySuccess: false,
        reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
      },
      {
        firstAttempt: sourceCount + 1,
        lastAttempt: sourceCount + 1,
        endedBySuccess: false,
        reasonRuns: [
          {
            reason: "limit-reached",
            firstAttempt: sourceCount + 1,
            lastAttempt: sourceCount + 1,
          },
        ],
      },
    ],
  });

  assert.ok(
    foundReads <= attemptCount * 2,
    `expected at most ${attemptCount * 2} found reads, got ${foundReads}`,
  );
  assert.ok(
    skippedReads <= attemptCount * 2,
    `expected at most ${attemptCount * 2} skipped reads, got ${skippedReads}`,
  );
});
