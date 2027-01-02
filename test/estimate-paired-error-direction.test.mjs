import test from "node:test";
import assert from "node:assert/strict";
import { estimatePairedErrorDirection } from "../packages/core/src/estimate-paired-error-direction.ts";

const observation = (agent, id, context, measuredTokens, extra = {}) => ({
  agent,
  id,
  context,
  measuredTokens,
  source: `synthetic:${agent}`,
  stage: "loaded",
  textKind: "tool-definition",
  ...extra,
});

function rowSum(row) {
  return row.underestimate + row.exact + row.overestimate;
}

test("builds a 3x3 direction table by stage, checks totals, and never returns bodies", () => {
  const sharedText = "abcdefgh"; // 8 chars -> estimate 2
  const rows = [
    // under vs under (signed: -1, -2)
    observation("agent-a", "uu", sharedText, 3, { stage: "loaded" }),
    observation("agent-b", "uu", sharedText, 4, { stage: "loaded" }),
    // under vs exact (signed: -1, 0)
    observation("agent-a", "ue", sharedText, 3, { stage: "loaded" }),
    observation("agent-b", "ue", sharedText, 2, { stage: "loaded" }),
    // under vs over (signed: -1, +1) -> opposite
    observation("agent-a", "uo", sharedText, 3, { stage: "loaded" }),
    observation("agent-b", "uo", sharedText, 1, { stage: "loaded" }),
    // exact vs exact (signed: 0, 0)
    observation("agent-a", "ee", sharedText, 2, { stage: "used" }),
    observation("agent-b", "ee", sharedText, 2, { stage: "used" }),
    // over vs under (signed: +1, -1) -> opposite
    observation("agent-a", "ou", sharedText, 1, { stage: "used" }),
    observation("agent-b", "ou", sharedText, 3, { stage: "used" }),
    // over vs over (signed: +1, +2)
    observation("agent-a", "oo", sharedText, 1, { stage: "used" }),
    observation("agent-b", "oo", sharedText, 0, { stage: "used" }),
  ];

  const result = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);

  assert.deepEqual(result.agents, ["agent-a", "agent-b"]);
  assert.equal(result.comparableCount, 6);
  assert.equal(result.sameDirectionMissCount, 2);
  assert.equal(result.oppositeDirectionCount, 2);
  assert.equal(result.oppositeDirectionRate, 2 / 6);
  assert.equal(result.exactAgreementCount, 1);
  assert.equal(result.oneExactCount, 1);

  assert.deepEqual(result.table, {
    underestimate: { underestimate: 1, exact: 1, overestimate: 1 },
    exact: { underestimate: 0, exact: 1, overestimate: 0 },
    overestimate: { underestimate: 1, exact: 0, overestimate: 1 },
  });
  assert.deepEqual(result.rowTotals, {
    underestimate: 3,
    exact: 1,
    overestimate: 2,
  });
  assert.deepEqual(result.columnTotals, {
    underestimate: 2,
    exact: 2,
    overestimate: 2,
  });
  assert.equal(rowSum(result.rowTotals), result.comparableCount);
  assert.equal(rowSum(result.columnTotals), result.comparableCount);

  assert.deepEqual(
    result.byStage.map(({ stage, comparableCount, oppositeDirectionCount }) => [
      stage,
      comparableCount,
      oppositeDirectionCount,
    ]),
    [
      ["loaded", 3, 1],
      ["used", 3, 1],
    ],
  );
  for (const stage of result.byStage) {
    assert.equal(rowSum(stage.rowTotals), stage.comparableCount);
    assert.equal(rowSum(stage.columnTotals), stage.comparableCount);
    assert.equal(
      stage.rowTotals.underestimate,
      rowSum(stage.table.underestimate),
    );
    assert.equal(stage.rowTotals.exact, rowSum(stage.table.exact));
    assert.equal(
      stage.rowTotals.overestimate,
      rowSum(stage.table.overestimate),
    );
    assert.equal(
      stage.columnTotals.underestimate,
      stage.table.underestimate.underestimate +
        stage.table.exact.underestimate +
        stage.table.overestimate.underestimate,
    );
    assert.equal(
      stage.columnTotals.exact,
      stage.table.underestimate.exact +
        stage.table.exact.exact +
        stage.table.overestimate.exact,
    );
    assert.equal(
      stage.columnTotals.overestimate,
      stage.table.underestimate.overestimate +
        stage.table.exact.overestimate +
        stage.table.overestimate.overestimate,
    );
  }

  assert.deepEqual(result.exclusions, {
    missingPartner: 0,
    conflictingDuplicate: 0,
    absentMeasurement: 0,
    mismatchedText: 0,
  });
  assert.deepEqual(result.excludedItems, []);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(sharedText), false);
  assert.equal(serialized.includes("context"), false);
});

