import assert from "node:assert/strict";
import test from "node:test";
import { summarizeParallelRetryFailureRuns } from "../packages/core/src/parallel-retry-failure-runs.ts";
import { explainParallelRetryResultRetractions } from "../packages/core/src/parallel-retry-result-retractions.ts";

const byId = (item) => item.id;
const found = (source, results = [], more = false) => ({
  source,
  results,
  more,
});
const skipped = (source, reason, message = reason) => ({
  source,
  reason,
  message,
});
const report = (foundEntries = [], skippedEntries = []) => ({
  found: foundEntries,
  skipped: skippedEntries,
});

const sharedHit = { id: "hit:shared", name: "Shared Tool" };
const namesakeHit = { id: "hit:namesake", name: "Shared Tool" };

function projectRow(row) {
  return {
    id: row.id,
    status: row.status,
    previousSources: row.previousSources,
    supportingSources: row.supportingSources,
    withdrawnSources: row.withdrawnSources,
    unattemptedSources: row.unattemptedSources,
    unresolvedSources: row.unresolvedSources.map(({ source, reason }) => ({
      source,
      reason,
    })),
  };
}

function summarizeReport(explanation) {
  return {
    supported: explanation.supported.map(projectRow),
    unresolved: explanation.unresolved.map(projectRow),
    confirmedRemovals: explanation.confirmedRemovals.map(projectRow),
    skipped: explanation.skipped.map(({ source, reason }) => ({
      source,
      reason,
    })),
    unattemptedSources: explanation.unattemptedSources,
  };
}

test("compares source failure stretches with shared-hit support across staggered recovery", () => {
  const attempt1 = report([
    found("alpha", [sharedHit]),
    found("beta", [sharedHit]),
  ]);
  const attempt2 = report(
    [],
    [skipped("alpha", "timeout"), skipped("beta", "offline")],
  );
  const attempt3 = report(
    [found("alpha", [])],
    [skipped("beta", "bad-response")],
  );
  const attempt4 = report([found("alpha", []), found("beta", [sharedHit])]);
  const attempt5 = report([found("alpha", []), found("beta", [])]);

  const timeline = [attempt1, attempt2, attempt3, attempt4, attempt5];

  // After attempt 1: no failures yet.
  assert.deepEqual(summarizeParallelRetryFailureRuns(timeline.slice(0, 1)), []);

  // After attempt 2: both sources fail, so the shared hit is unresolved rather than removed.
  assert.deepEqual(summarizeParallelRetryFailureRuns(timeline.slice(0, 2)), [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: false,
          reasonRuns: [{ reason: "timeout", firstAttempt: 2, lastAttempt: 2 }],
        },
      ],
    },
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
  ]);

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt2, byId),
    ),
    {
      supported: [],
      unresolved: [
        {
          id: "hit:shared",
          status: "unresolved",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: [],
          unattemptedSources: [],
          unresolvedSources: [
            { source: "alpha", reason: "timeout" },
            { source: "beta", reason: "offline" },
          ],
        },
      ],
      confirmedRemovals: [],
      skipped: [
        { source: "alpha", reason: "timeout" },
        { source: "beta", reason: "offline" },
      ],
      unattemptedSources: [],
    },
  );

  // After attempt 3: alpha's empty success ends alpha's skipped stretch and withdraws
  // alpha's support, but beta's changing failure reason extends beta's stretch and keeps
  // the shared hit unresolved.
  assert.deepEqual(summarizeParallelRetryFailureRuns(timeline.slice(0, 3)), [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 2, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 3,
          endedBySuccess: false,
          reasonRuns: [
            { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            { reason: "bad-response", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt3, byId),
    ),
    {
      supported: [],
      unresolved: [
        {
          id: "hit:shared",
          status: "unresolved",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: ["alpha"],
          unattemptedSources: [],
          unresolvedSources: [{ source: "beta", reason: "bad-response" }],
        },
      ],
      confirmedRemovals: [],
      skipped: [{ source: "beta", reason: "bad-response" }],
      unattemptedSources: [],
    },
  );

  // Comparing the all-failed attempt 2 directly to attempt 3 loses the prior hit row,
  // even though beta is still skipped.
  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt2, attempt3, byId),
    ),
    {
      supported: [],
      unresolved: [],
      confirmedRemovals: [],
      skipped: [{ source: "beta", reason: "bad-response" }],
      unattemptedSources: [],
    },
  );

  // After attempt 4: beta recovers with the hit, ending its skipped stretch and restoring
  // support while alpha remains withdrawn.
  assert.deepEqual(summarizeParallelRetryFailureRuns(timeline.slice(0, 4)), [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 2, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 3,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            { reason: "bad-response", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt4, byId),
    ),
    {
      supported: [
        {
          id: "hit:shared",
          status: "supported",
          previousSources: ["alpha", "beta"],
          supportingSources: ["beta"],
          withdrawnSources: ["alpha"],
          unattemptedSources: [],
          unresolvedSources: [],
        },
      ],
      unresolved: [],
      confirmedRemovals: [],
      skipped: [],
      unattemptedSources: [],
    },
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt3, attempt4, byId),
    ),
    {
      supported: [],
      unresolved: [],
      confirmedRemovals: [],
      skipped: [],
      unattemptedSources: [],
    },
  );

  // After attempt 5: beta returns empty too. No new failure stretch opens, and this is
  // the first transition where removal has complete evidence.
  assert.deepEqual(
    summarizeParallelRetryFailureRuns(timeline),
    summarizeParallelRetryFailureRuns(timeline.slice(0, 4)),
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt5, byId),
    ),
    {
      supported: [],
      unresolved: [],
      confirmedRemovals: [
        {
          id: "hit:shared",
          status: "confirmed-removal",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: ["alpha", "beta"],
          unattemptedSources: [],
          unresolvedSources: [],
        },
      ],
      skipped: [],
      unattemptedSources: [],
    },
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt4, attempt5, byId),
    ),
    {
      supported: [],
      unresolved: [],
      confirmedRemovals: [
        {
          id: "hit:shared",
          status: "confirmed-removal",
          previousSources: ["beta"],
          supportingSources: [],
          withdrawnSources: ["beta"],
          unattemptedSources: [],
          unresolvedSources: [],
        },
      ],
      skipped: [],
      unattemptedSources: [],
    },
  );
});

