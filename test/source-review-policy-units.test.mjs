import assert from "node:assert/strict";
import test from "node:test";
import { BUILT_IN_SOURCES } from "../packages/connectors/src/source-list.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";

function list(revision, sources) {
  return { format: 1, revision, sources: structuredClone(sources) };
}

function source(id, patch = {}) {
  return {
    id,
    name: id,
    connector: "skillsmp",
    baseUrl: `https://${id}.example`,
    enabled: true,
    saveResults: false,
    ...patch,
  };
}

test("unchanged built-in data has no policy units", () => {
  const result = compareSourceReviewPolicyUnits(
    [structuredClone(BUILT_IN_SOURCES), structuredClone(BUILT_IN_SOURCES)].map(
      (item, index) => ({ ...item, revision: index + 1 }),
    ),
  );
  assert.deepEqual(result, {
    policyTransitions: [],
    introduced: [],
    removed: [],
    gaps: [],
  });
});

test("rename-only revisions do not count as policy changes", () => {
  const result = compareSourceReviewPolicyUnits([
    list(10, [source("alpha")]),
    list(11, [source("alpha", { name: "A better display name" })]),
  ]);
  assert.deepEqual(result.policyTransitions, []);
  assert.deepEqual(result.introduced, []);
  assert.deepEqual(result.removed, []);
});

test("records simultaneous save and daily limit edits by stable ID", () => {
  const result = compareSourceReviewPolicyUnits([
    list(3, [source("stable", { saveResults: false, dailyLimit: 20 })]),
    list(4, [source("stable", { saveResults: true, dailyLimit: 45 })]),
  ]);
  assert.deepEqual(result.policyTransitions, [
    {
      fromRevision: 3,
      revision: 4,
      sourceId: "stable",
      saveResults: { from: false, to: true },
      dailyLimit: {
        from: { kind: "value", value: 20 },
        to: { kind: "value", value: 45 },
      },
    },
  ]);
});

test("distinguishes an absent limit from an explicit number", () => {
  const result = compareSourceReviewPolicyUnits([
    list(1, [source("alpha")]),
    list(2, [source("alpha", { dailyLimit: 10 })]),
    list(3, [source("alpha")]),
  ]);
  assert.deepEqual(
    result.policyTransitions.map(({ revision, dailyLimit }) => ({
      revision,
      dailyLimit,
    })),
    [
      {
        revision: 2,
        dailyLimit: {
          from: { kind: "absent" },
          to: { kind: "value", value: 10 },
        },
      },
      {
        revision: 3,
        dailyLimit: {
          from: { kind: "value", value: 10 },
          to: { kind: "absent" },
        },
      },
    ],
  );
});

test("keeps temporary changes even when the latest policy matches the start", () => {
  const result = compareSourceReviewPolicyUnits([
    list(1, [source("alpha", { saveResults: false })]),
    list(2, [source("alpha", { saveResults: true })]),
    list(3, [source("alpha", { saveResults: false })]),
  ]);
  assert.deepEqual(
    result.policyTransitions.map((change) => [
      change.fromRevision,
      change.revision,
      change.saveResults.from,
      change.saveResults.to,
    ]),
    [
      [1, 2, false, true],
      [2, 3, true, false],
    ],
  );
});

test("reports a revision gap without fabricating changes across it", () => {
  const result = compareSourceReviewPolicyUnits([
    list(2, [source("alpha")]),
    list(5, [source("alpha", { saveResults: true }), source("new")]),
  ]);
  assert.deepEqual(result.gaps, [
    { fromRevision: 2, toRevision: 5, missingRevisions: 2 },
  ]);
  assert.deepEqual(result.policyTransitions, []);
  assert.deepEqual(result.introduced, []);
  assert.deepEqual(result.removed, []);
});

test("keeps introductions and removals separate, including reappearance", () => {
  const result = compareSourceReviewPolicyUnits([
    list(1, [source("alpha")]),
    list(2, []),
    list(3, [source("alpha", { saveResults: true })]),
  ]);
  assert.deepEqual(
    result.removed.map(({ fromRevision, revision, sourceId }) => [
      fromRevision,
      revision,
      sourceId,
    ]),
    [[1, 2, "alpha"]],
  );
  assert.deepEqual(
    result.introduced.map(({ fromRevision, revision, sourceId }) => [
      fromRevision,
      revision,
      sourceId,
    ]),
    [[2, 3, "alpha"]],
  );
  assert.deepEqual(result.policyTransitions, []);
});

test("does not mutate supplied lists and rejects non-increasing revisions", () => {
  const first = list(1, [source("alpha")]);
  const second = list(2, [source("alpha", { dailyLimit: 7 })]);
  const before = structuredClone([first, second]);
  compareSourceReviewPolicyUnits([first, second]);
  assert.deepEqual([first, second], before);
  assert.throws(
    () => compareSourceReviewPolicyUnits([second, first]),
    /strictly increasing/,
  );
});
