import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";

const skipped = (source, reason) => ({ source, reason, message: reason });
const found = (source, results = []) => ({ source, results, more: false });
const report = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

function referenceSummarize(attempts) {
  const sources = [];
  const seen = new Set();
  for (const attempt of attempts) {
    for (const entry of attempt.found) {
      if (!seen.has(entry.source)) {
        seen.add(entry.source);
        sources.push(entry.source);
      }
    }
    for (const entry of attempt.skipped) {
      if (!seen.has(entry.source)) {
        seen.add(entry.source);
        sources.push(entry.source);
      }
    }
  }

  const output = [];
  for (const source of sources) {
    const stretches = [];
    let active;

    const finish = (endedBySuccess) => {
      if (!active) return;
      active.endedBySuccess = endedBySuccess;
      stretches.push(active);
      active = undefined;
    };

    for (let index = 0; index < attempts.length; index += 1) {
      const attemptNumber = index + 1;
      const attempt = attempts[index];
      const failure = attempt.skipped.find((entry) => entry.source === source);
      if (failure) {
        if (!active) {
          active = {
            firstAttempt: attemptNumber,
            lastAttempt: attemptNumber,
            endedBySuccess: false,
            reasonRuns: [
              {
                reason: failure.reason,
                firstAttempt: attemptNumber,
                lastAttempt: attemptNumber,
              },
            ],
          };
        } else {
          active.lastAttempt = attemptNumber;
          const tail = active.reasonRuns[active.reasonRuns.length - 1];
          if (tail.reason === failure.reason) {
            tail.lastAttempt = attemptNumber;
          } else {
            active.reasonRuns.push({
              reason: failure.reason,
              firstAttempt: attemptNumber,
              lastAttempt: attemptNumber,
            });
          }
        }
        continue;
      }

      if (attempt.found.some((entry) => entry.source === source)) {
        finish(true);
      } else {
        finish(false);
      }
    }
    finish(false);

    if (stretches.length > 0) {
      output.push({ source, stretches });
    }
  }
  return output;
}

function makeRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test("alternating timeouts and limits stay in one stretch with separate reason runs", () => {
  const result = summarizeParallelRetryFailureRuns([
    report([], [skipped("alpha", "timeout")]),
    report([], [skipped("alpha", "limit-reached")]),
    report([], [skipped("alpha", "timeout")]),
    report([], [skipped("alpha", "timeout")]),
    report([], [skipped("alpha", "limit-reached")]),
    report([found("alpha")]),
  ]);

  assert.deepEqual(result, [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 5,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
            { reason: "timeout", firstAttempt: 3, lastAttempt: 4 },
            { reason: "limit-reached", firstAttempt: 5, lastAttempt: 5 },
          ],
        },
      ],
    },
  ]);
});

test("source appearing only late keeps original attempt numbers and first appearance order", () => {
  const result = summarizeParallelRetryFailureRuns([
    report(
      [found("early-ok", [{ id: "1" }])],
      [skipped("first-fail", "timeout")],
    ),
    report([found("first-fail")], []),
    report([], []),
    report([], [skipped("late-source", "offline")]),
    report(
      [],
      [skipped("late-source", "offline"), skipped("early-ok", "limit-reached")],
    ),
  ]);

  assert.deepEqual(result, [
    {
      source: "early-ok",
      stretches: [
        {
          firstAttempt: 5,
          lastAttempt: 5,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 5, lastAttempt: 5 },
          ],
        },
      ],
    },
    {
      source: "first-fail",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
        },
      ],
    },
    {
      source: "late-source",
      stretches: [
        {
          firstAttempt: 4,
          lastAttempt: 5,
          endedBySuccess: false,
          reasonRuns: [{ reason: "offline", firstAttempt: 4, lastAttempt: 5 }],
        },
      ],
    },
  ]);
});

