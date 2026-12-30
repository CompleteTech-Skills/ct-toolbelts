import assert from "node:assert/strict";
import test from "node:test";
import {
  presentPickResult,
  readPickAlternatives,
} from "../packages/core/src/pick-result-alternatives.ts";

const indexOrder = ["id-first", "id-second", "id-third", "id-fourth"];
const rows = [
  { id: "id-first", line: "Same label — first result" },
  { id: "id-second", line: "Same label — second result" },
  { id: "id-third", line: "Third result" },
  { id: "id-fourth", line: "Fourth result" },
];

function result(overrides = {}) {
  return {
    pick: { kind: "item", id: "id-third" },
    confidence: 0.82,
    basis: "model",
    reason: "Decision model suggested a listed option.",
    order: indexOrder,
    ...overrides,
  };
}

test("presents a model pick by ID and keeps first ranked alternatives readable in order", () => {
  const recommendation = presentPickResult(result(), rows);

  assert.deepEqual(recommendation, {
    pick: { kind: "item", id: "id-third", line: "Third result" },
    confidence: 0.82,
    basis: "model",
    reason: "Decision model suggested a listed option.",
    alternatives: [rows[0], rows[1], rows[3]],
  });
  assert.deepEqual(readPickAlternatives(recommendation, 0, 2), {
    rows: [rows[0], rows[1]],
    nextOffset: 2,
  });
  assert.deepEqual(readPickAlternatives(recommendation, 2, 2), {
    rows: [rows[3]],
  });
});

test("keeps a confident neither distinct from an index fallback", () => {
  const neither = presentPickResult(
    result({ pick: { kind: "neither" } }),
    rows,
  );
  const fallback = presentPickResult(
    result({ pick: null, confidence: null, basis: "index" }),
    rows,
  );

  assert.deepEqual(neither.pick, { kind: "neither" });
  assert.equal(neither.confidence, 0.82);
  assert.equal(neither.basis, "model");
  assert.deepEqual(neither.alternatives, rows);
  assert.equal(fallback.pick, null);
  assert.equal(fallback.confidence, null);
  assert.equal(fallback.basis, "index");
  assert.deepEqual(fallback.alternatives, rows);
});

test("uses index fallback when the selected row is missing or ambiguous", () => {
  const missing = presentPickResult(result(), rows.slice(0, 2));
  const ambiguous = presentPickResult(result(), [
    ...rows,
    { id: "id-third", line: "Duplicate identity" },
  ]);

  for (const recommendation of [missing, ambiguous]) {
    assert.equal(recommendation.pick, null);
    assert.equal(recommendation.confidence, null);
    assert.equal(recommendation.basis, "index");
    assert.deepEqual(
      recommendation.alternatives.map((row) => row.id),
      indexOrder,
    );
  }
});

test("missing alternative rows remain accessible by their index IDs", () => {
  const recommendation = presentPickResult(result(), [rows[2]]);

  assert.deepEqual(recommendation.alternatives, [
    { id: "id-first", line: "id-first" },
    { id: "id-second", line: "id-second" },
    { id: "id-fourth", line: "id-fourth" },
  ]);
});

test("empty lists and pagination bounds are handled without losing entries", () => {
  const empty = presentPickResult(
    result({ pick: null, confidence: null, basis: "index", order: [] }),
    [],
  );
  assert.deepEqual(empty.alternatives, []);
  assert.deepEqual(readPickAlternatives(empty, 0, 5), { rows: [] });

  const recommendation = presentPickResult(result(), rows);
  const seen = [];
  let offset = 0;
  do {
    const page = readPickAlternatives(recommendation, offset, 1);
    seen.push(...page.rows.map((row) => row.id));
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  } while (true);
  assert.deepEqual(seen, ["id-first", "id-second", "id-fourth"]);
  assert.throws(() => readPickAlternatives(recommendation, -1, 1), RangeError);
  assert.throws(() => readPickAlternatives(recommendation, 0, 0), RangeError);
});