test("reversing agent order transposes the table and preserves counts and exclusions", () => {
  const sharedText = "abcd"; // estimate 1
  const rows = [
    observation("agent-a", "uo", sharedText, 2), // under (-1)
    observation("agent-b", "uo", sharedText, 0), // over (+1)
    observation("agent-a", "ue", sharedText, 3), // under (-2)
    observation("agent-b", "ue", sharedText, 1), // exact (0)
    observation("agent-a", "only-a", sharedText, 1), // missing partner
  ];

  const forward = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);
  const reversed = estimatePairedErrorDirection(rows, ["agent-b", "agent-a"]);

  assert.equal(reversed.comparableCount, forward.comparableCount);
  assert.equal(reversed.oppositeDirectionCount, forward.oppositeDirectionCount);
  assert.equal(reversed.oppositeDirectionRate, forward.oppositeDirectionRate);
  assert.equal(reversed.sameDirectionMissCount, forward.sameDirectionMissCount);
  assert.equal(reversed.exactAgreementCount, forward.exactAgreementCount);
  assert.equal(reversed.oneExactCount, forward.oneExactCount);
  assert.deepEqual(reversed.rowTotals, forward.columnTotals);
  assert.deepEqual(reversed.columnTotals, forward.rowTotals);
  assert.deepEqual(reversed.exclusions, forward.exclusions);
  assert.deepEqual(reversed.excludedItems, forward.excludedItems);

  for (const left of ["underestimate", "exact", "overestimate"]) {
    for (const right of ["underestimate", "exact", "overestimate"]) {
      assert.equal(reversed.table[left][right], forward.table[right][left]);
    }
  }
});

test("reports each exclusion reason separately without leaking bodies", () => {
  const textA = "synthetic-body-alpha";
  const textB = "synthetic-body-beta";
  const rows = [
    // missing partner
    observation("agent-a", "missing-partner-item", textA, 4, {
      stage: "loaded",
    }),
    // conflicting duplicate
    observation("agent-a", "dup-item", textA, 4, { stage: "loaded" }),
    observation("agent-a", "dup-item", textA, 5, { stage: "loaded" }),
    observation("agent-b", "dup-item", textA, 4, { stage: "loaded" }),
    // absent measurement
    observation("agent-a", "absent-item", textA, 4, { stage: "used" }),
    observation("agent-b", "absent-item", textA, null, { stage: "used" }),
    // mismatched text
    observation("agent-a", "mismatch-item", textA, 4, { stage: "used" }),
    observation("agent-b", "mismatch-item", textB, 4, { stage: "used" }),
  ];

  const result = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);

  assert.equal(result.comparableCount, 0);
  assert.equal(result.oppositeDirectionRate, null);
  assert.deepEqual(result.exclusions, {
    missingPartner: 1,
    conflictingDuplicate: 1,
    absentMeasurement: 1,
    mismatchedText: 1,
  });
  assert.deepEqual(result.excludedItems, [
    {
      id: "absent-item",
      stage: "used",
      textKind: "tool-definition",
      reason: "absent-measurement",
    },
    {
      id: "dup-item",
      stage: "loaded",
      textKind: "tool-definition",
      reason: "conflicting-duplicate",
    },
    {
      id: "mismatch-item",
      stage: "used",
      textKind: "tool-definition",
      reason: "mismatched-text",
    },
    {
      id: "missing-partner-item",
      stage: "loaded",
      textKind: "tool-definition",
      reason: "missing-partner",
    },
  ]);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(textA), false);
  assert.equal(serialized.includes(textB), false);
});