test("distinguishes omitted source from empty successful page when ending stretches", () => {
  const result = summarizeParallelRetryFailureRuns([
    report([], [skipped("omitted", "timeout"), skipped("empty-ok", "timeout")]),
    report([found("empty-ok", [])], []),
    report(
      [],
      [
        skipped("omitted", "limit-reached"),
        skipped("empty-ok", "limit-reached"),
      ],
    ),
  ]);

  assert.deepEqual(result, [
    {
      source: "omitted",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: false,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
        },
        {
          firstAttempt: 3,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
    {
      source: "empty-ok",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
        },
        {
          firstAttempt: 3,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);
});

test("skipped source alongside partial findings keeps an unfinished final stretch", () => {
  const result = summarizeParallelRetryFailureRuns([
    report([found("peer-a", [{ id: "a1" }])], [skipped("flaky", "timeout")]),
    report([found("peer-b", [{ id: "b1" }])], [skipped("flaky", "timeout")]),
    report([found("peer-a", [])], [skipped("flaky", "limit-reached")]),
  ]);

  assert.deepEqual(result, [
    {
      source: "flaky",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 2 },
            { reason: "limit-reached", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);
});

test("duplicate skipped entries and same-attempt found keep the first failure", () => {
  const result = summarizeParallelRetryFailureRuns([
    report(
      [found("source", [{ id: "x" }])],
      [skipped("source", "timeout"), skipped("source", "offline")],
    ),
    report([found("source", [])], [skipped("source", "limit-reached")]),
  ]);

  assert.deepEqual(result, [
    {
      source: "source",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "timeout", firstAttempt: 1, lastAttempt: 1 },
            { reason: "limit-reached", firstAttempt: 2, lastAttempt: 2 },
          ],
        },
      ],
    },
  ]);
});

test("handles empty history and sources that only succeed", () => {
  assert.deepEqual(summarizeParallelRetryFailureRuns([]), []);
  assert.deepEqual(
    summarizeParallelRetryFailureRuns([
      report([found("healthy-a", [{ id: "1" }]), found("healthy-b", [])]),
      report([found("healthy-a", [])]),
    ]),
    [],
  );
});

test("matches independent reference over short generated histories", () => {
  const rng = makeRng(20270101);
  const sources = ["s0", "s1", "s2", "s3", "s4"];
  const reasons = [
    "timeout",
    "offline",
    "limit-reached",
    "error",
    "bad-response",
  ];

  for (let trial = 0; trial < 200; trial += 1) {
    const length = 1 + Math.floor(rng() * 12);
    const attempts = [];
    for (let i = 0; i < length; i += 1) {
      const foundEntries = [];
      const skippedEntries = [];
      for (const source of sources) {
        const roll = rng();
        if (roll < 0.25) {
          foundEntries.push(found(source, rng() < 0.5 ? [] : [{ id: `${i}` }]));
        } else if (roll < 0.5) {
          const reason = reasons[Math.floor(rng() * reasons.length)];
          skippedEntries.push(skipped(source, reason));
        } else if (roll < 0.55) {
          const reasonA = reasons[Math.floor(rng() * reasons.length)];
          const reasonB = reasons[Math.floor(rng() * reasons.length)];
          foundEntries.push(found(source, []));
          skippedEntries.push(skipped(source, reasonA));
          skippedEntries.push(skipped(source, reasonB));
        }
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

test("bounds report visits on a long sparse fixture", () => {
  const totalSources = 120;
  const totalAttempts = 600;
  let foundReads = 0;
  let skippedReads = 0;

  const attempts = [];
  for (let i = 0; i < totalAttempts; i += 1) {
    const foundEntries = [];
    const skippedEntries = [];
    const sourceIndex = i % totalSources;
    const source = `source-${sourceIndex}`;
    if (i < totalSources) {
      skippedEntries.push(
        skipped(source, i % 2 === 0 ? "timeout" : "limit-reached"),
      );
    } else if (i % 5 === 0) {
      skippedEntries.push(skipped(source, i % 2 === 0 ? "timeout" : "offline"));
    } else if (i % 5 === 1) {
      foundEntries.push(found(source, []));
    }

    attempts.push({
      get found() {
        foundReads += 1;
        return foundEntries;
      },
      get skipped() {
        skippedReads += 1;
        return skippedEntries;
      },
    });
  }

  const result = summarizeParallelRetryFailureRuns(attempts);
  assert.equal(result.length, totalSources);
  assert.equal(result[0].source, "source-0");
  assert.equal(result[totalSources - 1].source, `source-${totalSources - 1}`);
  assert.equal(result[0].stretches[0].firstAttempt, 1);
  assert.equal(
    result[totalSources - 1].stretches[0].firstAttempt,
    totalSources,
  );
  assert.ok(
    foundReads <= totalAttempts,
    `expected at most ${totalAttempts} found reads, got ${foundReads}`,
  );
  assert.ok(
    skippedReads <= totalAttempts,
    `expected at most ${totalAttempts} skipped reads, got ${skippedReads}`,
  );
});
