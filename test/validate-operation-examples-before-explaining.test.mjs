import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  approvalChoiceOperationCopy,
  buildApprovalChoiceOperationCopy,
} from "../packages/picker/src/approval-choice-operation-copy.ts";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const allScopes = ["skill", "belt", "provider", "source", "organization"];

const nonemptySubsets = [
  ["search"],
  ["download"],
  ["load"],
  ["search", "download"],
  ["search", "load"],
  ["download", "load"],
  ["search", "download", "load"],
];

function makeTarget(scope = "belt", overrides = {}) {
  return {
    scope,
    subjectId: `${scope}:demo`,
    subjectName: "Demo Subject",
    ...overrides,
  };
}

function makeSparse(items, holeIndex) {
  const arr = [];
  arr.length = items.length;
  for (let i = 0; i < items.length; i += 1) {
    if (i !== holeIndex) arr[i] = items[i];
  }
  return arr;
}

function expectedDecision(target, setting, operations, operation, scenario) {
  const baseItemId =
    target.scope === "skill"
      ? target.subjectId
      : (target.itemId ?? `${target.scope}:example-item`);
  const approvedVersion = target.approvedVersion ?? "1.0.0";
  const nextVersion = target.nextVersion ?? "1.1.0";
  const version =
    scenario === "update"
      ? nextVersion
      : scenario === "existing-version"
        ? approvedVersion
        : "1.0.0";
  const isNewItem = scenario === "new-member";
  const itemId = isNewItem ? `${baseItemId}:new` : baseItemId;
  const evidence = {
    valid: true,
    scope: target.scope,
    scopeId: target.subjectId,
    setting,
    operations,
    ...(setting === "never-ask"
      ? { observedVersions: [{ itemId: baseItemId, version: approvedVersion }] }
      : { itemId: baseItemId, approvedVersion }),
  };
  if (operation === "search") {
    return decideApproval({
      operation,
      scope: target.scope,
      scopeId: target.subjectId,
      setting,
      evidence,
    });
  }
  return decideApproval({
    operation,
    scope: target.scope,
    scopeId: target.subjectId,
    setting,
    itemId,
    currentVersion: version,
    isNewItem,
    scan: operation === "download" ? "missing" : "passed",
    evidence,
  });
}

