import assert from "node:assert/strict";
import test from "node:test";
import { analyzeEstimateUnloadOrder } from "../packages/core/src/estimate-unload-order-errors.ts";
import { compareItemEstimates } from "../packages/core/src/item-estimate-comparison.ts";

function sample(id, context, measuredTokens) {
  return { id, context, measuredTokens, source: "synthetic" };
}

function pairs(n) {
  return (n * (n - 1)) / 2;
}

function pairLoop(observations) {
  const { items } = compareItemEstimates(observations);
  const measured = items.filter((item) => item.status === "measured");
  const unknownIds = items
    .filter((item) => item.status === "unknown")
    .map((item) => item.id)
    .sort();
  const pairCounts = {
    total: pairs(measured.length),
    correctlyOrdered: 0,
    reversed: 0,
    estimateTies: 0,
    measuredTies: 0,
  };

  for (let i = 0; i < measured.length; i++) {
    for (let j = i + 1; j < measured.length; j++) {
      const a = measured[i];
      const b = measured[j];
      const estimateTie = a.estimatedTokens === b.estimatedTokens;
      const measuredTie = a.measuredTokens === b.measuredTokens;
      if (estimateTie) pairCounts.estimateTies++;
      if (measuredTie) pairCounts.measuredTies++;
      if (estimateTie || measuredTie) continue;
      const estimatedSmaller = a.estimatedTokens < b.estimatedTokens;
      const measuredSmaller = a.measuredTokens < b.measuredTokens;
      if (estimatedSmaller === measuredSmaller) {
        pairCounts.correctlyOrdered++;
      } else {
        pairCounts.reversed++;
      }
    }
  }

  function leaders(field) {
    return measured
      .filter((item) => measured.every((other) => item[field] >= other[field]))
      .map((item) => item.id)
      .sort();
  }
  const estimatedLeaderIds = leaders("estimatedTokens");
  const measuredLeaderIds = leaders("measuredTokens");
  return {
    measuredItemCount: measured.length,
    unknownObservationCount: unknownIds.length,
    unknownIds,
    pairCounts,
    estimatedLeaderIds,
    measuredLeaderIds,
    missedMeasuredLeaderIds: measuredLeaderIds.filter(
      (id) => !estimatedLeaderIds.includes(id),
    ),
  };
}

function* permutations(values) {
  if (values.length === 0) yield [];
  for (const [i, value] of values.entries()) {
    for (const rest of permutations(values.toSpliced(i, 1))) {
      yield [value, ...rest];
    }
  }
}

test("matches every field of the pair loop across Unicode rounding boundaries and overlapping ties", () => {
  const rows = [
    sample("empty", "", 3),
    sample("z", "🧭界e\u0301", 12),
    sample("a", "猫", 12),
    sample("shared", "🧭界e\u0301!", 12),
    sample("b", "🧭".repeat(8), 0),
    sample("missing", "unknown context", null),
  ];
  for (const order of permutations(rows)) {
    assert.deepEqual(analyzeEstimateUnloadOrder(order), pairLoop(order));
  }
});

test("matches the pair loop when sparse measurements move between repeated estimates", () => {
  const contexts = ["🐾", "🐾", "12345", "abcde", "界".repeat(9)];
  for (const values of permutations([0, 0, 2, 11, 2 ** 40])) {
    const rows = contexts.map((text, i) => sample(`id-${i}`, text, values[i]));
    assert.deepEqual(analyzeEstimateUnloadOrder(rows), pairLoop(rows));
  }
});

test("keeps missing observations separate from zero and preserves duplicate leader ids", () => {
  const unknown = [
    sample("z", "unmeasured text", null),
    { id: "a", context: "omitted reading", source: "synthetic" },
  ];
  const zero = sample("zero", "", 0);
  for (const rows of [
    [],
    unknown,
    [zero],
    [...unknown, zero],
    [zero, zero, ...unknown],
  ]) {
    assert.deepEqual(
      analyzeEstimateUnloadOrder(Object.freeze(rows)),
      pairLoop(rows),
    );
  }
});

test("retains validation of unknown rows, invalid measurements and aggregate error", () => {
  assert.throws(
    () => analyzeEstimateUnloadOrder([sample("", "text", null)]),
    TypeError,
  );
  assert.throws(
    () => analyzeEstimateUnloadOrder([sample("negative", "text", -1)]),
    RangeError,
  );
  assert.throws(
    () =>
      analyzeEstimateUnloadOrder([
        sample("limit", "", Number.MAX_SAFE_INTEGER),
        sample("extra", "text", 0),
      ]),
    /Aggregate absolute error/,
  );
});

test("a long strictly reversed sequence reverses every pair", () => {
  const n = 4096;
  const rows = Array.from({ length: n }, (_, i) =>
    sample(`id-${i}`, "x".repeat(4 * i), n - 1 - i),
  );
  const result = analyzeEstimateUnloadOrder(rows);
  assert.deepEqual(result.pairCounts, {
    total: pairs(n),
    correctlyOrdered: 0,
    reversed: pairs(n),
    estimateTies: 0,
    measuredTies: 0,
  });
  assert.deepEqual(result.estimatedLeaderIds, [`id-${n - 1}`]);
  assert.deepEqual(result.measuredLeaderIds, ["id-0"]);
  assert.deepEqual(result.missedMeasuredLeaderIds, ["id-0"]);
});

test("large tied groups count both kinds of tie independently beyond 32-bit totals", () => {
  const n = 20_000;
  const rows = [];
  for (let i = 0; i < n; i++) {
    rows.push(
      sample(`a-${i}`, "a", 0),
      sample(`b-${i}`, "a", 2),
      sample(`c-${i}`, "abcde", 0),
      sample(`d-${i}`, "abcde", 2),
      sample(`e-${i}`, "abcde", 10),
    );
  }

  // Only a-d, a-e and b-e agree strictly. Only b-c is reversed.
  assert.deepEqual(analyzeEstimateUnloadOrder(rows).pairCounts, {
    total: pairs(5 * n),
    correctlyOrdered: 3 * n * n,
    reversed: n * n,
    estimateTies: pairs(2 * n) + pairs(3 * n),
    measuredTies: 2 * pairs(2 * n) + pairs(n),
  });
});
