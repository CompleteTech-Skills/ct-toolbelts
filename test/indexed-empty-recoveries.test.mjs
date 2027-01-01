import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchRetryEmptyRecoveries } from "../packages/core/src/parallel-retry-empty-recoveries.ts";

function referenceCompareSearchRetryEmptyRecoveries(snapshots) {
  const firstSkipped = new Map();
  for (const [attempt, snapshot] of snapshots.entries()) {
    for (const skipped of snapshot.skipped) {
      if (!firstSkipped.has(skipped.source)) {
        firstSkipped.set(skipped.source, attempt);
      }
    }
  }

  return [...firstSkipped].map(([source, firstSkippedAttempt]) => {
    const history = [];
    let firstAnswer;
    let firstNonemptyAnswer;

    for (
      let attempt = firstSkippedAttempt;
      attempt < snapshots.length;
      attempt++
    ) {
      const snapshot = snapshots[attempt];
      const skipped = snapshot.skipped.find((entry) => entry.source === source);
      if (skipped) {
        history.push({ attempt, status: "skipped", reason: skipped.reason });
        continue;
      }

      const found = snapshot.found.find((entry) => entry.source === source);
      if (!found) {
        history.push({ attempt, status: "omitted" });
        continue;
      }

      const answer = {
        attempt,
        status: "answered",
        empty: found.results.length === 0,
        results: [...found.results],
        more: found.more,
      };
      history.push(answer);
      firstAnswer ??= answer;
      if (!answer.empty) firstNonemptyAnswer ??= answer;
    }

    return {
      source,
      firstSkippedAttempt,
      ...(firstAnswer === undefined ? {} : { firstAnswer }),
      ...(firstNonemptyAnswer === undefined ? {} : { firstNonemptyAnswer }),
      history,
    };
  });
}

function makeFound(source, results, more = false) {
  return { source, results, more };
}

function makeSkipped(source, reason, message = reason) {
  return { source, reason, message };
}

test("matches scan-based reference across synthetic four-source retry sequences", () => {
  const sequences = [
    // Previously successful source (beta) fails later; covers omission, timeout,
    // empty answer with more: true, and a later populated answer.
    [
      {
        found: [makeFound("beta", [{ id: "b-0" }], false)],
        skipped: [
          makeSkipped("gamma", "timeout", "timed out"),
          makeSkipped("alpha", "offline", "offline"),
        ],
      },
      {
        found: [makeFound("alpha", [], true), makeFound("gamma", [], false)],
        skipped: [makeSkipped("beta", "limit-reached", "rate limit")],
      },
      {
        found: [
          makeFound("alpha", [{ id: "a-2" }], false),
          makeFound("delta", [{ id: "d-2" }], false),
        ],
        skipped: [makeSkipped("beta", "timeout", "timed out")],
      },
      {
        found: [
          makeFound("beta", [{ id: "b-3" }], true),
          makeFound("gamma", [{ id: "g-3" }], false),
        ],
        skipped: [makeSkipped("delta", "bad-response", "bad")],
      },
    ],
    // Conflicting and duplicate entries: skipped takes precedence over found,
    // first matching skipped reason wins, and first matching found entry wins.
    [
      {
        found: [
          makeFound("alpha", [{ id: "should-ignore" }], true),
          makeFound("beta", [{ id: "b-0" }], false),
        ],
        skipped: [
          makeSkipped("alpha", "timeout", "first"),
          makeSkipped("alpha", "offline", "second"),
        ],
      },
      {
        found: [
          makeFound("alpha", [], true),
          makeFound("alpha", [{ id: "second-found" }], false),
          makeFound("gamma", [{ id: "g-1" }], false),
        ],
        skipped: [
          makeSkipped("beta", "error", "first-beta"),
          makeSkipped("beta", "offline", "second-beta"),
          makeSkipped("gamma", "not-installed", "missing"),
        ],
      },
      {
        found: [
          makeFound("alpha", [{ id: "a-2" }], false),
          makeFound("beta", [], false),
          makeFound("gamma", [{ id: "g-2" }], true),
        ],
        skipped: [],
      },
      {
        found: [makeFound("delta", [{ id: "d-3" }], false)],
        skipped: [makeSkipped("alpha", "sign-in-needed", "auth")],
      },
    ],
    // No skipped sources at all.
    [
      {
        found: [
          makeFound("alpha", [{ id: "a" }], false),
          makeFound("beta", [], true),
        ],
        skipped: [],
      },
    ],
    // Empty snapshot list.
    [],
    // Source skipped once then omitted for every remaining attempt.
    [
      {
        found: [
          makeFound("beta", [], false),
          makeFound("gamma", [{ id: "g" }], false),
          makeFound("delta", [{ id: "d" }], false),
        ],
        skipped: [makeSkipped("alpha", "timeout", "timed out")],
      },
      { found: [], skipped: [] },
      { found: [], skipped: [] },
    ],
  ];

  for (const snapshots of sequences) {
    const actual = compareSearchRetryEmptyRecoveries(snapshots);
    const expected = referenceCompareSearchRetryEmptyRecoveries(snapshots);
    assert.deepEqual(actual, expected);
    for (let i = 0; i < actual.length; i++) {
      assert.deepEqual(Object.keys(actual[i]), Object.keys(expected[i]));
    }
  }
});