test("rejects sparse operation arrays in every position and their JSON round trips", () => {
  const full = ["search", "download", "load"];
  for (const length of [1, 2, 3]) {
    const base = full.slice(0, length);
    for (let hole = 0; hole < length; hole += 1) {
      const sparse = makeSparse(base, hole);
      assert.equal(Object.hasOwn(sparse, hole), false);

      assert.throws(
        () =>
          buildApprovalChoiceOperationCopy({
            target: makeTarget("belt"),
            operations: sparse,
          }),
        TypeError,
      );
      assert.throws(
        () =>
          approvalChoiceOperationCopy({
            target: makeTarget("belt"),
            operations: sparse,
          }),
        TypeError,
      );

      const roundTripped = JSON.parse(JSON.stringify(sparse));
      assert.equal(roundTripped[hole], null);
      assert.throws(
        () =>
          buildApprovalChoiceOperationCopy({
            target: makeTarget("belt"),
            operations: roundTripped,
          }),
        TypeError,
      );
    }
  }

  const allHoles = new Array(2);
  assert.throws(
    () =>
      buildApprovalChoiceOperationCopy({
        target: makeTarget("belt"),
        operations: allHoles,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      buildApprovalChoiceOperationCopy({
        target: makeTarget("belt"),
        operations: JSON.parse(JSON.stringify(allHoles)),
      }),
    TypeError,
  );
});

test("rejects missing, unknown, empty, non-array, and repeated operations", () => {
  for (const operations of [
    undefined,
    null,
    "load",
    {},
    [],
    [undefined],
    [null],
    [123],
    ["unload"],
    ["search", "bogus"],
    ["load", "load"],
    ["search", "download", "search"],
  ]) {
    assert.throws(
      () =>
        buildApprovalChoiceOperationCopy({
          target: makeTarget("provider"),
          operations,
        }),
      TypeError,
    );
  }
});

test("rejects subject labels that are empty after display cleanup", () => {
  for (const subjectName of [
    "",
    "   ",
    "\u0000",
    "\u0007\n\t",
    "\u200e",
    "\u202e\ufeff",
    "  \u200f\u2028  ",
    "\u2066\u2069",
  ]) {
    assert.throws(
      () =>
        buildApprovalChoiceOperationCopy({
          target: makeTarget("belt", { subjectName }),
          operations: ["load"],
        }),
      TypeError,
    );
  }
});

test("captures target and dense operation list once against edited inputs", () => {
  const mutableTarget = makeTarget("belt", {
    subjectName: "Initial Belt",
    approvedVersion: "1.0.0",
    nextVersion: "2.0.0",
    itemId: "skill:initial",
  });
  const mutableOperations = ["load", "search"];

  const preview = buildApprovalChoiceOperationCopy({
    target: mutableTarget,
    operations: mutableOperations,
  });

  // Mutate caller inputs after building preview.
  mutableTarget.scope = "skill";
  mutableTarget.subjectName = "Changed";
  mutableTarget.approvedVersion = "9.0.0";
  mutableTarget.nextVersion = "10.0.0";
  mutableTarget.itemId = "skill:changed";
  mutableOperations.splice(0, mutableOperations.length, "download");

  assert.equal(preview.scope, "belt");
  assert.equal(preview.subjectName, "Initial Belt");
  assert.deepEqual(preview.operations, ["load", "search"]);
  assert.ok(Object.isFrozen(preview.operations));

  // Verify getter-backed target and operations are read only once.
  let targetReads = 0;
  let operationsReads = 0;
  const getterInput = {
    get target() {
      targetReads += 1;
      if (targetReads === 1) {
        return makeTarget("provider", { subjectName: "Once Provider" });
      }
      return makeTarget("skill", { subjectName: "Wrong Second Target" });
    },
    get operations() {
      operationsReads += 1;
      if (operationsReads === 1) {
        return ["download", "load"];
      }
      return ["bogus"];
    },
  };
  const fromGetters = buildApprovalChoiceOperationCopy(getterInput);
  assert.equal(targetReads, 1);
  assert.equal(operationsReads, 1);
  assert.equal(fromGetters.scope, "provider");
  assert.equal(fromGetters.subjectName, "Once Provider");
  assert.deepEqual(fromGetters.operations, ["download", "load"]);
});

test("matches decideApproval for every supported nonempty subset and preserves order", () => {
  for (const scope of allScopes) {
    for (const subset of nonemptySubsets) {
      const target = makeTarget(scope, {
        approvedVersion: "1.2.0",
        nextVersion: "1.3.0",
      });
      const preview = buildApprovalChoiceOperationCopy({
        target,
        operations: subset,
      });

      assert.deepEqual(preview.operations, subset);
      assert.deepEqual(
        preview.rows.map((row) => row.setting),
        approvalChoices(scope).map((choice) => choice.setting),
      );

      for (const row of preview.rows) {
        for (const scenario of row.scenarios) {
          const expectsExtraDownload =
            scenario.id === "new-member" &&
            scope !== "skill" &&
            row.setting === "never-ask" &&
            subset.includes("load") &&
            !subset.includes("download");
          const expectedOps = expectsExtraDownload
            ? [...subset, "download"]
            : subset;

          assert.deepEqual(
            scenario.actions.map((action) => action.operation),
            expectedOps,
          );

          for (const action of scenario.actions) {
            const expected = expectedDecision(
              target,
              row.setting,
              subset,
              action.operation,
              scenario.id,
            );
            assert.equal(action.outcome, expected.outcome);
            assert.equal(
              action.requiresQuestion,
              expected.requiresHumanApproval,
            );
          }

          if (expectsExtraDownload) {
            assert.match(scenario.summary, /new member is downloaded/i);
          }
        }
      }
    }
  }

  // Reversed valid order is preserved.
  const reversed = buildApprovalChoiceOperationCopy({
    target: makeTarget("source"),
    operations: ["load", "download", "search"],
  });
  assert.deepEqual(reversed.operations, ["load", "download", "search"]);
  for (const row of reversed.rows) {
    for (const scenario of row.scenarios) {
      assert.deepEqual(
        scenario.actions.map((action) => action.operation),
        ["load", "download", "search"],
      );
    }
  }
});

test("skill examples never offer Never ask and rendered view has no selectable controls", () => {
  const skillPreview = buildApprovalChoiceOperationCopy({
    target: makeTarget("skill"),
    operations: ["search", "download", "load"],
  });
  assert.deepEqual(
    skillPreview.rows.map((row) => row.setting),
    ["one-time", "one-time-plus-updates"],
  );
  const skillView = approvalChoiceOperationCopy({
    target: makeTarget("skill"),
    operations: ["search", "download", "load"],
  });
  const skillHtml = renderNodes([skillView]);
  assert.doesNotMatch(skillHtml, /Never ask/);
  assert.doesNotMatch(skillHtml, /<(input|button|form|select|textarea)\b/i);
  assert.deepEqual(
    accessibilityProblems({
      title: "Skill preview",
      body: [skillView],
      announcement: null,
    }),
    [],
  );

  const beltView = approvalChoiceOperationCopy({
    target: makeTarget("belt"),
    operations: ["load"],
  });
  const beltHtml = renderNodes([beltView]);
  assert.match(beltHtml, /Never ask/);
  assert.match(beltHtml, /new member is downloaded/i);
  assert.doesNotMatch(beltHtml, /<(input|button|form|select|textarea)\b/i);
  assert.deepEqual(
    accessibilityProblems({
      title: "Belt preview",
      body: [beltView],
      announcement: null,
    }),
    [],
  );
});
