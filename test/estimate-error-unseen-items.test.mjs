import test from "node:test";
import assert from "node:assert/strict";
import { compareUnseenItemEstimateErrors } from "../packages/core/src/estimate-error-unseen-items.ts";

// All tests below use clearly labeled synthetic observations. No genuine
// matched empirical token readings are bundled in this test suite.

test("synthetic: unequal repetition keeps follow-ups separate from first readings of new items", () => {
  const first = [
    {
      id: "seen-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // 8 chars -> estimate 2
      measuredTokens: 2,
    },
  ];
  const second = [
    // Repeated 4 times for the seen item (exact estimates on follow-up).
    {
      id: "seen-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 2 -> err 0
      measuredTokens: 2,
    },
    {
      id: "seen-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 2 -> err 0
      measuredTokens: 2,
    },
    {
      id: "seen-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 2 -> err 0
      measuredTokens: 2,
    },
    {
      id: "seen-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 2 -> err 0
      measuredTokens: 2,
    },
    // New item appears once first, then repeats twice with a smaller error.
    {
      id: "new-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 10 -> signed -8, abs 8
      measuredTokens: 10,
    },
    {
      id: "new-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 3 -> signed -1, abs 1
      measuredTokens: 3,
    },
    {
      id: "new-item",
      source: "synthetic:agent-a",
      context: "abcdefgh", // est 2, measured 2 -> signed 0, abs 0
      measuredTokens: 2,
    },
  ];

  const report = compareUnseenItemEstimateErrors(first, second);

  assert.deepEqual(report.firstSet, {
    observationCount: 1,
    measuredCount: 1,
    unknownCount: 0,
    distinctItemCount: 1,
  });

  // Follow-up group holds only the 4 repeated readings of seen-item.
  assert.equal(report.followUp.observationCount, 4);
  assert.equal(report.followUp.measuredCount, 4);
  assert.equal(report.followUp.unknownCount, 0);
  assert.equal(report.followUp.distinctItemCount, 1);
  assert.equal(report.followUp.measuredCoverage, 1);
  assert.equal(report.followUp.meanSignedError, 0);
  assert.equal(report.followUp.meanAbsoluteError, 0);
  assert.equal(report.followUp.worstUnderestimate, null);

  // First reading of new-item is isolated from its own repeats.
  assert.equal(report.newFirst.observationCount, 1);
  assert.equal(report.newFirst.measuredCount, 1);
  assert.equal(report.newFirst.distinctItemCount, 1);
  assert.equal(report.newFirst.measuredCoverage, 1);
  assert.equal(report.newFirst.totalSignedError, -8);
  assert.equal(report.newFirst.totalAbsoluteError, 8);
  assert.equal(report.newFirst.meanSignedError, -8);
  assert.equal(report.newFirst.meanAbsoluteError, 8);
  assert.deepEqual(report.newFirst.worstUnderestimate, {
    id: "new-item",
    source: "synthetic:agent-a",
    estimatedTokens: 2,
    measuredTokens: 10,
    signedError: -8,
    shortfallTokens: 8,
  });

  // Subsequent readings of new-item go to newRepeat.
  assert.equal(report.newRepeat.observationCount, 2);
  assert.equal(report.newRepeat.measuredCount, 2);
  assert.equal(report.newRepeat.totalSignedError, -1);
  assert.equal(report.newRepeat.totalAbsoluteError, 1);
  assert.equal(report.newRepeat.meanSignedError, -0.5);
  assert.equal(report.newRepeat.meanAbsoluteError, 0.5);
  assert.deepEqual(report.newRepeat.worstUnderestimate, {
    id: "new-item",
    source: "synthetic:agent-a",
    estimatedTokens: 2,
    measuredTokens: 3,
    signedError: -1,
    shortfallTokens: 1,
  });
});

