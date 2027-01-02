import test from "node:test";
import assert from "node:assert/strict";
import { calculateStagedSkillGrowth } from "../packages/core/src/score-staged-skill-growth.ts";
import { compareReadOrderPeaks } from "../packages/core/src/score-read-order-peaks.ts";

const skill = (tokens, extra = {}) => ({
  kind: "skill",
  tokens,
  loaded: true,
  ...extra,
});

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  ...extra,
});

test("equal final scores with different peaks expose hidden strong warning", () => {
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(50) },
    { key: "skill-b", item: skill(50) },
  ];

  // With count=2, totalContext=1000, multiplier=5:
  // raw = (2 + 5 * tokens / 10) / 2 = 1 + tokens / 4
  // strong-warning starts at 75.0 => tokens >= 296
  const first = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 300 }, // total 350 -> 88.5 strong-warning
      { key: "skill-b", tokens: 100 }, // total 400 -> 101 strong-warning
      { key: "skill-a", tokens: 50 }, // total 150 -> 38.5 warning
    ],
  };
  const second = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 300 }, // total 350 -> 88.5 strong-warning
      { key: "skill-a", tokens: 50 }, // total 100 -> 26 warning
      { key: "skill-b", tokens: 100 }, // total 150 -> 38.5 warning
    ],
  };

  // Same ordered reads within each item: skill-a [150, 50], skill-b [50].
  // Contracting skill-b first avoids the strong-warning peak while ending identically.
  const initial2 = { totalContext: 1_000 };
  const items2 = [
    { key: "skill-a", item: skill(0) },
    { key: "skill-b", item: skill(200) },
  ];
  const orderA = {
    initial: initial2,
    items: items2,
    reads: [
      { key: "skill-a", tokens: 150 }, // total 350 -> 88.5 (strong-warning)
      { key: "skill-b", tokens: 50 }, // total 200 -> 51 (slow-down)
      { key: "skill-a", tokens: 50 }, // total 100 -> 26 (warning)
    ],
  };
  const orderB = {
    initial: initial2,
    items: items2,
    reads: [
      { key: "skill-b", tokens: 50 }, // total 50 -> 13.5 (good)
      { key: "skill-a", tokens: 150 }, // total 200 -> 51 (slow-down)
      { key: "skill-a", tokens: 50 }, // total 100 -> 26 (warning)
    ],
  };

  const result = compareReadOrderPeaks(orderA, orderB);
  const directA = calculateStagedSkillGrowth(orderA);
  const directB = calculateStagedSkillGrowth(orderB);

  assert.deepEqual(result.initial, directA.initial);
  assert.deepEqual(result.first, directA);
  assert.deepEqual(result.second, directB);
  assert.equal(result.first.steps[2].score.display, "26");
  assert.equal(result.second.steps[2].score.display, "26");
  assert.deepEqual(result.firstDifferentLevel, {
    step: 1,
    first: directA.steps[0].score,
    second: directB.steps[0].score,
  });
  assert.equal(result.peaks.first?.step, 1);
  assert.equal(result.peaks.first?.display, "88.5");
  assert.equal(result.peaks.second?.step, 0);
  assert.equal(result.peaks.second?.display, "51");
  assert.deepEqual(result.strongWarningOnly, {
    first: [{ startStep: 1, endStep: 1 }],
    second: [],
  });

  // Also verify our first pair preserves exact equality of per-item reads
  const tiedResult = compareReadOrderPeaks(first, second);
  assert.equal(tiedResult.peaks.first?.display, "101");
  assert.equal(tiedResult.peaks.second?.display, "88.5");
  assert.equal(
    tiedResult.first.steps[2].score.display,
    tiedResult.second.steps[2].score.display,
  );
  assert.deepEqual(tiedResult.strongWarningOnly, {
    first: [{ startStep: 2, endStep: 2 }],
    second: [],
  });
});

