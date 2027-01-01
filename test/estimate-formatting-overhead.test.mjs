import assert from "node:assert/strict";
import test from "node:test";
import { estimateFormattingOverhead } from "../packages/core/src/estimate-formatting-overhead.ts";

const compact = (source, id, revision, definition, measuredTokens) => ({
  source,
  id,
  revision,
  format: "compact",
  json: JSON.stringify(definition),
  measuredTokens,
});
const indented = (source, id, revision, definition, measuredTokens) => ({
  source,
  id,
  revision,
  format: "indented",
  json: JSON.stringify(definition, null, 2),
  measuredTokens,
});

test("compares formatting size and measured difference for matching definitions", () => {
  const definition = { name: "nested", input: { values: [1, { ok: true }] } };
  const result = estimateFormattingOverhead([
    compact("synthetic", "tool-a", "r1", definition, 8),
    indented("synthetic", "tool-a", "r1", definition, 11),
  ]);
  assert.equal(result.pairs.length, 1);
  assert.deepEqual(result.pairs[0], {
    source: "synthetic",
    id: "tool-a",
    revision: "r1",
    status: "measured",
    compactEstimatedTokens: 13,
    indentedEstimatedTokens: 27,
    estimatedDifference: 14,
    compactMeasuredTokens: 8,
    indentedMeasuredTokens: 11,
    measuredDifference: 3,
    differenceError: 11,
  });
  assert.equal(result.measuredPairCount, 1);
  assert.equal(result.totalEstimatedDifference, 14);
  assert.equal(result.totalMeasuredDifference, 3);
  assert.equal(result.totalDifferenceError, 11);
  assert.equal(JSON.stringify(result).includes('"name":"nested"'), false);
});

test("preserves string whitespace and Unicode while checking nested arrays", () => {
  const left = { labels: [" a  b ", "雪🙂"], nested: [[1], [2, 3]] };
  const right = { nested: [[1], [2, 3]], labels: [" a  b ", "雪🙂"] };
  assert.equal(
    estimateFormattingOverhead([
      compact("s", "i", "v", left, 0),
      indented("s", "i", "v", right, 0),
    ]).pairs[0].status,
    "measured",
  );
});

test("rejects different parsed definitions", () => {
  assert.throws(
    () =>
      estimateFormattingOverhead([
        compact("s", "i", "v", { value: "same" }, 1),
        indented("s", "i", "v", { value: "different" }, 2),
      ]),
    /same JSON definition/,
  );
});

test("rejects overflowing numbers in either complete observation", () => {
  for (const [compactJson, indentedJson] of [
    ['{"max":null}', '{\n "max": 1e400\n}'],
    ['{"max":-1e400}', '{"max":null}'],
    ['{"nested":[null]}', '{"nested":[1e400]}'],
    ["1e400", "1e400"],
  ]) {
    assert.throws(
      () =>
        estimateFormattingOverhead([
          { ...compact("s", "i", "v", null, 5), json: compactJson },
          { ...indented("s", "i", "v", null, 7), json: indentedJson },
        ]),
      TypeError,
    );
  }
});

test("keeps unmatched and repeated revisions visible, excluding unmatched totals", () => {
  const definition = { enabled: true };
  const result = estimateFormattingOverhead([
    compact("s", "i", "r1", definition, 0),
    indented("s", "i", "r1", definition, null),
    compact("s", "i", "r2", definition, 4),
    compact("s", "other", "r1", definition, 9),
  ]);
  assert.deepEqual(
    result.pairs.map((pair) => [pair.revision, pair.status]),
    [
      ["r1", "missing-measurement"],
      ["r2", "unmatched-compact"],
      ["r1", "unmatched-compact"],
    ],
  );
  assert.equal(result.measuredPairCount, 0);
  assert.equal(result.totalMeasuredDifference, null);
});

test("counts zero readings and validates input and duplicate sides", () => {
  const zero = estimateFormattingOverhead([
    compact("s", "zero", "r", { a: 1 }, 0),
    indented("s", "zero", "r", { a: 1 }, 0),
  ]);
  assert.equal(zero.pairs[0].status, "measured");
  assert.equal(zero.pairs[0].measuredDifference, 0);
  assert.throws(() => estimateFormattingOverhead(null), TypeError);
  const row = compact("s", "i", "r", {}, 1);
  assert.throws(
    () => estimateFormattingOverhead([row, row]),
    /duplicate compact/i,
  );
});
