import assert from "node:assert/strict";
import test from "node:test";
import {
  presentPickResult,
  readPickAlternatives,
} from "../packages/core/src/pick-result-alternatives.ts";

const first = { id: "a", line: "First result" };
const selected = { id: "b", line: "Selected result" };
const last = { id: "e", line: "Last result" };
const otherRows = [
  last,
  { id: "c", line: "One label" },
  first,
  { id: "c", line: "Another label" },
];
const ambiguous = { id: "c", line: "c" };
const missing = { id: "d", line: "d" };
const item = {
  pick: { kind: "item", id: "b" },
  confidence: 0.83,
  basis: "model",
  reason: "Decision model suggested a listed option.",
  order: ["a", "b", "c", "d", "e"],
};

function assertPages(recommendation, expected) {
  assert.deepEqual(recommendation.alternatives, expected);
  let offset = 0;
  while (offset < expected.length) {
    const page = readPickAlternatives(recommendation, offset, 2);
    assert.deepEqual(page.rows, expected.slice(offset, offset + 2));
    if (offset + 2 >= expected.length) {
      assert.equal(page.nextOffset, undefined);
      break;
    }
    assert.equal(page.nextOffset, offset + 2);
    offset = page.nextOffset;
  }
}

function assertFallback(result, rows, reason, expected) {
  const recommendation = presentPickResult(result, rows);
  assert.equal(recommendation.pick, null);
  assert.equal(recommendation.confidence, null);
  assert.equal(recommendation.basis, "index");
  assert.equal(recommendation.reason, reason);
  assertPages(recommendation, expected);
}

test("a missing selected row leaves its ID in place and keeps unique labels", () => {
  assertFallback(
    item,
    otherRows,
    "The selected ID has no display row. Showing results in index order.",
    [first, { id: "b", line: "b" }, ambiguous, missing, last],
  );
});

test("multiple display rows for the selected ID leave both labels unused", () => {
  assertFallback(
    item,
    [selected, ...otherRows, { id: "b", line: "Conflicting label" }],
    "The selected ID has multiple display rows. Showing results in index order.",
    [first, { id: "b", line: "b" }, ambiguous, missing, last],
  );
});

test("a repeated selected ID stays in both ranked positions across pages", () => {
  assertFallback(
    { ...item, order: ["a", "b", "c", "b", "d", "e"] },
    [selected, ...otherRows],
    "The selected ID appears more than once in the ranking. Showing results in index order.",
    [first, selected, ambiguous, selected, missing, last],
  );
});

test("a selected ID absent from the ranking is never inserted", () => {
  assertFallback(
    { ...item, order: ["a", "c", "d", "e"] },
    [selected, ...otherRows],
    "The selected ID is missing from the ranking. Showing results in index order.",
    [first, ambiguous, missing, last],
  );
});

test("a confident neither keeps the model explanation and every alternative", () => {
  const result = {
    ...item,
    pick: { kind: "neither" },
    reason: "Decision model judged that no listed option fits.",
  };
  const recommendation = presentPickResult(result, [selected, ...otherRows]);
  assert.deepEqual(recommendation.pick, result.pick);
  assert.equal(recommendation.basis, "model");
  assert.equal(recommendation.confidence, result.confidence);
  assert.equal(recommendation.reason, result.reason);
  assertPages(recommendation, [first, selected, ambiguous, missing, last]);
});

test("a low-confidence fallback keeps the original reason", () => {
  const result = {
    ...item,
    pick: null,
    confidence: null,
    basis: "index",
    reason: "Decision model confidence was below the minimum.",
  };
  assertFallback(result, [selected, ...otherRows], result.reason, [
    first,
    selected,
    ambiguous,
    missing,
    last,
  ]);
});

test("unrelated display problems do not discard a valid pick", () => {
  const recommendation = presentPickResult(item, [selected, ...otherRows]);
  assert.deepEqual(recommendation.pick, { kind: "item", ...selected });
  assert.equal(recommendation.basis, "model");
  assert.equal(recommendation.confidence, item.confidence);
  assert.equal(recommendation.reason, item.reason);
  assertPages(recommendation, [first, ambiguous, missing, last]);
});
