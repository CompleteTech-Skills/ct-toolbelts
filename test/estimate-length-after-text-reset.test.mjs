import assert from "node:assert/strict";
import test from "node:test";
import { estimateItemSize } from "../packages/core/src/item-size.ts";
import { usagePartResetBoundaries } from "../packages/core/src/usage-part-reset-boundaries.ts";
import { reportEstimateLengthCalibration } from "../packages/core/src/estimate-length-calibration.ts";

// All fixtures and measuredTokens values below are synthetic.
// These tests check internal estimate/reset/calibration mechanics only and make
// no claim about actual tokenizer accuracy.

const SYNTHETIC_EVENTS = [
  {
    kind: "skill",
    name: "primary",
    event: "loaded",
    text: "base",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "😀ab",
    textMode: "additional",
    part: "intro.md",
  },
  {
    kind: "skill",
    name: "secondary",
    event: "loaded",
    text: "𐐷xy",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "cd",
    textMode: "additional",
    part: "extra.md",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "𐐷abc",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "d",
    textMode: "additional",
    part: "tail.md",
  },
  {
    kind: "skill",
    name: "secondary",
    event: "instructions-read",
    text: "efgh",
    textMode: "additional",
    part: "notes.md",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "ijkl",
    textMode: "additional",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "secondary",
    event: "instructions-read",
    text: "𐐷",
    textMode: "current",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "😀xyz",
    textMode: "additional",
    part: "after.md",
  },
  {
    kind: "skill",
    name: "primary",
    event: "instructions-read",
    text: "w",
    textMode: "additional",
    part: "after.md",
  },
];

// Independent expected text at each global event index.
const EXPECTED_CHECKPOINTS = [
  { name: "primary", text: "base" }, // 4 cp -> 1 tok
  { name: "primary", text: "base😀ab" }, // 7 cp -> 2 tok
  { name: "secondary", text: "𐐷xy" }, // 3 cp -> 1 tok
  { name: "primary", text: "base😀abcd" }, // 9 cp -> 3 tok
  { name: "primary", text: "𐐷abc" }, // 4 cp -> 1 tok (non-empty replacement)
  { name: "primary", text: "𐐷abcd" }, // 5 cp -> 2 tok
  { name: "secondary", text: "𐐷xyefgh" }, // 7 cp -> 2 tok
  { name: "primary", text: "𐐷abcdijkl" }, // 9 cp -> 3 tok (unattributed add)
  { name: "primary", text: "" }, // 0 cp -> 0 tok (empty reset)
  { name: "secondary", text: "𐐷" }, // 1 cp -> 1 tok (interleaved replacement)
  { name: "primary", text: "😀xyz" }, // 4 cp -> 1 tok
  { name: "primary", text: "😀xyzw" }, // 5 cp -> 2 tok
];

