import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const itemId = "skill:known-item";
const distractors = Object.freeze([
  Object.freeze({ itemId: "skill:other-a", version: "a1" }),
  Object.freeze({ itemId: "skill:other-b", version: "b1" }),
]);
const positions = Object.freeze({
  first: 0,
  middle: 1,
  last: 2,
});
const scopes = Object.freeze([
  Object.freeze({ scope: "belt", scopeId: "belt:synthetic" }),
  Object.freeze({ scope: "organization", scopeId: "org:synthetic" }),
  Object.freeze({ scope: "provider", scopeId: "provider:synthetic" }),
  Object.freeze({ scope: "source", scopeId: "source:synthetic" }),
]);

function observations(position, version = "v1") {
  const matching = Object.freeze({ itemId, version });
  if (position === "first") return Object.freeze([matching, ...distractors]);
  if (position === "middle") {
    return Object.freeze([distractors[0], matching, distractors[1]]);
  }
  return Object.freeze([...distractors, matching]);
}

function facts(
  scope,
  observedVersions,
  currentVersion = "v1",
  scan = "passed",
) {
  const evidence = Object.freeze({
    valid: true,
    ...scope,
    setting: "never-ask",
    operations: Object.freeze(["load"]),
    observedVersions,
  });
  return Object.freeze({
    operation: "load",
    ...scope,
    setting: "never-ask",
    itemId,
    currentVersion,
    isNewItem: false,
    scan,
    evidence,
  });
}

test("never-ask history order uses the matching item's observed version", async (t) => {
  for (const scope of scopes) {
    await t.test(scope.scope, async (scopeTest) => {
      for (const position of Object.keys(positions)) {
        await scopeTest.test(position, () => {
          const observedVersions = observations(position);
          assert.equal(
            decideApproval(facts(scope, observedVersions, "v1")).outcome,
            "allowed",
          );
          assert.equal(
            decideApproval(facts(scope, observedVersions, "v2")).outcome,
            "soft-warning",
          );
          assert.equal(
            decideApproval(facts(scope, observedVersions, "v1", "failed"))
              .outcome,
            "paused",
          );
        });
      }
    });
  }
});

test("missing or ambiguous matching history requires a human", () => {
  for (const scope of scopes) {
    const missing = Object.freeze([...distractors]);
    const ambiguous = Object.freeze([
      distractors[0],
      Object.freeze({ itemId, version: "v1" }),
      distractors[1],
      Object.freeze({ itemId, version: "v1" }),
    ]);
    for (const [description, observedVersions] of [
      ["missing", missing],
      ["ambiguous", ambiguous],
    ]) {
      const result = decideApproval(facts(scope, observedVersions));
      assert.equal(
        result.requiresHumanApproval,
        true,
        `${scope.scope} ${description}`,
      );
      assert.equal(
        result.outcome,
        "unverified",
        `${scope.scope} ${description}`,
      );
    }
  }
});