test("synthetic: identical item names with distinct origins are treated as distinct identities", () => {
  const first = [
    {
      id: "check-links",
      source: "synthetic:origin-a",
      context: "abcdefgh", // est 2
      measuredTokens: 2,
    },
  ];
  const second = [
    {
      id: "check-links",
      source: "synthetic:origin-a",
      context: "abcdefgh", // est 2, measured 2 -> err 0 (follow-up)
      measuredTokens: 2,
    },
    {
      id: "check-links",
      source: "synthetic:origin-b",
      context: "abcdefgh", // est 2, measured 7 -> err -5 (new!)
      measuredTokens: 7,
    },
  ];

  const report = compareUnseenItemEstimateErrors(first, second);

  assert.equal(report.followUp.observationCount, 1);
  assert.equal(report.followUp.items[0].source, "synthetic:origin-a");
  assert.equal(report.followUp.meanSignedError, 0);

  assert.equal(report.newFirst.observationCount, 1);
  assert.equal(report.newFirst.items[0].source, "synthetic:origin-b");
  assert.equal(report.newFirst.meanSignedError, -5);
  assert.equal(report.newFirst.meanAbsoluteError, 5);
  assert.deepEqual(report.newFirst.worstUnderestimate, {
    id: "check-links",
    source: "synthetic:origin-b",
    estimatedTokens: 2,
    measuredTokens: 7,
    signedError: -5,
    shortfallTokens: 5,
  });
  assert.equal(report.newRepeat.observationCount, 0);
});

test("synthetic: skill summary followed by full instructions is classified as a follow-up with larger estimate", () => {
  const summaryContext = "name: lint\ndescription: Run lint checks"; // 38 chars -> est 10
  const expandedContext =
    "name: lint\ndescription: Run lint checks\ninstructions: Verify formatting, imports, and types across all files."; // 109 chars -> est 28

  const report = compareUnseenItemEstimateErrors(
    [
      {
        id: "skill:lint",
        source: "synthetic:skill",
        context: summaryContext,
        measuredTokens: 9,
      },
    ],
    [
      {
        id: "skill:lint",
        source: "synthetic:skill",
        context: expandedContext,
        measuredTokens: 32, // est 28 -> signed -4
      },
    ],
  );

  assert.equal(report.followUp.observationCount, 1);
  assert.equal(report.followUp.items[0].estimatedTokens, 28);
  assert.equal(report.followUp.items[0].signedError, -4);
  assert.equal(report.followUp.items[0].absoluteError, 4);
  assert.deepEqual(report.followUp.worstUnderestimate, {
    id: "skill:lint",
    source: "synthetic:skill",
    estimatedTokens: 28,
    measuredTokens: 32,
    signedError: -4,
    shortfallTokens: 4,
  });
  assert.equal(report.newFirst.observationCount, 0);
  assert.equal(report.newFirst.measuredCoverage, null);
});

test("synthetic: code-mode tool lookups separate seen tool repeat lookup from new tool lookup", () => {
  const first = [
    {
      id: "tool:read_file",
      source: "synthetic:code-mode",
      context: "read_file(path)", // 15 chars -> est 4
      measuredTokens: 5,
    },
  ];
  const second = [
    {
      id: "tool:read_file",
      source: "synthetic:code-mode",
      context: "read_file(path, start, end)", // 27 chars -> est 7, measured 6 -> signed +1
      measuredTokens: 6,
    },
    {
      id: "tool:search",
      source: "synthetic:code-mode",
      context: "search(query)", // 13 chars -> est 4, measured 11 -> signed -7
      measuredTokens: 11,
    },
    {
      id: "tool:diff",
      source: "synthetic:code-mode-alt",
      context: "diff(a, b)", // 10 chars -> est 3, measured 1 -> signed +2
      measuredTokens: 1,
    },
  ];

  const report = compareUnseenItemEstimateErrors(first, second);

  assert.equal(report.followUp.observationCount, 1);
  assert.equal(report.followUp.meanSignedError, 1);
  assert.equal(report.followUp.worstUnderestimate, null);

  assert.equal(report.newFirst.observationCount, 2);
  assert.equal(report.newFirst.meanSignedError, -2.5); // (-7 + 2) / 2
  assert.equal(report.newFirst.meanAbsoluteError, 4.5); // (7 + 2) / 2
  assert.deepEqual(
    report.newFirst.sources.map((s) => s.source),
    ["synthetic:code-mode", "synthetic:code-mode-alt"],
  );
  assert.deepEqual(report.newFirst.sources[0].worstUnderestimate, {
    id: "tool:search",
    source: "synthetic:code-mode",
    estimatedTokens: 4,
    measuredTokens: 11,
    signedError: -7,
    shortfallTokens: 7,
  });
  assert.equal(report.newFirst.sources[1].worstUnderestimate, null);
});