test("tracks interleaved expansion and contraction with multiple disjoint strong-warning intervals", () => {
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(100) },
    { key: "skill-b", item: skill(100) },
  ];
  // raw = 1 + totalTokens / 4; strong-warning when totalTokens >= 296
  const readsA = [
    { key: "skill-a", tokens: 250 }, // step 1: 350 -> strong-warning
    { key: "skill-a", tokens: 50 }, // step 2: 150 -> warning
    { key: "skill-b", tokens: 10 }, // step 3: 60 -> good
    { key: "skill-b", tokens: 250 }, // step 4: 300 -> strong-warning
    { key: "skill-a", tokens: 20 }, // step 5: 270 -> slow-down
    { key: "skill-b", tokens: 300 }, // step 6: 320 -> strong-warning
  ];
  // Same per-item ordered reads:
  // skill-a: [250, 50, 20]
  // skill-b: [10, 250, 300]
  const readsB = [
    { key: "skill-b", tokens: 10 }, // step 1: 110 -> 28.5 warning
    { key: "skill-a", tokens: 250 }, // step 2: 260 -> 66 slow-down
    { key: "skill-a", tokens: 50 }, // step 3: 60 -> 16 good
    { key: "skill-a", tokens: 20 }, // step 4: 30 -> 8.5 good
    { key: "skill-b", tokens: 250 }, // step 5: 270 -> 68.5 slow-down
    { key: "skill-b", tokens: 300 }, // step 6: 320 -> 81 strong-warning (both!)
  ];

  const result = compareReadOrderPeaks(
    { initial, items, reads: readsA },
    { initial, items, reads: readsB },
  );

  assert.equal(result.firstDifferentLevel?.step, 1);
  assert.equal(result.firstDifferentLevel?.first.level, "strong-warning");
  assert.equal(result.firstDifferentLevel?.second.level, "warning");
  assert.deepEqual(result.strongWarningOnly, {
    first: [
      { startStep: 1, endStep: 1 },
      { startStep: 4, endStep: 4 },
    ],
    second: [],
  });
  assert.equal(result.peaks.first?.step, 1);
  assert.equal(result.peaks.first?.display, "88.5");
  assert.equal(result.peaks.second?.step, 6);
  assert.equal(result.peaks.second?.display, "81");
});

test("reports disjoint strong-warning intervals for both orders in one comparison", () => {
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(100) },
    { key: "skill-b", item: skill(100) },
  ];
  // skill-a: [260, 40]
  // skill-b: [260, 40]
  const orderA = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 260 }, // total 360 -> strong-warning (only A)
      { key: "skill-a", tokens: 40 }, // total 140 -> warning
      { key: "skill-b", tokens: 260 }, // total 300 -> strong-warning (only A)
      { key: "skill-b", tokens: 40 }, // total 80 -> good
    ],
  };
  const orderB = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 260 }, // total 360 -> strong-warning (both)
      { key: "skill-b", tokens: 260 }, // total 520 -> strong-warning (only B)
      { key: "skill-a", tokens: 40 }, // total 300 -> strong-warning (both)
      { key: "skill-b", tokens: 40 }, // total 80 -> good
    ],
  };

  const result = compareReadOrderPeaks(orderA, orderB);
  assert.equal(result.firstDifferentLevel?.step, 2);
  assert.deepEqual(result.strongWarningOnly, {
    first: [],
    second: [{ startStep: 2, endStep: 2 }],
  });
  assert.equal(result.peaks.first?.step, 1);
  assert.equal(result.peaks.first?.display, "91");
  assert.equal(result.peaks.second?.step, 2);
  assert.equal(result.peaks.second?.display, "131");
});

test("keeps the first step on repeated sizes and tied peaks including step 0", () => {
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(200) },
    { key: "skill-b", item: skill(100) },
  ];

  // Initial total = 300 -> 76 (strong-warning)
  const orderA = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 200 }, // repeated -> 76
      { key: "skill-b", tokens: 100 }, // repeated -> 76
      { key: "skill-a", tokens: 100 }, // total 200 -> 51
      { key: "skill-b", tokens: 50 }, // total 150 -> 38.5
    ],
  };
  const orderB = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 200 }, // repeated -> 76
      { key: "skill-a", tokens: 100 }, // total 200 -> 51
      { key: "skill-b", tokens: 100 }, // total 200 -> 51
      { key: "skill-b", tokens: 50 }, // total 150 -> 38.5
    ],
  };

  const result = compareReadOrderPeaks(orderA, orderB);
  assert.equal(result.peaks.first?.step, 0);
  assert.equal(result.peaks.first?.display, "76");
  assert.equal(result.peaks.second?.step, 0);
  assert.equal(result.peaks.second?.display, "76");
  assert.equal(result.firstDifferentLevel?.step, 2);
  assert.deepEqual(result.strongWarningOnly, {
    first: [{ startStep: 2, endStep: 2 }],
    second: [],
  });
});

