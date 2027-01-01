import test from "node:test";
import assert from "node:assert/strict";
import { summarizeMissingReadingBounds } from "../packages/core/src/estimate-missing-reading-bounds.ts";

const group = (name, budgetTokens, observations) => ({
  name,
  budgetTokens,
  observations,
});

test("uses per-item ceilings and proves an incomplete group already exceeds budget", () => {
  const result = summarizeMissingReadingBounds([
    group("supplied-overrun", 3, [
      { id: "known-a", context: "abcd", measuredTokens: 2, source: "run-1" },
      { id: "known-b", context: "efgh", measuredTokens: 2, source: "run-1" },
      { id: "missing", context: "ijkl", source: "run-1" },
    ]),
  ]);

  assert.deepEqual(result.groups[0], {
    name: "supplied-overrun",
    evidence: "supplied-measurements",
    budgetTokens: 3,
    itemCount: 3,
    measuredCount: 2,
    missingCount: 1,
    estimatedTokens: 3,
    measuredTokens: null,
    measuredLowerBound: 4,
    additionalTokensToExceedBudget: 0,
    actualError: null,
    estimatedMargin: 0,
    measuredMargin: null,
    status: "incomplete-proven-overflow",
  });
  assert.equal(result.incomplete, 1);
  assert.equal(result.provenOverflows, 1);
});

test("equal lower bound needs one additional token; measured zero stays known", () => {
  const result = summarizeMissingReadingBounds([
    group("equal-bound", 2, [
      { id: "zero", context: "", measuredTokens: 0, source: "run-2" },
      { id: "known", context: "abcd", measuredTokens: 2, source: "run-2" },
      { id: "missing", context: "abcd", measuredTokens: null, source: "run-2" },
    ]),
  ]);

  assert.equal(result.groups[0].measuredTokens, null);
  assert.equal(result.groups[0].measuredLowerBound, 2);
  assert.equal(result.groups[0].additionalTokensToExceedBudget, 1);
  assert.equal(result.groups[0].status, "incomplete-within-budget");
});

test("all missing readings leave exact totals unknown and label synthetic evidence", () => {
  const result = summarizeMissingReadingBounds([
    group("synthetic-all-missing", 1, [
      {
        id: "private-context",
        context: "synthetic secret context text",
        source: "synthetic:fixture",
      },
    ]),
  ]);

  assert.equal(result.groups[0].evidence, "fixture");
  assert.equal(result.groups[0].measuredTokens, null);
  assert.equal(result.groups[0].measuredLowerBound, 0);
  assert.equal(result.groups[0].additionalTokensToExceedBudget, 2);
  assert.equal(result.groups[0].actualError, null);
  assert.equal(result.groups[0].status, "incomplete-within-budget");
  assert.equal(
    JSON.stringify(result).includes("synthetic secret context text"),
    false,
  );
});

test("late readings resolve the exact total and record actual error only for supplied evidence", () => {
  const partial = group("late-readings", 3, [
    { id: "first", context: "abcdefgh", measuredTokens: 1, source: "run-3" },
    { id: "later", context: "abcd", source: "run-3" },
  ]);
  const before = summarizeMissingReadingBounds([partial]).groups[0];
  const after = summarizeMissingReadingBounds([
    group("late-readings", 3, [
      { id: "first", context: "abcdefgh", measuredTokens: 1, source: "run-3" },
      { id: "later", context: "abcd", measuredTokens: 3, source: "run-3" },
    ]),
  ]).groups[0];

  assert.equal(before.measuredTokens, null);
  assert.equal(before.actualError, null);
  assert.equal(after.measuredTokens, 4);
  assert.equal(after.actualError, -1);
  assert.equal(after.status, "false-fit");

  const fixture = summarizeMissingReadingBounds([
    group("synthetic-complete", 3, [
      {
        id: "a",
        context: "abcdefgh",
        measuredTokens: 1,
        source: "synthetic:case",
      },
    ]),
  ]).groups[0];
  assert.equal(fixture.evidence, "fixture");
  assert.equal(fixture.actualError, null);
});

test("rejects unsafe measured aggregates and unsafe additional-token counts", () => {
  assert.throws(
    () =>
      summarizeMissingReadingBounds([
        group("unsafe-measurement", 1, [
          {
            id: "a",
            context: "",
            measuredTokens: Number.MAX_SAFE_INTEGER,
            source: "run",
          },
          { id: "b", context: "", measuredTokens: 1, source: "run" },
        ]),
      ]),
    RangeError,
  );
  assert.throws(
    () =>
      summarizeMissingReadingBounds([
        group("unsafe-bound", Number.MAX_SAFE_INTEGER, []),
      ]),
    RangeError,
  );
});

test("rejects duplicate ids that would inflate an incomplete lower bound", () => {
  assert.throws(
    () =>
      summarizeMissingReadingBounds([
        group("duplicate-incomplete", 3, [
          {
            id: "a",
            context: "abcd",
            measuredTokens: 2,
            source: "run-1",
          },
          {
            id: "a",
            context: "abcd",
            measuredTokens: 2,
            source: "run-1",
          },
          { id: "b", context: "abcd", source: "run-1" },
        ]),
      ]),
    { name: "RangeError", message: "Duplicate observation id: a" },
  );
});

test("rejects duplicate ids that would inflate a complete measured total", () => {
  assert.throws(
    () =>
      summarizeMissingReadingBounds([
        group("duplicate-complete", 1, [
          {
            id: "a",
            context: "abcd",
            measuredTokens: 1,
            source: "run-1",
          },
          {
            id: "a",
            context: "abcd",
            measuredTokens: 1,
            source: "run-1",
          },
        ]),
      ]),
    { name: "RangeError", message: "Duplicate observation id: a" },
  );
});