test("synthetic: missing measurements stay visible without scoring as zero and keep measured zero distinct", () => {
  const first = [
    {
      id: "seen-unmeasured",
      source: "synthetic:missing",
      context: "abcd",
      measuredTokens: null,
    },
  ];
  const second = [
    // Follow-up for an item whose first reading was unmeasured stays in followUp.
    {
      id: "seen-unmeasured",
      source: "synthetic:missing",
      context: "abcd", // est 1, measured 0 -> signed +1
      measuredTokens: 0,
    },
    // New item whose first reading is unmeasured stays unmeasured in newFirst.
    {
      id: "new-unmeasured-first",
      source: "synthetic:missing",
      context: "abcdefgh", // est 2, missing
      measuredTokens: null,
    },
    // Later measured reading of that new item goes to newRepeat, not replacing newFirst.
    {
      id: "new-unmeasured-first",
      source: "synthetic:missing",
      context: "abcdefgh", // est 2, measured 6 -> signed -4
      measuredTokens: 6,
    },
    // New item with omitted measuredTokens.
    {
      id: "new-omitted",
      source: "synthetic:missing",
      context: "abcd", // est 1, missing
    },
  ];

  const report = compareUnseenItemEstimateErrors(first, second);

  assert.equal(report.firstSet.observationCount, 1);
  assert.equal(report.firstSet.measuredCount, 0);
  assert.equal(report.firstSet.unknownCount, 1);

  assert.equal(report.followUp.observationCount, 1);
  assert.equal(report.followUp.measuredCount, 1);
  assert.equal(report.followUp.unknownCount, 0);
  assert.equal(report.followUp.measuredCoverage, 1);
  assert.equal(report.followUp.meanSignedError, 1);
  assert.equal(report.followUp.meanAbsoluteError, 1);

  assert.equal(report.newFirst.observationCount, 2);
  assert.equal(report.newFirst.measuredCount, 0);
  assert.equal(report.newFirst.unknownCount, 2);
  assert.equal(report.newFirst.distinctItemCount, 2);
  assert.equal(report.newFirst.distinctMeasuredItemCount, 0);
  assert.equal(report.newFirst.unknownOnlyItemCount, 2);
  assert.equal(report.newFirst.measuredCoverage, 0);
  assert.equal(report.newFirst.totalSignedError, null);
  assert.equal(report.newFirst.totalAbsoluteError, null);
  assert.equal(report.newFirst.meanSignedError, null);
  assert.equal(report.newFirst.meanAbsoluteError, null);
  assert.equal(report.newFirst.worstUnderestimate, null);
  assert.equal(report.newFirst.items[0].status, "unknown");
  assert.equal(report.newFirst.items[1].status, "unknown");

  assert.equal(report.newRepeat.observationCount, 1);
  assert.equal(report.newRepeat.measuredCount, 1);
  assert.equal(report.newRepeat.measuredCoverage, 1);
  assert.equal(report.newRepeat.meanSignedError, -4);
});

