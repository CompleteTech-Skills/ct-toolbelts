import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateRepeatRevisionSeparation } from "../packages/core/src/estimate-repeat-revision-separation.ts";

test("separates repeat disagreement from differences across same-band revisions", () => {
  const left = "abcde";
  const right = "abcdefgh";
  const secret = "wxyz";
  const result = reportEstimateRepeatRevisionSeparation([
    {
      id: "same-band",
      source: "synthetic:one",
      context: left,
      measuredTokens: 2,
    },
    {
      id: "same-band",
      source: "synthetic:one",
      context: left,
      measuredTokens: 4,
    },
    {
      id: "same-band",
      source: "synthetic:one",
      context: right,
      measuredTokens: 8,
    },
    {
      id: "same-band",
      source: "synthetic:one",
      context: right,
      measuredTokens: 8,
    },
    {
      id: "same-length",
      source: "synthetic:one",
      context: "abcd",
      measuredTokens: 3,
    },
    {
      id: "same-length",
      source: "synthetic:one",
      context: secret,
      measuredTokens: 3,
    },
    {
      id: "missing",
      source: "synthetic:one",
      context: "abcd",
      measuredTokens: null,
    },
    {
      id: "missing",
      source: "synthetic:one",
      context: "wxyz",
      measuredTokens: undefined,
    },
  ]);

  const byId = new Map(result.groups.map((group) => [group.id, group]));
  assert.deepEqual(
    {
      revisionCount: byId.get("same-band").revisionCount,
      withinTextDisagreement: byId.get("same-band").withinTextDisagreement,
      acrossRevisionDisagreement:
        byId.get("same-band").acrossRevisionDisagreement,
      disagreement: byId.get("same-band").disagreement,
      knownCount: byId.get("same-band").knownCount,
      unknownCount: byId.get("same-band").unknownCount,
    },
    {
      revisionCount: 2,
      withinTextDisagreement: true,
      acrossRevisionDisagreement: true,
      disagreement: "both",
      knownCount: 4,
      unknownCount: 0,
    },
  );
  assert.deepEqual(
    byId
      .get("same-band")
      .revisions.map((revision) => revision.measuredRange)
      .sort((a, b) => a.min - b.min),
    [
      { min: 2, max: 4, spread: 2 },
      { min: 8, max: 8, spread: 0 },
    ],
  );
  assert.equal(byId.get("same-length").withinTextDisagreement, false);
  assert.equal(byId.get("same-length").acrossRevisionDisagreement, false);
  assert.equal(byId.get("same-length").revisions[0].estimatedTokens, 1);
  assert.equal(byId.get("missing").withinTextDisagreement, false);
  assert.equal(byId.get("missing").acrossRevisionDisagreement, false);
  assert.equal(
    byId.get("missing").revisions.every((r) => r.measuredRange === null),
    true,
  );
  assert.equal(JSON.stringify(result).includes(secret), false);
});

test("does not compare identical IDs across different sources", () => {
  const result = reportEstimateRepeatRevisionSeparation([
    { id: "shared", source: "synthetic:a", context: "abcd", measuredTokens: 1 },
    { id: "shared", source: "synthetic:a", context: "wxyz", measuredTokens: 4 },
    { id: "shared", source: "synthetic:b", context: "abcd", measuredTokens: 9 },
    { id: "shared", source: "synthetic:b", context: "wxyz", measuredTokens: 9 },
  ]);

  assert.equal(result.groups.length, 2);
  assert.equal(result.groups[0].source, "synthetic:a");
  assert.equal(result.groups[0].acrossRevisionDisagreement, true);
  assert.equal(result.groups[1].source, "synthetic:b");
  assert.equal(result.groups[1].acrossRevisionDisagreement, false);
});

test("identical non-zero ranges across revisions are within-text only", () => {
  const result = reportEstimateRepeatRevisionSeparation([
    {
      id: "same-range",
      source: "synthetic:ranges",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "same-range",
      source: "synthetic:ranges",
      context: "abcd",
      measuredTokens: 5,
    },
    {
      id: "same-range",
      source: "synthetic:ranges",
      context: "wxyz",
      measuredTokens: 2,
    },
    {
      id: "same-range",
      source: "synthetic:ranges",
      context: "wxyz",
      measuredTokens: 5,
    },
  ]);

  assert.deepEqual(
    result.groups[0].revisions.map((revision) => revision.measuredRange),
    [
      { min: 2, max: 5, spread: 3 },
      { min: 2, max: 5, spread: 3 },
    ],
  );
  assert.equal(result.groups[0].withinTextDisagreement, true);
  assert.equal(result.groups[0].acrossRevisionDisagreement, false);
  assert.equal(result.groups[0].disagreement, "within-text");
});

test("reports within-text-only and across-revision-only disagreement", () => {
  const result = reportEstimateRepeatRevisionSeparation([
    {
      id: "within",
      source: "synthetic:cases",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "within",
      source: "synthetic:cases",
      context: "abcd",
      measuredTokens: 5,
    },
    {
      id: "within",
      source: "synthetic:cases",
      context: "wxyz",
      measuredTokens: null,
    },
    {
      id: "across",
      source: "synthetic:cases",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "across",
      source: "synthetic:cases",
      context: "abcd",
      measuredTokens: 2,
    },
    {
      id: "across",
      source: "synthetic:cases",
      context: "wxyz",
      measuredTokens: 7,
    },
    {
      id: "across",
      source: "synthetic:cases",
      context: "wxyz",
      measuredTokens: 7,
    },
  ]);

  const byId = new Map(result.groups.map((group) => [group.id, group]));
  assert.equal(byId.get("within").disagreement, "within-text");
  assert.equal(byId.get("within").acrossRevisionDisagreement, false);
  assert.equal(byId.get("across").disagreement, "across-revisions");
  assert.equal(byId.get("across").withinTextDisagreement, false);
});