test("replays additive reads and full replacements including empty reset against independent checkpoints", () => {
  // Check the prefix ending right before the empty reset (index 8).
  const beforeEmptyReset = usagePartResetBoundaries(
    SYNTHETIC_EVENTS.slice(0, 8),
  );
  assert.deepEqual(
    beforeEmptyReset.map((entry) => entry.name),
    ["primary", "secondary"],
  );

  const [primaryBefore, secondaryBefore] = beforeEmptyReset;
  assert.equal(primaryBefore.beforeReplacementTokens, 3);
  assert.deepEqual(primaryBefore.lastReset, {
    eventIndex: 4,
    empty: false,
    deltaTokens: -2,
    totalTokens: 1,
  });
  assert.deepEqual(primaryBefore.subsequentParts, { "tail.md": 1 });
  assert.equal(primaryBefore.subsequentUnattributedTokens, 1);
  assert.equal(
    primaryBefore.totalTokens,
    estimateItemSize(EXPECTED_CHECKPOINTS[7].text),
  );

  assert.equal(secondaryBefore.beforeReplacementTokens, 0);
  assert.deepEqual(secondaryBefore.lastReset, {
    eventIndex: 2,
    empty: false,
    deltaTokens: 1,
    totalTokens: 1,
  });
  assert.deepEqual(secondaryBefore.subsequentParts, { "notes.md": 1 });
  assert.equal(secondaryBefore.subsequentUnattributedTokens, 0);
  assert.equal(
    secondaryBefore.totalTokens,
    estimateItemSize(EXPECTED_CHECKPOINTS[6].text),
  );

  // Check the full history including the empty reset and interleaved secondary replacement.
  const full = usagePartResetBoundaries(SYNTHETIC_EVENTS);
  assert.deepEqual(
    full.map((entry) => entry.name),
    ["primary", "secondary"],
  );

  for (const summary of full) {
    const expectedSteps = [];
    let previousTokens = 0;
    for (let i = 0; i < EXPECTED_CHECKPOINTS.length; i += 1) {
      const checkpoint = EXPECTED_CHECKPOINTS[i];
      if (checkpoint.name !== summary.name) continue;
      const totalTokens = estimateItemSize(checkpoint.text);
      expectedSteps.push({
        eventIndex: i,
        deltaTokens: totalTokens - previousTokens,
        totalTokens,
      });
      previousTokens = totalTokens;
    }
    assert.deepEqual(
      summary.steps,
      expectedSteps,
      `step totals and deltas for ${summary.name} match estimateItemSize`,
    );
    assert.equal(summary.totalTokens, previousTokens);
  }

  const [primary, secondary] = full;
  assert.equal(primary.beforeReplacementTokens, 3);
  assert.deepEqual(primary.lastReset, {
    eventIndex: 8,
    empty: true,
    deltaTokens: -3,
    totalTokens: 0,
  });
  assert.deepEqual(primary.subsequentParts, { "after.md": 2 });
  assert.equal(primary.subsequentUnattributedTokens, 0);
  assert.equal(primary.totalTokens, estimateItemSize("😀xyzw"));

  assert.equal(secondary.beforeReplacementTokens, 2);
  assert.deepEqual(secondary.lastReset, {
    eventIndex: 9,
    empty: false,
    deltaTokens: -1,
    totalTokens: 1,
  });
  assert.deepEqual(secondary.subsequentParts, {});
  assert.equal(secondary.subsequentUnattributedTokens, 0);
  assert.equal(secondary.totalTokens, estimateItemSize("𐐷"));
});

