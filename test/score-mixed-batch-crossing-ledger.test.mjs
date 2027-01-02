import test from "node:test";
import assert from "node:assert/strict";
import { explainScoreMixedBatchCrossings } from "../packages/core/src/score-mixed-batch-crossing-ledger.ts";

const tool = (tokens, extra = {}) => ({
  kind: "tool",
  tokens,
  loaded: true,
  definitionInContext: true,
  ...extra,
});

const rawNumber = (fraction) =>
  fraction === null
    ? null
    : Number(fraction.numerator) / Number(fraction.denominator);

test("checks the five documented starting scores as baselines", () => {
  const cases = [
    {
      initial: { totalContext: 1_000_000 },
      tokens: 900,
      exact: [29n, 2n],
      raw: 14.5,
      display: "14.5",
      level: "good",
    },
    {
      initial: { totalContext: 200_000 },
      tokens: 300,
      exact: [35n, 2n],
      raw: 17.5,
      display: "17.5",
      level: "good",
    },
    {
      initial: { totalContext: 200_000 },
      tokens: 900,
      exact: [65n, 2n],
      raw: 32.5,
      display: "32.5",
      level: "warning",
    },
    {
      initial: { freeContext: 32_000 },
      tokens: 300,
      exact: [455n, 8n],
      raw: 56.875,
      display: "56.9",
      level: "slow-down",
    },
    {
      initial: { freeContext: 60_000 },
      tokens: 900,
      exact: [85n, 1n],
      raw: 85,
      display: "85",
      level: "strong-warning",
    },
  ];

  for (const example of cases) {
    const ledger = explainScoreMixedBatchCrossings({
      initial: example.initial,
      items: [],
      batch: {
        additions: Array.from({ length: 20 }, (_, i) => ({
          key: `item-${String(i).padStart(2, "0")}`,
          item: tool(example.tokens),
        })),
      },
    });
    assert.equal(ledger.intermediateOrderObserved, false);
    assert.equal(ledger.prior.rawScore, 0);
    assert.deepEqual(ledger.completeExactRaw, {
      numerator: example.exact[0],
      denominator: example.exact[1],
    });
    assert.equal(ledger.complete.rawScore, example.raw);
    assert.equal(ledger.complete.display, example.display);
    assert.equal(ledger.complete.level, example.level);
  }
});

test("explains cancelling additions and clears without inventing an intermediate order", () => {
  const ledger = explainScoreMixedBatchCrossings({
    initial: { freeContext: 100_000 },
    items: [
      { key: "old", item: tool(9_000, { resident: true }) },
      { key: "base", item: tool(1_000, { resident: true }) },
    ],
    batch: {
      additions: [{ key: "new", item: tool(9_000) }],
      clears: ["old"],
    },
  });

  assert.equal(ledger.intermediateOrderObserved, false);
  assert.equal(ledger.prior.contextCapacity, 110_000);
  assert.equal(ledger.complete.contextCapacity, 110_000);
  assert.equal(ledger.prior.itemCount, ledger.complete.itemCount);
  assert.equal(ledger.prior.tokensUsed, ledger.complete.tokensUsed);
  assert.deepEqual(ledger.crossings, { upward: [], downward: [] });
  assert.deepEqual(ledger.thresholdLedgers, []);

  const byKey = new Map(ledger.omissions.map((entry) => [entry.key, entry]));
  assert.equal(byKey.get("new").kind, "addition");
  assert.equal(byKey.get("old").kind, "clear");
  // Without clearing "old", both items are present so the score rises.
  assert.ok(byKey.get("old").rawDelta.numerator < 0n);
  // Without adding "new", only "base" remains so the score falls.
  assert.ok(byKey.get("new").rawDelta.numerator > 0n);
  // Exact cancelling magnitudes around the unchanged complete score.
  assert.equal(
    byKey.get("new").rawDelta.numerator,
    -byKey.get("old").rawDelta.numerator,
  );
  assert.equal(
    byKey.get("new").rawDelta.denominator,
    byKey.get("old").rawDelta.denominator,
  );
});