test("handles repeated peak reached after initial baseline", () => {
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(50) },
    { key: "skill-b", item: skill(50) },
  ];
  const reads = [
    { key: "skill-a", tokens: 200 }, // total 250 -> 63.5
    { key: "skill-b", tokens: 50 }, // repeated total 250 -> 63.5
    { key: "skill-a", tokens: 200 }, // repeated total 250 -> 63.5
  ];

  const result = compareReadOrderPeaks(
    { initial, items, reads },
    { initial, items, reads },
  );
  assert.equal(result.peaks.first?.step, 1);
  assert.equal(result.peaks.first?.display, "63.5");
  assert.equal(result.peaks.second?.step, 1);
  assert.equal(result.firstDifferentLevel, null);
  assert.deepEqual(result.strongWarningOnly, { first: [], second: [] });
});

test("handles unknown and zero capacity cleanly", () => {
  const items = [
    { key: "skill-a", item: skill(100) },
    { key: "skill-b", item: skill(200) },
  ];
  const orderA = {
    initial: {},
    items,
    reads: [
      { key: "skill-a", tokens: 300 },
      { key: "skill-b", tokens: 400 },
    ],
  };
  const orderB = {
    initial: {},
    items,
    reads: [
      { key: "skill-b", tokens: 400 },
      { key: "skill-a", tokens: 300 },
    ],
  };

  const unknown = compareReadOrderPeaks(orderA, orderB);
  assert.equal(unknown.initial.display, "unknown");
  assert.equal(unknown.initial.level, null);
  assert.equal(unknown.firstDifferentLevel, null);
  assert.deepEqual(unknown.peaks, { first: null, second: null });
  assert.deepEqual(unknown.strongWarningOnly, { first: [], second: [] });

  const zero = compareReadOrderPeaks(
    { ...orderA, initial: { totalContext: 0 } },
    { ...orderB, initial: { totalContext: 0 } },
  );
  assert.equal(zero.initial.display, "unknown");
  assert.deepEqual(zero.peaks, { first: null, second: null });
  assert.equal(zero.firstDifferentLevel, null);
  assert.deepEqual(zero.strongWarningOnly, { first: [], second: [] });
});

test("respects half-up rounding ties at warning and strong-warning thresholds", () => {
  // With 1 item, totalContext=1000, default multiplier=5:
  // raw = (1 + 5 * tokens / 1000 * 100) / 2 = (1 + tokens / 2) / 2
  // tokens = 97.8  => raw = 24.95  -> display "25" (warning)
  // tokens = 297.7 => raw = 74.925 -> display "74.9" (slow-down)
  // tokens = 297.8 => raw = 74.95  -> display "75" (strong-warning)
  const initial = { totalContext: 1_000 };
  const items = [
    { key: "skill-a", item: skill(0) },
    { key: "skill-b", item: skill(0) },
  ];
  // With 2 items, raw = 1 + totalTokens / 4:
  // totalTokens = 295.8 => raw = 74.95 -> "75" (strong-warning)
  // totalTokens = 295.7 => raw = 74.925 -> "74.9" (slow-down)
  // totalTokens = 95.8  => raw = 24.95 -> "25" (warning)
  const orderA = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 95.8 }, // total 95.8 -> "25" warning
      { key: "skill-b", tokens: 200 }, // total 295.8 -> "75" strong-warning
      { key: "skill-a", tokens: 95.7 }, // total 295.7 -> "74.9" slow-down
    ],
  };
  const orderB = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 95.8 }, // total 95.8 -> "25" warning
      { key: "skill-a", tokens: 95.7 }, // total 95.7 -> "24.9" good
      { key: "skill-b", tokens: 200 }, // total 295.7 -> "74.9" slow-down
    ],
  };

  const result = compareReadOrderPeaks(orderA, orderB);
  assert.equal(result.first.steps[0].score.display, "25");
  assert.equal(result.first.steps[0].score.level, "warning");
  assert.equal(result.first.steps[1].score.display, "75");
  assert.equal(result.first.steps[1].score.level, "strong-warning");
  assert.equal(result.first.steps[2].score.display, "74.9");
  assert.equal(result.first.steps[2].score.level, "slow-down");
  assert.equal(result.second.steps[1].score.display, "24.9");
  assert.equal(result.second.steps[1].score.level, "good");
  assert.equal(result.firstDifferentLevel?.step, 2);
  assert.equal(result.peaks.first?.step, 2);
  assert.equal(result.peaks.first?.display, "75");
  assert.equal(result.peaks.second?.step, 3);
  assert.equal(result.peaks.second?.display, "74.9");
  assert.deepEqual(result.strongWarningOnly, {
    first: [{ startStep: 2, endStep: 2 }],
    second: [],
  });
});