test("calibrates checkpoint observations across adjacent Unicode cutoffs and updates denominators after replacement", () => {
  const cutPoints = [1, 2, 3];

  // Confirm adjacent Unicode checkpoint lengths sit on opposite sides of cutoffs.
  assert.equal(estimateItemSize(EXPECTED_CHECKPOINTS[8].text), 0); // "" -> [0, 1)
  assert.equal(estimateItemSize(EXPECTED_CHECKPOINTS[4].text), 1); // "𐐷abc" (4 cp) -> [1, 2)
  assert.equal(estimateItemSize(EXPECTED_CHECKPOINTS[5].text), 2); // "𐐷abcd" (5 cp) -> [2, 3)
  assert.equal(estimateItemSize(EXPECTED_CHECKPOINTS[3].text), 3); // "base😀abcd" (9 cp) -> [3, null)

  const beforeReplacementObservations = [
    {
      id: "synthetic-primary-base",
      context: EXPECTED_CHECKPOINTS[0].text, // 1 tok
      measuredTokens: 2,
      source: "synthetic:primary",
    },
    {
      id: "synthetic-primary-zero-measured",
      context: EXPECTED_CHECKPOINTS[4].text, // 1 tok
      measuredTokens: 0,
      source: "synthetic:primary",
    },
    {
      id: "synthetic-primary-missing-null",
      context: EXPECTED_CHECKPOINTS[10].text, // 1 tok
      measuredTokens: null,
      source: "synthetic:primary",
    },
    {
      id: "synthetic-primary-five-cp",
      context: EXPECTED_CHECKPOINTS[5].text, // 2 tok
      measuredTokens: 1,
      source: "synthetic:primary",
    },
    {
      id: "synthetic-primary-missing-omitted",
      context: EXPECTED_CHECKPOINTS[1].text, // 2 tok
      source: "synthetic:primary",
    },
    {
      id: "synthetic-primary-nine-cp",
      context: EXPECTED_CHECKPOINTS[3].text, // 3 tok
      measuredTokens: 4,
      source: "synthetic:primary",
    },
    {
      id: "synthetic-secondary-three-cp",
      context: EXPECTED_CHECKPOINTS[2].text, // 1 tok
      measuredTokens: 1,
      source: "synthetic:secondary",
    },
    {
      id: "synthetic-secondary-seven-cp",
      context: EXPECTED_CHECKPOINTS[6].text, // 2 tok
      measuredTokens: 3,
      source: "synthetic:secondary",
    },
  ];

  const beforeReport = reportEstimateLengthCalibration(
    beforeReplacementObservations,
    cutPoints,
  );

  assert.deepEqual(beforeReport, {
    cutPoints: [1, 2, 3],
    intervals: [
      { startInclusive: 0, endExclusive: 1 },
      { startInclusive: 1, endExclusive: 2 },
      { startInclusive: 2, endExclusive: 3 },
      { startInclusive: 3, endExclusive: null },
    ],
    sources: [
      {
        source: "synthetic:primary",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 1,
            measuredCount: 0,
            missingCount: 0,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 1,
            endExclusive: 2,
            measuredCount: 2, // base (2) and synthetic zero (0); null excluded
            missingCount: 1,
            averageEstimatedTokens: 1,
            averageMeasuredTokens: 1,
            signedBias: 0,
          },
          {
            startInclusive: 2,
            endExclusive: 3,
            measuredCount: 1,
            missingCount: 1, // omitted excluded from denominator
            averageEstimatedTokens: 2,
            averageMeasuredTokens: 1,
            signedBias: 1,
          },
          {
            startInclusive: 3,
            endExclusive: null,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 3,
            averageMeasuredTokens: 4,
            signedBias: -1,
          },
        ],
      },
      {
        source: "synthetic:secondary",
        intervals: [
          {
            startInclusive: 0,
            endExclusive: 1,
            measuredCount: 0,
            missingCount: 0,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
          {
            startInclusive: 1,
            endExclusive: 2,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 1,
            averageMeasuredTokens: 1,
            signedBias: 0,
          },
          {
            startInclusive: 2,
            endExclusive: 3,
            measuredCount: 1,
            missingCount: 0,
            averageEstimatedTokens: 2,
            averageMeasuredTokens: 3,
            signedBias: -1,
          },
          {
            startInclusive: 3,
            endExclusive: null,
            measuredCount: 0,
            missingCount: 0,
            averageEstimatedTokens: null,
            averageMeasuredTokens: null,
            signedBias: null,
          },
        ],
      },
    ],
  });

  // Replace two primary samples so they move into lower intervals:
  // - nine-cp ("base😀abcd", 3 tok) resets to "" (0 tok), keeping measuredTokens: 4
  // - five-cp ("𐐷abcd", 2 tok) resets to "𐐷abc" (1 tok), keeping measuredTokens: 1
  // Also add an omitted-measurement empty reset to confirm missing != synthetic zero in [0, 1).
  const afterReplacementObservations = beforeReplacementObservations
    .map((obs) => {
      if (obs.id === "synthetic-primary-nine-cp") {
        return { ...obs, context: EXPECTED_CHECKPOINTS[8].text };
      }
      if (obs.id === "synthetic-primary-five-cp") {
        return { ...obs, context: EXPECTED_CHECKPOINTS[4].text };
      }
      return obs;
    })
    .concat({
      id: "synthetic-primary-empty-missing",
      context: EXPECTED_CHECKPOINTS[8].text,
      source: "synthetic:primary",
    });

  const afterReport = reportEstimateLengthCalibration(
    afterReplacementObservations,
    cutPoints,
  );

  assert.deepEqual(afterReport.sources[0], {
    source: "synthetic:primary",
    intervals: [
      {
        startInclusive: 0,
        endExclusive: 1,
        measuredCount: 1,
        missingCount: 1,
        averageEstimatedTokens: 0,
        averageMeasuredTokens: 4,
        signedBias: -4,
      },
      {
        startInclusive: 1,
        endExclusive: 2,
        measuredCount: 3, // base (2), zero (0), and moved five-cp (1)
        missingCount: 1,
        averageEstimatedTokens: 1,
        averageMeasuredTokens: 1,
        signedBias: 0,
      },
      {
        startInclusive: 2,
        endExclusive: 3,
        measuredCount: 0, // denominator drops to 0 after move
        missingCount: 1, // omitted remains counted as missing
        averageEstimatedTokens: null,
        averageMeasuredTokens: null,
        signedBias: null,
      },
      {
        startInclusive: 3,
        endExclusive: null,
        measuredCount: 0,
        missingCount: 0,
        averageEstimatedTokens: null,
        averageMeasuredTokens: null,
        signedBias: null,
      },
    ],
  });

  // Secondary source denominators and signed errors are unaffected.
  assert.deepEqual(afterReport.sources[1], beforeReport.sources[1]);

  // No non-empty checkpoint text leaks into calibration reports.
  for (const checkpoint of EXPECTED_CHECKPOINTS) {
    if (checkpoint.text.length === 0) continue;
    assert.equal(JSON.stringify(beforeReport).includes(checkpoint.text), false);
    assert.equal(JSON.stringify(afterReport).includes(checkpoint.text), false);
  }
});