test("preserves first skip order, distinguishes outcomes, and separates firstAnswer from firstNonemptyAnswer", () => {
  const inputResults = [{ id: "a-late" }];
  const snapshots = [
    {
      found: [makeFound("beta", [{ id: "b-0" }], false)],
      skipped: [
        makeSkipped("gamma", "timeout", "timed out"),
        makeSkipped("alpha", "offline", "offline"),
        makeSkipped("alpha", "error", "duplicate ignored"),
      ],
    },
    {
      found: [
        makeFound("alpha", [], true),
        makeFound("gamma", [{ id: "g-conflict" }], false),
      ],
      skipped: [
        makeSkipped("gamma", "bad-response", "wins over found"),
        makeSkipped("beta", "timeout", "late failure"),
      ],
    },
    {
      found: [makeFound("alpha", inputResults, false)],
      skipped: [],
    },
  ];

  const report = compareSearchRetryEmptyRecoveries(snapshots);
  assert.deepEqual(
    report.map((entry) => entry.source),
    ["gamma", "alpha", "beta"],
  );
  assert.deepEqual(
    report.map((entry) => entry.firstSkippedAttempt),
    [0, 0, 1],
  );

  // gamma: timeout -> skipped (precedence over found) -> omitted
  const gamma = report[0];
  assert.equal("firstAnswer" in gamma, false);
  assert.equal("firstNonemptyAnswer" in gamma, false);
  assert.deepEqual(gamma.history, [
    { attempt: 0, status: "skipped", reason: "timeout" },
    { attempt: 1, status: "skipped", reason: "bad-response" },
    { attempt: 2, status: "omitted" },
  ]);

  // alpha: offline -> empty answer with more: true -> populated answer
  const alpha = report[1];
  assert.deepEqual(alpha.firstAnswer, {
    attempt: 1,
    status: "answered",
    empty: true,
    results: [],
    more: true,
  });
  assert.deepEqual(alpha.firstNonemptyAnswer, {
    attempt: 2,
    status: "answered",
    empty: false,
    results: [{ id: "a-late" }],
    more: false,
  });
  assert.notEqual(alpha.firstAnswer, alpha.firstNonemptyAnswer);
  assert.notEqual(alpha.firstNonemptyAnswer.results, inputResults);

  // Mutating caller's result array does not affect returned history or firstNonemptyAnswer.
  inputResults.push({ id: "mutated" });
  assert.deepEqual(alpha.firstNonemptyAnswer.results, [{ id: "a-late" }]);
  assert.deepEqual(alpha.history[2].results, [{ id: "a-late" }]);

  // beta: starts at attempt 1 (its own first skip), then omitted
  const beta = report[2];
  assert.equal("firstAnswer" in beta, false);
  assert.deepEqual(beta.history, [
    { attempt: 1, status: "skipped", reason: "timeout" },
    { attempt: 2, status: "omitted" },
  ]);
});

test("indexes each wide snapshot once without repeated linear source scans", () => {
  const sourceCount = 120;
  const attemptCount = 10;
  const counts = {
    snapshotSkipped: 0,
    snapshotFound: 0,
    skippedSource: 0,
    foundSource: 0,
    skippedReason: 0,
    foundResults: 0,
    foundMore: 0,
  };

  function trackedSkipped(source, reason) {
    return {
      get source() {
        counts.skippedSource++;
        return source;
      },
      get reason() {
        counts.skippedReason++;
        return reason;
      },
      message: reason,
    };
  }

  function trackedFound(source, results, more) {
    return {
      get source() {
        counts.foundSource++;
        return source;
      },
      get results() {
        counts.foundResults++;
        return results;
      },
      get more() {
        counts.foundMore++;
        return more;
      },
    };
  }

  const snapshots = [];
  for (let attempt = 0; attempt < attemptCount; attempt++) {
    const skipped = [];
    const found = [];
    for (let i = 0; i < sourceCount; i++) {
      const source = `src-${i}`;
      if (attempt === 0 || i % 3 === attempt % 3) {
        skipped.push(
          trackedSkipped(source, i % 2 === 0 ? "timeout" : "offline"),
        );
      } else {
        found.push(
          trackedFound(
            source,
            attempt % 2 === 0 ? [{ id: `${attempt}-${i}` }] : [],
            i % 4 === 0,
          ),
        );
      }
    }
    snapshots.push({
      get skipped() {
        counts.snapshotSkipped++;
        return skipped;
      },
      get found() {
        counts.snapshotFound++;
        return found;
      },
    });
  }

  const report = compareSearchRetryEmptyRecoveries(snapshots);
  assert.equal(report.length, sourceCount);
  assert.equal(report[0].history.length, attemptCount);

  // Each snapshot's skipped and found lists are read exactly once.
  assert.equal(counts.snapshotSkipped, attemptCount);
  assert.equal(counts.snapshotFound, attemptCount);

  // Total source property reads equal total entries across all snapshots
  // (a scan-based implementation would read ~sourceCount * total entries).
  const totalSkippedEntries =
    sourceCount + (attemptCount - 1) * (sourceCount / 3);
  const totalFoundEntries = (attemptCount - 1) * ((sourceCount * 2) / 3);
  assert.equal(counts.skippedSource, totalSkippedEntries);
  assert.equal(counts.foundSource, totalFoundEntries);
  assert.equal(counts.skippedReason, totalSkippedEntries);
  assert.equal(counts.foundResults, totalFoundEntries);
  assert.equal(counts.foundMore, totalFoundEntries);
});