test("identifies tied contributions and shows when no single omission suffices", () => {
  const ledger = explainScoreMixedBatchCrossings({
    initial: { totalContext: 100_000 },
    items: [],
    batch: {
      additions: [
        { key: "b", item: tool(5_000) },
        { key: "a", item: tool(5_000) },
        { key: "c", item: tool(5_000) },
      ],
    },
  });

  assert.equal(ledger.prior.level, "good");
  assert.equal(ledger.complete.level, "warning");
  assert.deepEqual(ledger.crossings, { upward: ["warning"], downward: [] });
  // Complete is (3 + 5 * 15) / 2 = 39; omitting any one gives (2 + 5 * 10) / 2 = 26 (still warning).
  assert.deepEqual(ledger.thresholdLedgers, [
    {
      level: "warning",
      direction: "upward",
      preventingOperationKeys: [],
      noSingleOmissionSuffices: true,
    },
  ]);
  assert.deepEqual(
    ledger.omissions.map((o) => o.key),
    ["a", "b", "c"],
  );
  for (const omission of ledger.omissions) {
    assert.deepEqual(omission.rawDelta, { numerator: 13n, denominator: 1n });
    assert.equal(omission.withoutScore.level, "warning");
    assert.equal(omission.preventedCrossings.length, 0);
    assert.deepEqual(
      omission.tiedContributionKeys,
      ["a", "b", "c"].filter((k) => k !== omission.key),
    );
  }
});

test("tracks one batch crossing several levels upward and downward", () => {
  const upward = explainScoreMixedBatchCrossings({
    initial: { totalContext: 100_000 },
    items: [{ key: "seed", item: tool(9_000) }],
    batch: {
      additions: [
        { key: "small", item: tool(500) },
        { key: "huge", item: tool(20_000) },
      ],
    },
  });
  assert.equal(upward.prior.level, "good");
  assert.equal(upward.complete.level, "strong-warning");
  assert.deepEqual(upward.crossings, {
    upward: ["warning", "slow-down", "strong-warning"],
    downward: [],
  });
  // Omitting "huge" drops back to good, preventing all three crossings.
  // Omitting "small" leaves 2 items, 29,000 tokens -> 73.5 (slow-down), preventing only strong-warning.
  assert.deepEqual(upward.thresholdLedgers, [
    {
      level: "warning",
      direction: "upward",
      preventingOperationKeys: ["huge"],
      noSingleOmissionSuffices: false,
    },
    {
      level: "slow-down",
      direction: "upward",
      preventingOperationKeys: ["huge"],
      noSingleOmissionSuffices: false,
    },
    {
      level: "strong-warning",
      direction: "upward",
      preventingOperationKeys: ["huge", "small"],
      noSingleOmissionSuffices: false,
    },
  ]);

  const downward = explainScoreMixedBatchCrossings({
    initial: { totalContext: 100_000 },
    items: [
      { key: "huge", item: tool(20_000) },
      { key: "mid", item: tool(9_000) },
      { key: "tiny", item: tool(500) },
    ],
    batch: {
      clears: ["huge", "mid"],
    },
  });
  assert.equal(downward.prior.level, "strong-warning");
  assert.equal(downward.complete.level, "good");
  assert.deepEqual(downward.crossings, {
    upward: [],
    downward: ["warning", "slow-down", "strong-warning"],
  });
  // Without clearing "huge", score stays at 52.25 (slow-down): prevents warning & slow-down, not strong-warning.
  // Without clearing "mid", score stays at 24.75 (good): prevents none of them.
  assert.deepEqual(downward.thresholdLedgers, [
    {
      level: "warning",
      direction: "downward",
      preventingOperationKeys: ["huge"],
      noSingleOmissionSuffices: false,
    },
    {
      level: "slow-down",
      direction: "downward",
      preventingOperationKeys: ["huge"],
      noSingleOmissionSuffices: false,
    },
    {
      level: "strong-warning",
      direction: "downward",
      preventingOperationKeys: [],
      noSingleOmissionSuffices: true,
    },
  ]);
});

