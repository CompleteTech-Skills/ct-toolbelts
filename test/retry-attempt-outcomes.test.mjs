import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchRetryEmptyRecoveries } from "../packages/core/src/parallel-retry-empty-recoveries.ts";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";
import {
  indexRetryAttempt,
  indexRetryAttempts,
} from "../packages/core/src/retry-attempt-outcomes.ts";

const found = (source, results = [], more = false) => ({
  source,
  results,
  more,
});

const skipped = (source, reason, message = reason, retryAt = undefined) => ({
  source,
  reason,
  message,
  ...(retryAt === undefined ? {} : { retryAt }),
});

const attempt = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

test("replays four sites through timeouts, omissions, changed reasons, empty success with more, and later results", () => {
  // Attempt 0 (1-based: 1): alpha times out, beta succeeds, gamma offline, delta rate-limited.
  // Attempt 1 (1-based: 2): alpha empty success with more=true, beta offline, gamma omitted, delta times out.
  // Attempt 2 (1-based: 3): alpha bad-response, beta omitted, gamma nonempty success, delta offline.
  // Attempt 3 (1-based: 4): alpha nonempty success, beta nonempty success, gamma omitted, delta nonempty success.
  const attempts = [
    attempt(
      [found("beta", [{ id: "beta-1" }], false)],
      [
        skipped("alpha", "timeout"),
        skipped("gamma", "offline"),
        skipped("delta", "limit-reached", "rate limited", 4000),
      ],
    ),
    attempt(
      [found("alpha", [], true)],
      [skipped("beta", "offline"), skipped("delta", "timeout")],
    ),
    attempt(
      [found("gamma", [{ id: "gamma-3" }], false)],
      [skipped("alpha", "bad-response"), skipped("delta", "offline")],
    ),
    attempt(
      [
        found("alpha", [{ id: "alpha-4" }], false),
        found("beta", [{ id: "beta-4" }], false),
        found("delta", [{ id: "delta-4" }], true),
      ],
      [],
    ),
  ];

  const snapshot = structuredClone(attempts);

  const recoveries = compareSearchRetryEmptyRecoveries(attempts);
  const failureRuns = summarizeParallelRetryFailureRuns(attempts);

  // Empty recovery report uses 0-based numbering and first-seen skipped order: alpha, gamma, delta, beta.
  assert.deepEqual(recoveries, [
    {
      source: "alpha",
      firstSkippedAttempt: 0,
      firstAnswer: {
        attempt: 1,
        status: "answered",
        empty: true,
        results: [],
        more: true,
      },
      firstNonemptyAnswer: {
        attempt: 3,
        status: "answered",
        empty: false,
        results: [{ id: "alpha-4" }],
        more: false,
      },
      history: [
        { attempt: 0, status: "skipped", reason: "timeout" },
        {
          attempt: 1,
          status: "answered",
          empty: true,
          results: [],
          more: true,
        },
        { attempt: 2, status: "skipped", reason: "bad-response" },
        {
          attempt: 3,
          status: "answered",
          empty: false,
          results: [{ id: "alpha-4" }],
          more: false,
        },
      ],
    },
    {
      source: "gamma",
      firstSkippedAttempt: 0,
      firstAnswer: {
        attempt: 2,
        status: "answered",
        empty: false,
        results: [{ id: "gamma-3" }],
        more: false,
      },
      firstNonemptyAnswer: {
        attempt: 2,
        status: "answered",
        empty: false,
        results: [{ id: "gamma-3" }],
        more: false,
      },
      history: [
        { attempt: 0, status: "skipped", reason: "offline" },
        { attempt: 1, status: "omitted" },
        {
          attempt: 2,
          status: "answered",
          empty: false,
          results: [{ id: "gamma-3" }],
          more: false,
        },
        { attempt: 3, status: "omitted" },
      ],
    },
    {
      source: "delta",
      firstSkippedAttempt: 0,
      firstAnswer: {
        attempt: 3,
        status: "answered",
        empty: false,
        results: [{ id: "delta-4" }],
        more: true,
      },
      firstNonemptyAnswer: {
        attempt: 3,
        status: "answered",
        empty: false,
        results: [{ id: "delta-4" }],
        more: true,
      },
      history: [
        { attempt: 0, status: "skipped", reason: "limit-reached" },
        { attempt: 1, status: "skipped", reason: "timeout" },
        { attempt: 2, status: "skipped", reason: "offline" },
        {
          attempt: 3,
          status: "answered",
          empty: false,
          results: [{ id: "delta-4" }],
          more: true,
        },
      ],
    },
    {
      source: "beta",
      firstSkippedAttempt: 1,
      firstAnswer: {
        attempt: 3,
        status: "answered",
        empty: false,
        results: [{ id: "beta-4" }],
        more: false,
      },
      firstNonemptyAnswer: {
        attempt: 3,
        status: "answered",
        empty: false,
        results: [{ id: "beta-4" }],
        more: false,
      },
      history: [
        { attempt: 1, status: "skipped", reason: "offline" },
        { attempt: 2, status: "omitted" },
        {
          attempt: 3,
          status: "answered",
          empty: false,
          results: [{ id: "beta-4" }],
          more: false,
        },
      ],
    },
  ]);

  // Failure runs report uses 1-based numbering and first-seen found-then-skipped order: beta, alpha, gamma, delta.
  assert.deepEqual(failureRuns, [
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [{ reason: "offline", firstAttempt: 2, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "alpha",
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
          endedBySuccess: true,
          reasonRuns: [
            { reason: "bad-response", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
    {
      source: "gamma",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 1,
          endedBySuccess: false,
          reasonRuns: [{ reason: "offline", firstAttempt: 1, lastAttempt: 1 }],
        },
      ],
    },
    {
      source: "delta",
      stretches: [
        {
          firstAttempt: 1,
          lastAttempt: 3,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "limit-reached", firstAttempt: 1, lastAttempt: 1 },
            { reason: "timeout", firstAttempt: 2, lastAttempt: 2 },
            { reason: "offline", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);

  // Same empty success with more=true ends alpha's first stretch and appears as alpha's firstAnswer.
  assert.equal(failureRuns[1].stretches[0].endedBySuccess, true);
  assert.equal(failureRuns[1].stretches[0].lastAttempt, 1);
  assert.deepEqual(recoveries[0].firstAnswer, {
    attempt: 1,
    status: "answered",
    empty: true,
    results: [],
    more: true,
  });

  // Inputs are not mutated.
  assert.deepEqual(attempts, snapshot);
});

test("reordered rows inside attempts preserve outcomes while reflecting first-seen source order", () => {
  const reordered = [
    attempt(
      [],
      [
        skipped("delta", "limit-reached"),
        skipped("gamma", "offline"),
        skipped("alpha", "timeout"),
      ],
    ),
    attempt(
      [found("alpha", [], true)],
      [skipped("delta", "timeout"), skipped("beta", "offline")],
    ),
    attempt(
      [found("gamma", [{ id: "g" }], false)],
      [skipped("delta", "offline"), skipped("alpha", "bad-response")],
    ),
    attempt(
      [
        found("delta", [{ id: "d" }], false),
        found("beta", [{ id: "b" }], false),
        found("alpha", [{ id: "a" }], false),
      ],
      [],
    ),
  ];

  const recoveries = compareSearchRetryEmptyRecoveries(reordered);
  assert.deepEqual(
    recoveries.map((entry) => entry.source),
    ["delta", "gamma", "alpha", "beta"],
  );
  assert.deepEqual(
    recoveries.find((entry) => entry.source === "alpha").firstAnswer,
    { attempt: 1, status: "answered", empty: true, results: [], more: true },
  );

  const runs = summarizeParallelRetryFailureRuns(reordered);
  assert.deepEqual(
    runs.map((entry) => entry.source),
    ["delta", "gamma", "alpha", "beta"],
  );
  assert.deepEqual(runs.find((entry) => entry.source === "alpha").stretches, [
    {
      firstAttempt: 1,
      lastAttempt: 1,
      endedBySuccess: true,
      reasonRuns: [{ reason: "timeout", firstAttempt: 1, lastAttempt: 1 }],
    },
    {
      firstAttempt: 3,
      lastAttempt: 3,
      endedBySuccess: true,
      reasonRuns: [{ reason: "bad-response", firstAttempt: 3, lastAttempt: 3 }],
    },
  ]);
});

test("rejects duplicate and conflicting source rows in both reports before reporting a recovery", () => {
  const duplicateFound = [
    attempt([], [skipped("alpha", "timeout")]),
    attempt([found("alpha", []), found("alpha", [{ id: "late" }])]),
  ];
  const duplicateSkipped = [
    attempt([], [skipped("alpha", "timeout"), skipped("alpha", "offline")]),
  ];
  const duplicateSkippedSameReason = [
    attempt([], [skipped("alpha", "timeout"), skipped("alpha", "timeout")]),
  ];
  const conflictingFoundAndSkipped = [
    attempt([found("alpha", [])], [skipped("alpha", "timeout")]),
  ];
  const lateConflictAfterValidRecovery = [
    attempt([], [skipped("alpha", "timeout")]),
    attempt([found("alpha", [{ id: "ok" }])]),
    attempt([found("beta", [])], [skipped("beta", "offline")]),
  ];

  for (const bad of [
    duplicateFound,
    duplicateSkipped,
    duplicateSkippedSameReason,
    conflictingFoundAndSkipped,
    lateConflictAfterValidRecovery,
  ]) {
    assert.throws(() => indexRetryAttempts(bad), RangeError);
    assert.throws(() => compareSearchRetryEmptyRecoveries(bad), RangeError);
    assert.throws(() => summarizeParallelRetryFailureRuns(bad), RangeError);
  }
});

test("rejects malformed attempt containers and rows", () => {
  assert.throws(() => indexRetryAttempts("not-an-array"), TypeError);
  assert.throws(() => indexRetryAttempt(null, 0), TypeError);
  assert.throws(
    () => indexRetryAttempt({ found: "bad", skipped: [] }, 0),
    TypeError,
  );
  assert.throws(
    () => indexRetryAttempt({ found: [], skipped: null }, 0),
    TypeError,
  );

  assert.throws(() => indexRetryAttempt(attempt([null], []), 0), TypeError);
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([{ source: "", results: [], more: false }], []),
        0,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([{ source: "alpha", results: "nope", more: false }], []),
        0,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([{ source: "alpha", results: [], more: "no" }], []),
        0,
      ),
    TypeError,
  );

  assert.throws(() => indexRetryAttempt(attempt([], [null]), 0), TypeError);
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([], [{ source: "", reason: "timeout", message: "m" }]),
        0,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([], [{ source: "alpha", reason: "unknown", message: "m" }]),
        0,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt([], [{ source: "alpha", reason: "timeout", message: 123 }]),
        0,
      ),
    TypeError,
  );
  assert.throws(
    () =>
      indexRetryAttempt(
        attempt(
          [],
          [
            {
              source: "alpha",
              reason: "timeout",
              message: "m",
              retryAt: Number.NaN,
            },
          ],
        ),
        0,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      compareSearchRetryEmptyRecoveries([
        attempt([], [skipped("alpha", "bad")]),
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      summarizeParallelRetryFailureRuns([
        attempt([{ source: "alpha", results: [], more: 1 }], []),
      ]),
    TypeError,
  );
});

test("indexRetryAttempt clones results and preserves skipped retryAt metadata", () => {
  const inputResults = [{ id: "one" }];
  const indexed = indexRetryAttempt(
    attempt(
      [found("alpha", inputResults, true)],
      [skipped("beta", "limit-reached", "Rate limited", 9000)],
    ),
    0,
  );

  inputResults.push({ id: "mutated" });
  assert.deepEqual(indexed.foundSources, ["alpha"]);
  assert.deepEqual(indexed.skippedSources, ["beta"]);
  assert.deepEqual(indexed.outcomes.get("alpha"), {
    status: "found",
    source: "alpha",
    results: [{ id: "one" }],
    more: true,
  });
  assert.deepEqual(indexed.outcomes.get("beta"), {
    status: "skipped",
    source: "beta",
    reason: "limit-reached",
    message: "Rate limited",
    retryAt: 9000,
  });
  assert.equal(indexed.outcomes.get("missing"), undefined);
});
