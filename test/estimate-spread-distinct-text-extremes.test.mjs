import test from "node:test";
import assert from "node:assert/strict";
import { estimateEqualLengthSpread } from "../packages/core/src/estimate-equal-length-spread.ts";

function reading(id, context, measuredTokens, source = "synthetic:a") {
  return { id, context, measuredTokens, source };
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// Only for small fixtures with a known source and code point length.
function exhaustiveGroup(rows) {
  const measured = rows.filter((row) => row.measuredTokens != null);
  const pairs = [];
  for (const left of measured) {
    for (const right of measured) {
      if (left.context >= right.context) continue;
      const gap = Math.abs(left.measuredTokens - right.measuredTokens);
      pairs.push({ left, right, gap });
    }
  }
  // Stable sorting leaves input order as the last tie-break for reused IDs.
  const [best] = pairs.sort(
    (a, b) =>
      b.gap - a.gap ||
      compare(a.left.id, b.left.id) ||
      compare(a.right.id, b.right.id) ||
      compare(a.left.context, b.left.context) ||
      compare(a.right.context, b.right.context),
  );
  const [min, max] = best
    ? [best.left, best.right].sort(
        (a, b) => a.measuredTokens - b.measuredTokens,
      )
    : [];
  const codePointLength = [...rows[0].context].length;
  return {
    source: rows[0].source,
    codePointLength,
    estimatedTokens: Math.ceil(codePointLength / 4),
    observationCount: rows.length,
    distinctTextCount: new Set(rows.map((row) => row.context)).size,
    measuredCount: measured.length,
    missingCount: rows.length - measured.length,
    measuredRange: best
      ? {
          min: min.measuredTokens,
          max: max.measuredTokens,
          spread: best.gap,
          minObservationId: min.id,
          maxObservationId: max.id,
        }
      : null,
    greatestPairwiseGap: best
      ? {
          gap: best.gap,
          leftObservationId: best.left.id,
          rightObservationId: best.right.id,
        }
      : null,
  };
}

test("matches exhaustive pairs for repeated, tied, zero and missing readings in either order", () => {
  const counts = [null, 0, 3, 6];
  const slots = [
    ["z", "textA"],
    ["b", "textA"],
    ["d", "textB"],
    ["c", "text😀"],
    ["a", "text😀"],
  ];
  // Vary every slot independently, including groups with no comparable pair.
  for (let i = 0; i < counts.length ** slots.length; i++) {
    const rows = slots.map(([id, text], position) =>
      reading(
        id,
        text,
        counts[Math.floor(i / counts.length ** position) % counts.length],
      ),
    );
    const expected = [exhaustiveGroup(rows)];
    assert.deepEqual(estimateEqualLengthSpread(rows), expected);
    const shuffled = [rows[3], rows[1], rows[4], rows[2], rows[0]];
    assert.deepEqual(estimateEqualLengthSpread(shuffled), expected);
  }
});

test("breaks otherwise identical ID ties in text order then reading order", () => {
  const rows = [
    reading("same", "ccc", 5),
    reading("same", "bbb", 10),
    reading("same", "aaa", 5),
    reading("same", "bbb", 0),
  ];
  for (const order of [rows, rows.toReversed()]) {
    assert.deepEqual(estimateEqualLengthSpread(order), [
      exhaustiveGroup(order),
    ]);
  }
});

test("keeps sources and equal estimates at different lengths separate without leaking text", () => {
  const short = [
    reading("one", "sample:", 0),
    reading("two", "sample:", 100),
    reading("absent", "sample?"),
  ];
  const long = [
    reading("other", "sample:B", 5),
    reading("high", "sample:😀", 10),
    reading("low", "sample:😀", 0),
    reading("unknown", "sample:B", null),
  ];
  const other = [
    reading("zero", "sample:😀", 0, "synthetic:b"),
    reading("many", "sample:B", 90, "synthetic:b"),
  ];
  const result = estimateEqualLengthSpread([...other, ...long, ...short]);
  assert.deepEqual(result, [short, long, other].map(exhaustiveGroup));
  assert.equal(JSON.stringify(result).includes("sample"), false);
});

test("finds the known cross-text gap in a large single-length group", () => {
  const rows = Array.from({ length: 40_000 }, (_, i) =>
    reading(`reading-${i}`, String(i).padStart(5, "0"), i === 37_000 ? 1 : 50),
  );
  rows.push(
    reading("lowest", "01234", 0),
    reading("highest", "01234", 100),
    reading("missing", "99999", null),
  );

  assert.deepEqual(estimateEqualLengthSpread(rows), [
    {
      source: "synthetic:a",
      codePointLength: 5,
      estimatedTokens: 2,
      observationCount: 40_003,
      distinctTextCount: 40_001,
      measuredCount: 40_002,
      missingCount: 1,
      measuredRange: {
        min: 1,
        max: 100,
        spread: 99,
        minObservationId: "reading-37000",
        maxObservationId: "highest",
      },
      greatestPairwiseGap: {
        gap: 99,
        leftObservationId: "highest",
        rightObservationId: "reading-37000",
      },
    },
  ]);
});