test("respects retained text on unload and excludes unseen code-mode definitions", () => {
  const ledger = explainScoreMixedBatchCrossings({
    initial: { totalContext: 100_000 },
    items: [
      { key: "kept", item: tool(9_000) },
      {
        key: "hidden",
        item: tool(20_000, { definitionInContext: false }),
      },
    ],
    batch: {
      removals: ["kept"],
      additions: [
        {
          key: "unseen",
          item: tool(20_000, { definitionInContext: false }),
        },
        { key: "shown", item: tool(1_000) },
      ],
    },
  });

  // Unloading "kept" retains its text; "hidden" and "unseen" are excluded.
  assert.equal(ledger.prior.itemCount, 1);
  assert.equal(ledger.prior.tokensUsed, 9_000);
  assert.equal(ledger.complete.itemCount, 2);
  assert.equal(ledger.complete.tokensUsed, 10_000);
  assert.deepEqual(ledger.crossings, { upward: ["warning"], downward: [] });

  const byKey = new Map(ledger.omissions.map((entry) => [entry.key, entry]));
  assert.deepEqual(byKey.get("kept").rawDelta, {
    numerator: 0n,
    denominator: 1n,
  });
  assert.deepEqual(byKey.get("unseen").rawDelta, {
    numerator: 0n,
    denominator: 1n,
  });
  assert.deepEqual(byKey.get("kept").tiedContributionKeys, ["unseen"]);
  assert.deepEqual(byKey.get("unseen").tiedContributionKeys, ["kept"]);
  assert.deepEqual(byKey.get("shown").preventedCrossings, [
    { level: "warning", direction: "upward" },
  ]);
});

test("handles unknown capacity without crashing or reporting fake crossings", () => {
  const ledger = explainScoreMixedBatchCrossings({
    initial: {},
    items: [{ key: "base", item: tool(500) }],
    batch: {
      additions: [{ key: "added", item: tool(1_000) }],
      clears: ["base"],
    },
  });

  assert.equal(ledger.prior.display, "unknown");
  assert.equal(ledger.prior.level, null);
  assert.equal(ledger.priorExactRaw, null);
  assert.equal(ledger.complete.display, "unknown");
  assert.equal(ledger.complete.level, null);
  assert.equal(ledger.completeExactRaw, null);
  assert.deepEqual(ledger.crossings, { upward: [], downward: [] });
  assert.deepEqual(ledger.thresholdLedgers, []);
  for (const omission of ledger.omissions) {
    assert.equal(omission.withoutScore.level, null);
    assert.equal(omission.withoutExactRaw, null);
    assert.equal(omission.rawDelta, null);
    assert.deepEqual(omission.preventedCrossings, []);
    assert.deepEqual(omission.tiedContributionKeys, []);
  }
});

test("supports a custom multiplier and classifies half-up boundaries exactly", () => {
  // With multiplier 2, capacity 100_000:
  // item "base" (1 item, 23_900 tokens) -> (1 + 2 * 23.9) / 2 = 24.4 (good)
  // add "edge" (1 item, 50 tokens) -> (2 + 2 * 23.95) / 2 = 24.95 -> displays "25" (warning)
  const ledger = explainScoreMixedBatchCrossings({
    initial: { totalContext: 100_000, multiplier: 2 },
    items: [{ key: "base", item: tool(23_900) }],
    batch: {
      additions: [{ key: "edge", item: tool(50) }],
    },
  });

  assert.equal(ledger.prior.rawScore, 24.4);
  assert.equal(ledger.prior.display, "24.4");
  assert.equal(ledger.prior.level, "good");
  assert.equal(rawNumber(ledger.completeExactRaw), 24.95);
  assert.equal(ledger.complete.display, "25");
  assert.equal(ledger.complete.level, "warning");
  assert.deepEqual(ledger.crossings, { upward: ["warning"], downward: [] });
  assert.deepEqual(ledger.thresholdLedgers, [
    {
      level: "warning",
      direction: "upward",
      preventingOperationKeys: ["edge"],
      noSingleOmissionSuffices: false,
    },
  ]);
  assert.deepEqual(ledger.omissions[0].rawDelta, {
    numerator: 11n,
    denominator: 20n,
  });
});

test("rejects duplicate edits in a batch without mutating inputs", () => {
  const input = {
    initial: { totalContext: 100_000 },
    items: [{ key: "a", item: tool(1_000) }],
    batch: {
      removals: ["a"],
      clears: ["a"],
    },
  };
  assert.throws(
    () => explainScoreMixedBatchCrossings(input),
    /duplicate edit for key: a/,
  );
});
