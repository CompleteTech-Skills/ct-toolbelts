import test from "node:test";
import assert from "node:assert/strict";
import { summarizeEstimateBudgetCrossings } from "../packages/core/src/estimate-budget-crossings.ts";

test("reports exact fits with both zero margins and an agreement", () => {
  const result = summarizeEstimateBudgetCrossings([
    {
      name: "synthetic-exact-fit",
      budgetTokens: 2,
      observations: [
        { id: "a", context: "abcd", measuredTokens: 1, source: "synthetic" },
        { id: "b", context: "efgh", measuredTokens: 1, source: "synthetic" },
      ],
    },
  ]);

  assert.deepEqual(result, {
    groups: [
      {
        name: "synthetic-exact-fit",
        budgetTokens: 2,
        itemCount: 2,
        measuredCount: 2,
        missingCount: 0,
        estimatedTokens: 2,
        measuredTokens: 2,
        estimatedMargin: 0,
        measuredMargin: 0,
        status: "agreement-fit",
      },
    ],
    falseFits: 0,
    falseOverflows: 0,
    agreements: 1,
    incomplete: 0,
  });
});

test("classifies crossings and preserves offsetting item errors in group totals", () => {
  const result = summarizeEstimateBudgetCrossings([
    {
      name: "synthetic-offset-false-fit",
      budgetTokens: 3,
      observations: [
        {
          id: "over",
          context: "abcdefgh",
          measuredTokens: 1,
          source: "synthetic",
        },
        {
          id: "under",
          context: "abcd",
          measuredTokens: 3,
          source: "synthetic",
        },
      ],
    },
    {
      name: "synthetic-offset-false-overflow",
      budgetTokens: 2,
      observations: [
        {
          id: "over",
          context: "abcdefgh",
          measuredTokens: 2,
          source: "synthetic",
        },
        {
          id: "under",
          context: "abcd",
          measuredTokens: 0,
          source: "synthetic",
        },
      ],
    },
    {
      name: "synthetic-offsetting-agreement",
      budgetTokens: 3,
      observations: [
        {
          id: "over",
          context: "abcdefgh",
          measuredTokens: 1,
          source: "synthetic",
        },
        {
          id: "under",
          context: "abcd",
          measuredTokens: 2,
          source: "synthetic",
        },
      ],
    },
  ]);

  assert.deepEqual(
    result.groups.map(
      ({
        estimatedTokens,
        measuredTokens,
        estimatedMargin,
        measuredMargin,
        status,
      }) => ({
        estimatedTokens,
        measuredTokens,
        estimatedMargin,
        measuredMargin,
        status,
      }),
    ),
    [
      {
        estimatedTokens: 3,
        measuredTokens: 4,
        estimatedMargin: 0,
        measuredMargin: -1,
        status: "false-fit",
      },
      {
        estimatedTokens: 3,
        measuredTokens: 2,
        estimatedMargin: -1,
        measuredMargin: 0,
        status: "false-overflow",
      },
      {
        estimatedTokens: 3,
        measuredTokens: 3,
        estimatedMargin: 0,
        measuredMargin: 0,
        status: "agreement-fit",
      },
    ],
  );
  assert.equal(result.falseFits, 1);
  assert.equal(result.falseOverflows, 1);
  assert.equal(result.agreements, 1);
});

test("treats an empty selection as a measured fit", () => {
  const result = summarizeEstimateBudgetCrossings([
    { name: "synthetic-empty", budgetTokens: 0, observations: [] },
  ]);

  assert.equal(result.groups[0].estimatedTokens, 0);
  assert.equal(result.groups[0].measuredTokens, 0);
  assert.equal(result.groups[0].estimatedMargin, 0);
  assert.equal(result.groups[0].measuredMargin, 0);
  assert.equal(result.groups[0].status, "agreement-fit");
  assert.equal(result.agreements, 1);
});

test("keeps one missing measurement incomplete and separate from measured zero", () => {
  const result = summarizeEstimateBudgetCrossings([
    {
      name: "synthetic-incomplete",
      budgetTokens: 2,
      observations: [
        {
          id: "known-zero",
          context: "",
          measuredTokens: 0,
          source: "synthetic",
        },
        {
          id: "unknown",
          context: "abcd",
          measuredTokens: null,
          source: "synthetic",
        },
      ],
    },
  ]);

  assert.deepEqual(result.groups[0], {
    name: "synthetic-incomplete",
    budgetTokens: 2,
    itemCount: 2,
    measuredCount: 1,
    missingCount: 1,
    estimatedTokens: 1,
    measuredTokens: null,
    estimatedMargin: 1,
    measuredMargin: null,
    status: "incomplete",
  });
  assert.equal(result.incomplete, 1);
  assert.equal(result.agreements, 0);
});
