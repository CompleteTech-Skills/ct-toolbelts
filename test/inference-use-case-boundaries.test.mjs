import assert from "node:assert/strict";
import test from "node:test";
import {
  USE_CASE_BOUNDARY_EXAMPLES,
  evaluateUseCaseBoundaries,
} from "../packages/core/src/inference-use-case-boundaries.ts";

test("boundary evaluation supplies explicit condition spans and reports failure classes", () => {
  const report = evaluateUseCaseBoundaries();

  assert.deepEqual(report.counts, {
    examples: 13,
    conditions: 14,
    exact: 4,
    missing: 0,
    truncated: 9,
    overlong: 1,
    other: 0,
  });
  assert.deepEqual(
    report.failures.map(({ id, outcome }) => [id, outcome]),
    [
      ["dotted-file", "truncated"],
      ["decimal-version", "truncated"],
      ["abbreviation-example", "truncated"],
      ["two-conditions", "truncated"],
      ["two-conditions", "truncated"],
      ["equal-prefix-first-ending", "truncated"],
      ["equal-prefix-first-ending", "truncated"],
      ["equal-prefix-second-ending", "truncated"],
      ["equal-prefix-second-ending", "truncated"],
      ["overlong-following-sentence-control", "overlong"],
    ],
  );

  for (const example of USE_CASE_BOUNDARY_EXAMPLES) {
    for (const expected of example.expectedConditions) {
      const failure = report.failures.find(
        (item) => item.id === example.id && item.expected === expected,
      );
      const start = example.description.indexOf(expected);
      assert.notEqual(start, -1, `${example.id} expected text is present`);
      if (failure) {
        assert.deepEqual(failure.span, {
          start,
          end: start + expected.length,
        });
      }
    }
  }
});

test("paired punctuation descriptions and separate missing and stated controls are reported", () => {
  const report = evaluateUseCaseBoundaries();
  assert.deepEqual(report.pairs, [
    { pair: "filename-period", examples: 2, exactConditions: 1, conditions: 2 },
    { pair: "decimal-version", examples: 2, exactConditions: 1, conditions: 2 },
    {
      pair: "abbreviation-period",
      examples: 2,
      exactConditions: 1,
      conditions: 2,
    },
  ]);
  assert.deepEqual(report.missingValueControls, {
    examples: 1,
    correctlyEmpty: 1,
    falseValues: 0,
  });
  assert.deepEqual(report.statedControls, {
    examples: 1,
    preserved: 1,
    changed: 0,
  });
});

test("multiple conditions, negation, and equal prefixes have concrete diagnostics", () => {
  const report = evaluateUseCaseBoundaries();
  const multi = report.failures.filter(
    (failure) => failure.id === "two-conditions",
  );
  assert.equal(multi.length, 2);
  assert.ok(multi.every((failure) => failure.inferred.length === 2));
  assert.equal(
    report.failures.some((failure) =>
      failure.expected.includes("approving invoices"),
    ),
    false,
  );
  const equalPrefix = report.failures.filter((failure) =>
    failure.id.startsWith("equal-prefix-"),
  );
  assert.equal(equalPrefix.length, 4);
  assert.ok(equalPrefix.every((failure) => failure.inferred.length === 1));
});