test("keeps an unrelated namesake hit separate from shared-hit retraction evidence", () => {
  const gammaHit = found("gamma", [namesakeHit]);
  const attempt1 = report([
    found("alpha", [sharedHit]),
    found("beta", [sharedHit]),
    gammaHit,
  ]);
  const attempt2 = report(
    [gammaHit],
    [skipped("alpha", "timeout"), skipped("beta", "offline")],
  );
  const attempt3 = report(
    [found("alpha", []), gammaHit],
    [skipped("beta", "bad-response")],
  );
  const attempt4 = report([
    found("alpha", []),
    found("beta", [sharedHit]),
    gammaHit,
  ]);
  const attempt5 = report([found("alpha", []), found("beta", []), gammaHit]);

  const timeline = [attempt1, attempt2, attempt3, attempt4, attempt5];

  // Gamma succeeds on every attempt, so it never appears in failure runs and does not
  // alter alpha's or beta's skipped stretches.
  assert.deepEqual(summarizeParallelRetryFailureRuns(timeline), [
    {
      source: "alpha",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 2,
          endedBySuccess: true,
          reasonRuns: [{ reason: "timeout", firstAttempt: 2, lastAttempt: 2 }],
        },
      ],
    },
    {
      source: "beta",
      stretches: [
        {
          firstAttempt: 2,
          lastAttempt: 3,
          endedBySuccess: true,
          reasonRuns: [
            { reason: "offline", firstAttempt: 2, lastAttempt: 2 },
            { reason: "bad-response", firstAttempt: 3, lastAttempt: 3 },
          ],
        },
      ],
    },
  ]);

  const expectedNamesake = {
    id: "hit:namesake",
    status: "supported",
    previousSources: ["gamma"],
    supportingSources: ["gamma"],
    withdrawnSources: [],
    unattemptedSources: [],
    unresolvedSources: [],
  };

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt2, byId),
    ),
    {
      supported: [expectedNamesake],
      unresolved: [
        {
          id: "hit:shared",
          status: "unresolved",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: [],
          unattemptedSources: [],
          unresolvedSources: [
            { source: "alpha", reason: "timeout" },
            { source: "beta", reason: "offline" },
          ],
        },
      ],
      confirmedRemovals: [],
      skipped: [
        { source: "alpha", reason: "timeout" },
        { source: "beta", reason: "offline" },
      ],
      unattemptedSources: [],
    },
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt3, byId),
    ),
    {
      supported: [expectedNamesake],
      unresolved: [
        {
          id: "hit:shared",
          status: "unresolved",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: ["alpha"],
          unattemptedSources: [],
          unresolvedSources: [{ source: "beta", reason: "bad-response" }],
        },
      ],
      confirmedRemovals: [],
      skipped: [{ source: "beta", reason: "bad-response" }],
      unattemptedSources: [],
    },
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt4, byId),
    ),
    {
      supported: [
        expectedNamesake,
        {
          id: "hit:shared",
          status: "supported",
          previousSources: ["alpha", "beta"],
          supportingSources: ["beta"],
          withdrawnSources: ["alpha"],
          unattemptedSources: [],
          unresolvedSources: [],
        },
      ],
      unresolved: [],
      confirmedRemovals: [],
      skipped: [],
      unattemptedSources: [],
    },
  );

  assert.deepEqual(
    summarizeReport(
      explainParallelRetryResultRetractions(attempt1, attempt5, byId),
    ),
    {
      supported: [expectedNamesake],
      unresolved: [],
      confirmedRemovals: [
        {
          id: "hit:shared",
          status: "confirmed-removal",
          previousSources: ["alpha", "beta"],
          supportingSources: [],
          withdrawnSources: ["alpha", "beta"],
          unattemptedSources: [],
          unresolvedSources: [],
        },
      ],
      skipped: [],
      unattemptedSources: [],
    },
  );
});

test("remains deterministic when source order changes across reports", () => {
  const forward = explainParallelRetryResultRetractions(
    report([found("alpha", [sharedHit]), found("beta", [sharedHit])]),
    report([found("alpha", [])], [skipped("beta", "bad-response")]),
    byId,
  );
  const reversed = explainParallelRetryResultRetractions(
    report([found("beta", [sharedHit]), found("alpha", [sharedHit])]),
    report([found("alpha", [])], [skipped("beta", "bad-response")]),
    byId,
  );

  assert.deepEqual(forward, reversed);
  assert.equal(Object.isFrozen(forward), true);
  assert.equal(Object.isFrozen(forward.unresolved[0]), true);
});
