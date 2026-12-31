import test from "node:test";
import assert from "node:assert/strict";
import { compareWarningDisagreementRuns } from "../packages/core/src/estimate-warning-disagreement-runs.ts";

const observation = (id, context, measuredTokens, kind = "tool") => ({
  id,
  context,
  measuredTokens,
  source: "synthetic:warning-disagreement",
  kind,
});

const snapshot = (label, observations, score = { totalContext: 100 }) => ({
  label,
  observations,
  score,
});

test("reports repeated disagreements after matching first crossings", () => {
  const result = compareWarningDisagreementRuns([
    snapshot("same-good", [observation("item", "", 0)]),
    snapshot("same-warning", [observation("item", "x".repeat(40), 10)]),
    snapshot("estimated-high-a", [observation("item", "x".repeat(40), 0)]),
    snapshot("estimated-high-b", [observation("item", "x".repeat(48), 0)]),
  ]);

  assert.deepEqual(result.runs, [
    {
      direction: "too-high",
      startIndex: 2,
      startLabel: "estimated-high-a",
      endIndex: 3,
      endLabel: "estimated-high-b",
    },
  ]);
  assert.deepEqual(
    result.snapshots.map(({ estimatedLevel, measuredLevel }) => [
      estimatedLevel,
      measuredLevel,
    ]),
    [
      ["good", "good"],
      ["warning", "warning"],
      ["warning", "good"],
      ["warning", "good"],
    ],
  );
});

test("ends a run on direction reversal and starts the opposite run", () => {
  const result = compareWarningDisagreementRuns([
    snapshot("over", [observation("item", "x".repeat(40), 0)]),
    snapshot("under", [observation("item", "", 40)]),
  ]);

  assert.deepEqual(
    result.runs.map(({ direction, startIndex, endIndex }) => ({
      direction,
      startIndex,
      endIndex,
    })),
    [
      { direction: "too-high", startIndex: 0, endIndex: 0 },
      { direction: "too-low", startIndex: 1, endIndex: 1 },
    ],
  );
});

test("scores skill expansion and retained observations at each snapshot", () => {
  const result = compareWarningDisagreementRuns([
    snapshot("expanded-skill", [
      observation("skill", "x".repeat(40), 0, "skill"),
    ]),
    snapshot("skill-retained-with-tool", [
      observation("skill", "x".repeat(40), 0, "skill"),
      observation("tool", "", 0),
    ]),
  ]);

  assert.deepEqual(
    result.snapshots.map(({ itemCount }) => itemCount),
    [1, 2],
  );
  assert.deepEqual(
    result.snapshots.map(({ estimatedLevel, measuredLevel }) => [
      estimatedLevel,
      measuredLevel,
    ]),
    [
      ["warning", "good"],
      ["warning", "good"],
    ],
  );
  assert.deepEqual(result.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "expanded-skill",
      endIndex: 1,
      endLabel: "skill-retained-with-tool",
    },
  ]);
});

test("breaks runs on missing readings and unknown capacity; zero stays measured", () => {
  const result = compareWarningDisagreementRuns([
    snapshot("before-gap", [observation("item", "x".repeat(40), 0)]),
    snapshot("missing-reading", [observation("item", "x".repeat(40), null)]),
    snapshot("unknown-capacity", [observation("item", "x".repeat(40), 0)], {}),
    snapshot("after-gap", [observation("item", "x".repeat(40), 0)]),
  ]);

  assert.deepEqual(result.runs, [
    {
      direction: "too-high",
      startIndex: 0,
      startLabel: "before-gap",
      endIndex: 0,
      endLabel: "before-gap",
    },
    {
      direction: "too-high",
      startIndex: 3,
      startLabel: "after-gap",
      endIndex: 3,
      endLabel: "after-gap",
    },
  ]);
  assert.equal(result.snapshots[0].status, "scored");
  assert.equal(result.snapshots[1].status, "missing-reading");
  assert.equal(result.snapshots[2].status, "unknown-capacity");
  assert.equal(result.snapshots[3].status, "scored");
});

test("does not return item text", () => {
  const result = compareWarningDisagreementRuns([
    snapshot("private-text", [observation("item", "distinctive text", 0)]),
  ]);
  assert.equal(JSON.stringify(result).includes("distinctive text"), false);
});