test("handles zero readings distinctly from absent measurements", () => {
  const emptyText = ""; // estimate 0
  const nonEmptyText = "abcd"; // estimate 1
  const rows = [
    // empty text, both measured 0 -> exact vs exact
    observation("agent-a", "empty-zero", emptyText, 0),
    observation("agent-b", "empty-zero", emptyText, 0),
    // non-empty text, agent-a measured 0 (over +1), agent-b measured 2 (under -1) -> opposite
    observation("agent-a", "zero-vs-two", nonEmptyText, 0),
    observation("agent-b", "zero-vs-two", nonEmptyText, 2),
    // zero vs null -> absent measurement
    observation("agent-a", "zero-vs-null", nonEmptyText, 0),
    observation("agent-b", "zero-vs-null", nonEmptyText, null),
  ];

  const result = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);

  assert.equal(result.comparableCount, 2);
  assert.equal(result.exactAgreementCount, 1);
  assert.equal(result.oppositeDirectionCount, 1);
  assert.equal(result.oppositeDirectionRate, 0.5);
  assert.equal(result.exclusions.absentMeasurement, 1);
});

test("ignores a third unrelated agent even if it has conflicting text or duplicates", () => {
  const sharedText = "abcdefgh"; // estimate 2
  const rows = [
    observation("agent-a", "shared", sharedText, 3), // under (-1)
    observation("agent-b", "shared", sharedText, 1), // over (+1)
    // third unrelated agent with mismatched text and duplicate rows
    observation("agent-c", "shared", "completely different body", 99),
    observation("agent-c", "shared", "another body", 100),
    observation("agent-c", "only-c", sharedText, 2),
  ];

  const result = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);

  assert.equal(result.comparableCount, 1);
  assert.equal(result.oppositeDirectionCount, 1);
  assert.equal(result.oppositeDirectionRate, 1);
  assert.deepEqual(result.exclusions, {
    missingPartner: 0,
    conflictingDuplicate: 0,
    absentMeasurement: 0,
    mismatchedText: 0,
  });
  assert.deepEqual(result.excludedItems, []);
});

test("keeps skill summary and expanded instructions separate", () => {
  const summary = "name: sample-skill"; // 18 chars -> estimate 5
  const instructions =
    "Full expanded synthetic instructions for the sample skill."; // 58 chars -> estimate 15
  const rows = [
    // summary: agent-a over (+1), agent-b over (+2) -> same direction miss
    observation("agent-a", "skill-1", summary, 4, {
      stage: "loaded",
      textKind: "skill-summary",
    }),
    observation("agent-b", "skill-1", summary, 3, {
      stage: "loaded",
      textKind: "skill-summary",
    }),
    // expanded instructions: agent-a under (-1), agent-b over (+1) -> opposite
    observation("agent-a", "skill-1", instructions, 16, {
      stage: "used",
      textKind: "skill-instructions",
    }),
    observation("agent-b", "skill-1", instructions, 14, {
      stage: "used",
      textKind: "skill-instructions",
    }),
  ];

  const result = estimatePairedErrorDirection(rows, ["agent-a", "agent-b"]);

  assert.equal(result.comparableCount, 2);
  assert.equal(result.sameDirectionMissCount, 1);
  assert.equal(result.oppositeDirectionCount, 1);
  assert.equal(result.oppositeDirectionRate, 0.5);
  assert.deepEqual(result.exclusions, {
    missingPartner: 0,
    conflictingDuplicate: 0,
    absentMeasurement: 0,
    mismatchedText: 0,
  });
  assert.deepEqual(
    result.byStage.map(
      ({ stage, sameDirectionMissCount, oppositeDirectionCount }) => [
        stage,
        sameDirectionMissCount,
        oppositeDirectionCount,
      ],
    ),
    [
      ["loaded", 1, 0],
      ["used", 0, 1],
    ],
  );
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(summary), false);
  assert.equal(serialized.includes(instructions), false);
});

test("returns empty summary for empty observations and validates arguments", () => {
  const empty = estimatePairedErrorDirection([], ["agent-a", "agent-b"]);
  assert.equal(empty.comparableCount, 0);
  assert.equal(empty.oppositeDirectionRate, null);
  assert.deepEqual(empty.byStage, []);
  assert.deepEqual(empty.excludedItems, []);

  assert.throws(
    () => estimatePairedErrorDirection(null, ["agent-a", "agent-b"]),
    TypeError,
  );
  assert.throws(() => estimatePairedErrorDirection([], ["agent-a"]), TypeError);
  assert.throws(
    () => estimatePairedErrorDirection([], ["agent-a", "agent-a"]),
    TypeError,
  );
  assert.throws(
    () => estimatePairedErrorDirection([], [" ", "agent-b"]),
    TypeError,
  );
  assert.throws(
    () => estimatePairedErrorDirection([], ["agent-a", ""]),
    TypeError,
  );
});