test("handles code-mode tool definition visibility with fixed resident capacity", () => {
  const initial = { freeContext: 1_000 };
  const items = [
    {
      key: "code-tool",
      item: tool(100, { resident: true, definitionInContext: false }),
    },
    { key: "skill-a", item: skill(50) },
  ];
  const orderA = {
    initial,
    items,
    reads: [
      { key: "code-tool", tokens: 260, definitionInContext: true },
      { key: "skill-a", tokens: 50 },
    ],
  };
  const orderB = {
    initial,
    items,
    reads: [
      { key: "skill-a", tokens: 50 },
      { key: "code-tool", tokens: 260, definitionInContext: true },
    ],
  };

  const result = compareReadOrderPeaks(orderA, orderB);
  assert.equal(result.initial.contextCapacity, 1_000);
  assert.equal(result.first.steps[0].score.level, "strong-warning");
  assert.equal(result.second.steps[0].score.level, "good");
  assert.equal(result.firstDifferentLevel?.step, 1);
  assert.deepEqual(result.strongWarningOnly, {
    first: [{ startStep: 1, endStep: 1 }],
    second: [],
  });
});

test("handles empty read sequences and preserves input purity", () => {
  const orderA = {
    initial: { totalContext: 1_000, multiplier: 5 },
    items: [{ key: "skill-a", item: skill(100) }],
    reads: [],
  };
  const orderB = {
    initial: { totalContext: 1_000, multiplier: 5 },
    items: [{ key: "skill-a", item: skill(100) }],
    reads: [],
  };
  const snapA = structuredClone(orderA);
  const snapB = structuredClone(orderB);

  const result = compareReadOrderPeaks(orderA, orderB);
  assert.deepEqual(orderA, snapA);
  assert.deepEqual(orderB, snapB);
  assert.equal(result.firstDifferentLevel, null);
  assert.equal(result.peaks.first?.step, 0);
  assert.equal(result.peaks.second?.step, 0);
  assert.deepEqual(result.strongWarningOnly, { first: [], second: [] });
});

test("rejects mismatched measurements, mismatched items, reordered per-item reads, and invalid inputs", () => {
  const base = {
    initial: { totalContext: 1_000 },
    items: [
      { key: "skill-a", item: skill(100) },
      { key: "skill-b", item: skill(100) },
    ],
    reads: [
      { key: "skill-a", tokens: 150 },
      { key: "skill-a", tokens: 200 },
      { key: "skill-b", tokens: 120 },
    ],
  };

  // Mismatched initial measurement
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        initial: { totalContext: 2_000 },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        initial: { totalContext: 1_000, multiplier: 6 },
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        initial: { freeContext: 1_000 },
      }),
    RangeError,
  );

  // Mismatched initial items
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        items: [
          { key: "skill-a", item: skill(101) },
          { key: "skill-b", item: skill(100) },
        ],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        items: [{ key: "skill-a", item: skill(100) }],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        items: [
          { key: "skill-a", item: skill(100, { loaded: false }) },
          { key: "skill-b", item: skill(100) },
        ],
      }),
    RangeError,
  );

  // Reordered reads within the same item
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        reads: [
          { key: "skill-a", tokens: 200 },
          { key: "skill-a", tokens: 150 },
          { key: "skill-b", tokens: 120 },
        ],
      }),
    RangeError,
  );

  // Missing read or extra read for an item
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        reads: [
          { key: "skill-a", tokens: 150 },
          { key: "skill-b", tokens: 120 },
        ],
      }),
    RangeError,
  );

  // Different definitionInContext flag on a read
  assert.throws(
    () =>
      compareReadOrderPeaks(base, {
        ...base,
        reads: [
          { key: "skill-a", tokens: 150, definitionInContext: true },
          { key: "skill-a", tokens: 200 },
          { key: "skill-b", tokens: 120 },
        ],
      }),
    RangeError,
  );

  // Invalid values / sparse slots / unknown keys / duplicates
  assert.throws(
    () =>
      compareReadOrderPeaks(
        { ...base, reads: [{ key: "missing", tokens: 100 }] },
        { ...base, reads: [{ key: "missing", tokens: 100 }] },
      ),
    RangeError,
  );
  const sparseReads = [];
  sparseReads[1] = { key: "skill-a", tokens: 100 };
  assert.throws(
    () => compareReadOrderPeaks({ ...base, reads: sparseReads }, base),
    TypeError,
  );
  assert.throws(
    () =>
      compareReadOrderPeaks(
        { ...base, reads: [{ key: "skill-a", tokens: -1 }] },
        { ...base, reads: [{ key: "skill-a", tokens: -1 }] },
      ),
    RangeError,
  );
  assert.throws(() => compareReadOrderPeaks(null, base), TypeError);
});
