import assert from "node:assert/strict";
import test from "node:test";
import { traceDraftSaveNeedCoverage } from "../packages/picker/src/draft-save-need-trace.ts";

const ref = (id) => ({ kind: "tool", id });

test("traces selected successful additions against the partial belt needs", () => {
  const partialBelt = {
    coveredNeeds: ["check links"],
    missingNeeds: ["audit accessibility", "check mobile layout", "test forms"],
  };
  const additions = [
    { ref: ref("a11y-one"), status: "added", needs: ["audit accessibility"] },
    { ref: ref("a11y-two"), status: "added", needs: ["audit accessibility"] },
    {
      ref: ref("mobile-server/check"),
      status: "added",
      needs: ["check mobile layout"],
    },
    { ref: ref("mobile-server/audit"), status: "added", needs: ["test forms"] },
    { ref: ref("refused"), status: "refused", needs: ["test forms"] },
  ];
  const checkedRefs = [ref("a11y-two"), ref("mobile-server/check")];

  assert.deepEqual(
    traceDraftSaveNeedCoverage({ partialBelt, additions, checkedRefs }),
    {
      coveredNeeds: ["check links"],
      selectedCoveredNeeds: ["audit accessibility", "check mobile layout"],
      remainingNeeds: ["test forms"],
    },
  );
});

test("selection changes recompute coverage without changing input checks", () => {
  const partialBelt = {
    coveredNeeds: ["starter need"],
    missingNeeds: ["same need", "other need"],
  };
  const additions = [
    { ref: ref("first"), status: "added", needs: ["same need"] },
    { ref: ref("second"), status: "added", needs: ["same need"] },
    { ref: ref("other"), status: "added", needs: ["other need"] },
  ];
  const checkedRefs = [ref("first"), ref("other")];
  const snapshot = structuredClone(checkedRefs);

  assert.deepEqual(
    traceDraftSaveNeedCoverage({ partialBelt, additions, checkedRefs }),
    {
      coveredNeeds: ["starter need"],
      selectedCoveredNeeds: ["same need", "other need"],
      remainingNeeds: [],
    },
  );
  assert.deepEqual(
    traceDraftSaveNeedCoverage({
      partialBelt,
      additions,
      checkedRefs: [ref("second")],
    }),
    {
      coveredNeeds: ["starter need"],
      selectedCoveredNeeds: ["same need"],
      remainingNeeds: ["other need"],
    },
  );
  assert.deepEqual(checkedRefs, snapshot);
});

test("does not infer needs from labels or count unchecked and refused additions", () => {
  const result = traceDraftSaveNeedCoverage({
    partialBelt: {
      coveredNeeds: ["already covered"],
      missingNeeds: ["need only from association", "uncovered"],
    },
    additions: [
      {
        ref: ref("display-name-suggests-need"),
        label: "uncovered",
        status: "added",
        needs: ["need only from association"],
      },
      {
        ref: ref("refused-with-need"),
        status: "refused",
        needs: ["uncovered"],
      },
    ],
    checkedRefs: [ref("refused-with-need")],
  });

  assert.deepEqual(result, {
    coveredNeeds: ["already covered"],
    selectedCoveredNeeds: [],
    remainingNeeds: ["need only from association", "uncovered"],
  });
});