test("synthetic: empty groups return zero counts and null coverage/error metrics", () => {
  const emptyBoth = compareUnseenItemEstimateErrors([], []);
  for (const group of [
    emptyBoth.followUp,
    emptyBoth.newFirst,
    emptyBoth.newRepeat,
  ]) {
    assert.deepEqual(group, {
      observationCount: 0,
      measuredCount: 0,
      unknownCount: 0,
      distinctItemCount: 0,
      distinctMeasuredItemCount: 0,
      unknownOnlyItemCount: 0,
      measuredCoverage: null,
      totalSignedError: null,
      totalAbsoluteError: null,
      meanSignedError: null,
      meanAbsoluteError: null,
      worstUnderestimate: null,
      items: [],
      sources: [],
    });
  }

  // Non-empty first set, empty second set.
  const emptySecond = compareUnseenItemEstimateErrors(
    [
      {
        id: "only-first",
        source: "synthetic:empty-second",
        context: "abcd",
        measuredTokens: 1,
      },
    ],
    [],
  );
  assert.equal(emptySecond.firstSet.distinctItemCount, 1);
  assert.equal(emptySecond.followUp.observationCount, 0);
  assert.equal(emptySecond.newFirst.observationCount, 0);
  assert.equal(emptySecond.newFirst.measuredCoverage, null);

  // Empty first set, all observations in second set are new.
  const emptyFirst = compareUnseenItemEstimateErrors(
    [],
    [
      {
        id: "brand-new",
        source: "synthetic:empty-first",
        context: "abcd",
        measuredTokens: 3,
      },
    ],
  );
  assert.equal(emptyFirst.firstSet.distinctItemCount, 0);
  assert.equal(emptyFirst.followUp.observationCount, 0);
  assert.equal(emptyFirst.newFirst.observationCount, 1);
  assert.equal(emptyFirst.newFirst.meanSignedError, -2);
});

test("synthetic: never returns context text, rejects invalid inputs, and does not mutate inputs", () => {
  const secretFirst = "synthetic-first-context-never-echo";
  const secretSecond = "synthetic-second-context-never-echo";
  const firstEntry = Object.freeze({
    id: "frozen-item",
    source: "synthetic:frozen",
    context: secretFirst,
    measuredTokens: 4,
  });
  const secondEntry = Object.freeze({
    id: "frozen-new",
    source: "synthetic:frozen",
    context: secretSecond,
    measuredTokens: -0,
  });
  const first = Object.freeze([firstEntry]);
  const second = Object.freeze([secondEntry]);

  const report = compareUnseenItemEstimateErrors(first, second);
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(secretFirst), false);
  assert.equal(serialized.includes(secretSecond), false);
  assert.equal(serialized.includes("context"), false);
  assert.equal(Object.is(report.newFirst.items[0].measuredTokens, 0), true);

  assert.throws(() => compareUnseenItemEstimateErrors(null, []), TypeError);
  assert.throws(() => compareUnseenItemEstimateErrors([], null), TypeError);
});

test("synthetic: worstUnderestimate keeps first occurrence on ties and ignores non-negative errors", () => {
  const report = compareUnseenItemEstimateErrors(
    [],
    [
      {
        id: "over",
        source: "synthetic:ties",
        context: "abcdefghijkl", // est 3, measured 1 -> +2
        measuredTokens: 1,
      },
      {
        id: "tie-first",
        source: "synthetic:ties",
        context: "abcd", // est 1, measured 6 -> -5
        measuredTokens: 6,
      },
      {
        id: "tie-second",
        source: "synthetic:ties",
        context: "abcd", // est 1, measured 6 -> -5
        measuredTokens: 6,
      },
    ],
  );

  assert.equal(report.newFirst.worstUnderestimate?.id, "tie-first");
  assert.equal(report.newFirst.worstUnderestimate?.signedError, -5);
  assert.equal(report.newFirst.worstUnderestimate?.shortfallTokens, 5);
});
