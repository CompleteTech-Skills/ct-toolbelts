import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  approvalChoiceFields,
  approvalChoices,
  readApprovalChoice,
} from "../packages/picker/src/approval-choices.ts";
import { buildApprovalChoiceOperationCopy } from "../packages/picker/src/approval-choice-operation-copy.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ALL_SCOPES = ["skill", "belt", "provider", "source", "organization"];
const ALL_OPERATIONS = ["search", "download", "load", "unload"];
const PREVIEW_OPERATIONS = ["search", "download", "load"];
const BASE_VERSION = "1.0.0";
const NEXT_VERSION = "1.1.0";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function idsFor(scope, scopeId = `${scope}:fixed-subject`) {
  const existingItemId =
    scope === "skill" ? scopeId : `${scope}:existing-member`;
  const newItemId = `${existingItemId}:new`;
  return { scopeId, existingItemId, newItemId };
}

function makeEvidence({
  scope,
  scopeId,
  setting,
  operations,
  existingItemId,
  approvedVersion = BASE_VERSION,
  valid = true,
  observedVersions,
}) {
  const base = {
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
  };
  if (setting === "never-ask") {
    return deepFreeze({
      ...base,
      observedVersions: observedVersions ?? [
        { itemId: existingItemId, version: approvedVersion },
      ],
    });
  }
  return deepFreeze({
    ...base,
    itemId: existingItemId,
    approvedVersion,
  });
}

function makeFacts({
  operation,
  scope,
  scopeId,
  setting,
  itemId,
  currentVersion = BASE_VERSION,
  isNewItem = false,
  scan,
  evidence,
}) {
  if (operation === "search") {
    return deepFreeze({
      operation,
      scope,
      scopeId,
      setting,
      ...(evidence !== undefined ? { evidence } : {}),
    });
  }
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan: scan ?? (operation === "download" ? "missing" : "passed"),
    ...(evidence !== undefined ? { evidence } : {}),
  });
}

function expectedFor(scope, operation, setting, scenarioId) {
  if (operation === "search") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (scope === "skill" && scenarioId === "new-member") {
    return { outcome: "unverified", requiresHumanApproval: true };
  }
  if (operation === "unload") {
    if (scenarioId === "new-member" && setting !== "never-ask") {
      return { outcome: "approval-required", requiresHumanApproval: true };
    }
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  // Versioned operations: download and load.
  if (scenarioId === "existing-version") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (scenarioId === "update") {
    return setting === "one-time"
      ? { outcome: "approval-required", requiresHumanApproval: true }
      : { outcome: "soft-warning", requiresHumanApproval: false };
  }
  // new-member
  return setting === "never-ask"
    ? { outcome: "allowed", requiresHumanApproval: false }
    : { outcome: "approval-required", requiresHumanApproval: true };
}

test("decision engine matches offered choices across every scope and single operation", () => {
  for (const scope of ALL_SCOPES) {
    const offered = approvalChoices(scope);
    const { scopeId, existingItemId, newItemId } = idsFor(scope);

    for (const choice of offered) {
      for (const operation of ALL_OPERATIONS) {
        const evidence = makeEvidence({
          scope,
          scopeId,
          setting: choice.setting,
          operations: [operation],
          existingItemId,
        });

        const scenarios = [
          {
            id: "existing-version",
            itemId: existingItemId,
            currentVersion: BASE_VERSION,
            isNewItem: false,
          },
          {
            id: "update",
            itemId: existingItemId,
            currentVersion: NEXT_VERSION,
            isNewItem: false,
          },
          {
            id: "new-member",
            itemId: newItemId,
            currentVersion: BASE_VERSION,
            isNewItem: true,
          },
        ];

        for (const scenario of scenarios) {
          const decision = decideApproval(
            makeFacts({
              operation,
              scope,
              scopeId,
              setting: choice.setting,
              itemId: scenario.itemId,
              currentVersion: scenario.currentVersion,
              isNewItem: scenario.isNewItem,
              evidence,
            }),
          );
          const expected = expectedFor(
            scope,
            operation,
            choice.setting,
            scenario.id,
          );
          assert.equal(
            decision.outcome,
            expected.outcome,
            `${scope}/${choice.setting}/${operation}/${scenario.id} outcome`,
          );
          assert.equal(
            decision.requiresHumanApproval,
            expected.requiresHumanApproval,
            `${scope}/${choice.setting}/${operation}/${scenario.id} requiresHumanApproval`,
          );
          assert.ok(Object.isFrozen(decision));
        }

        // Check visible promise wording aligns with the offered choice contract.
        if (choice.setting === "one-time") {
          assert.match(choice.sentence, /asks again/i);
        } else if (choice.setting === "one-time-plus-updates") {
          assert.match(choice.sentence, /warning/i);
          if (scope !== "skill") {
            assert.match(choice.sentence, /asks before anything new/i);
          }
        } else if (choice.setting === "never-ask") {
          assert.match(choice.sentence, /does not ask again/i);
          assert.match(choice.sentence, /downloads and loads new items/i);
        }
      }
    }
  }
});

test("visible operation copy agrees with decision engine for existing, next version, and new member", () => {
  for (const scope of ALL_SCOPES) {
    const offered = approvalChoices(scope);
    const { scopeId, existingItemId, newItemId } = idsFor(scope);

    for (const operation of PREVIEW_OPERATIONS) {
      const preview = buildApprovalChoiceOperationCopy({
        target: {
          scope,
          subjectId: scopeId,
          subjectName: `Fixed ${scope}`,
          itemId: existingItemId,
          approvedVersion: BASE_VERSION,
          nextVersion: NEXT_VERSION,
        },
        operations: [operation],
      });

      assert.deepEqual(
        preview.rows.map((row) => row.setting),
        offered.map((choice) => choice.setting),
      );
      assert.deepEqual(
        preview.rows.map((row) => row.sentence),
        offered.map((choice) => choice.sentence),
      );

      for (const row of preview.rows) {
        const evidence = makeEvidence({
          scope,
          scopeId,
          setting: row.setting,
          operations: [operation],
          existingItemId,
        });

        for (const scenario of row.scenarios) {
          const isNewItem = scenario.id === "new-member";
          const itemId = isNewItem ? newItemId : existingItemId;
          const currentVersion =
            scenario.id === "update" ? NEXT_VERSION : BASE_VERSION;

          for (const action of scenario.actions) {
            const decision = decideApproval(
              makeFacts({
                operation: action.operation,
                scope,
                scopeId,
                setting: row.setting,
                itemId,
                currentVersion,
                isNewItem,
                evidence,
              }),
            );
            assert.equal(
              action.outcome,
              decision.outcome,
              `${scope}/${row.setting}/${operation}/${scenario.id}/${action.operation} outcome`,
            );
            assert.equal(
              action.requiresQuestion,
              decision.requiresHumanApproval,
              `${scope}/${row.setting}/${operation}/${scenario.id}/${action.operation} requiresQuestion`,
            );
          }

          if (
            scope !== "skill" &&
            row.setting === "never-ask" &&
            operation === "load" &&
            scenario.id === "new-member"
          ) {
            assert.deepEqual(
              scenario.actions.map((action) => action.operation),
              ["load", "download"],
              "never-ask load preview must surface the implied new-member download",
            );
          }
        }
      }
    }
  }
});

test("provider and source with identical display names never share approval evidence", () => {
  const sharedName = "Shared Catalog";
  const provider = {
    scope: "provider",
    scopeId: "provider:shared-catalog",
    itemId: "provider:shared-catalog:skill-a",
  };
  const source = {
    scope: "source",
    scopeId: "source:shared-catalog",
    itemId: "source:shared-catalog:skill-a",
  };

  // Both render the identical display name while labeling their distinct scope.
  const providerHtml = renderNodes([
    approvalChoiceFields(provider.scope, null, {
      idPrefix: "prov",
      subjectName: sharedName,
    }),
  ]);
  const sourceHtml = renderNodes([
    approvalChoiceFields(source.scope, null, {
      idPrefix: "src",
      subjectName: sharedName,
    }),
  ]);
  assert.match(providerHtml, /Approval for this provider: Shared Catalog/);
  assert.match(sourceHtml, /Approval for this source: Shared Catalog/);

  const providerPreview = buildApprovalChoiceOperationCopy({
    target: {
      scope: provider.scope,
      subjectId: provider.scopeId,
      subjectName: sharedName,
      itemId: provider.itemId,
    },
    operations: ["download", "load"],
  });
  const sourcePreview = buildApprovalChoiceOperationCopy({
    target: {
      scope: source.scope,
      subjectId: source.scopeId,
      subjectName: sharedName,
      itemId: source.itemId,
    },
    operations: ["download", "load"],
  });
  assert.equal(providerPreview.subjectName, sourcePreview.subjectName);
  assert.notEqual(providerPreview.scope, sourcePreview.scope);

  // Evidence for one scope never authorizes the other scope across any setting or operation.
  for (const choice of approvalChoices("provider")) {
    for (const operation of ALL_OPERATIONS) {
      const providerEvidence = makeEvidence({
        scope: provider.scope,
        scopeId: provider.scopeId,
        setting: choice.setting,
        operations: [operation],
        existingItemId: provider.itemId,
      });
      const sourceEvidence = makeEvidence({
        scope: source.scope,
        scopeId: source.scopeId,
        setting: choice.setting,
        operations: [operation],
        existingItemId: source.itemId,
      });

      const sourceWithProviderEvidence = decideApproval(
        makeFacts({
          operation,
          scope: source.scope,
          scopeId: source.scopeId,
          setting: choice.setting,
          itemId: source.itemId,
          evidence: providerEvidence,
        }),
      );
      assert.equal(sourceWithProviderEvidence.outcome, "approval-required");
      assert.equal(sourceWithProviderEvidence.requiresHumanApproval, true);

      const providerWithSourceEvidence = decideApproval(
        makeFacts({
          operation,
          scope: provider.scope,
          scopeId: provider.scopeId,
          setting: choice.setting,
          itemId: provider.itemId,
          evidence: sourceEvidence,
        }),
      );
      assert.equal(providerWithSourceEvidence.outcome, "approval-required");
      assert.equal(providerWithSourceEvidence.requiresHumanApproval, true);
    }
  }
});

test("skill offers only two choices and rejects never-ask everywhere", () => {
  const choices = approvalChoices("skill");
  assert.deepEqual(
    choices.map((choice) => choice.setting),
    ["one-time", "one-time-plus-updates"],
  );

  const rejected = readApprovalChoice({ setting: ["never-ask"] }, "skill");
  assert.deepEqual(rejected, {
    ok: false,
    message: "Never ask is not available for a skill.",
  });

  const html = renderNodes([approvalChoiceFields("skill", null)]);
  assert.equal((html.match(/type="radio"/g) ?? []).length, 2);
  assert.doesNotMatch(html, /value="never-ask"/);

  const preview = buildApprovalChoiceOperationCopy({
    target: {
      scope: "skill",
      subjectId: "skill:two-choices",
      subjectName: "Two-choice skill",
    },
    operations: ["search", "download", "load"],
  });
  assert.equal(preview.rows.length, 2);

  for (const operation of ALL_OPERATIONS) {
    const forgedEvidence = deepFreeze({
      valid: true,
      scope: "skill",
      scopeId: "skill:two-choices",
      setting: "never-ask",
      operations: [operation],
      itemId: "skill:two-choices",
      approvedVersion: BASE_VERSION,
      observedVersions: [
        { itemId: "skill:two-choices", version: BASE_VERSION },
      ],
    });
    const decision = decideApproval(
      makeFacts({
        operation,
        scope: "skill",
        scopeId: "skill:two-choices",
        setting: "never-ask",
        itemId: "skill:two-choices",
        evidence: forgedEvidence,
      }),
    );
    assert.equal(decision.outcome, "unverified");
    assert.equal(decision.requiresHumanApproval, true);
  }
});

test("organization with no evidence yet requires approval for every offered setting and operation", () => {
  const { scopeId, existingItemId, newItemId } = idsFor(
    "organization",
    "organization:no-evidence-yet",
  );
  for (const choice of approvalChoices("organization")) {
    for (const operation of ALL_OPERATIONS) {
      for (const scenario of [
        {
          itemId: existingItemId,
          currentVersion: BASE_VERSION,
          isNewItem: false,
        },
        {
          itemId: existingItemId,
          currentVersion: NEXT_VERSION,
          isNewItem: false,
        },
        { itemId: newItemId, currentVersion: BASE_VERSION, isNewItem: true },
      ]) {
        const decision = decideApproval(
          makeFacts({
            operation,
            scope: "organization",
            scopeId,
            setting: choice.setting,
            itemId: scenario.itemId,
            currentVersion: scenario.currentVersion,
            isNewItem: scenario.isNewItem,
            evidence: undefined,
          }),
        );
        assert.equal(
          decision.outcome,
          "approval-required",
          `organization/${choice.setting}/${operation} without evidence`,
        );
        assert.equal(decision.requiresHumanApproval, true);
      }

      if (operation === "download" || operation === "load") {
        const paused = decideApproval(
          makeFacts({
            operation,
            scope: "organization",
            scopeId,
            setting: choice.setting,
            itemId: existingItemId,
            currentVersion: BASE_VERSION,
            isNewItem: false,
            scan: "failed",
            evidence: undefined,
          }),
        );
        assert.equal(paused.outcome, "paused");
        assert.equal(paused.requiresHumanApproval, true);
      }
    }
  }
});

test("download coverage alone leaves load undecided under every scope and offered setting", () => {
  for (const scope of ALL_SCOPES) {
    const { scopeId, existingItemId, newItemId } = idsFor(scope);
    for (const choice of approvalChoices(scope)) {
      const downloadOnly = makeEvidence({
        scope,
        scopeId,
        setting: choice.setting,
        operations: ["download"],
        existingItemId,
      });

      const downloadDecision = decideApproval(
        makeFacts({
          operation: "download",
          scope,
          scopeId,
          setting: choice.setting,
          itemId: existingItemId,
          evidence: downloadOnly,
        }),
      );
      assert.equal(downloadDecision.outcome, "allowed");
      assert.equal(downloadDecision.requiresHumanApproval, false);

      const loadDecision = decideApproval(
        makeFacts({
          operation: "load",
          scope,
          scopeId,
          setting: choice.setting,
          itemId: existingItemId,
          scan: "passed",
          evidence: downloadOnly,
        }),
      );
      assert.equal(
        loadDecision.outcome,
        "approval-required",
        `${scope}/${choice.setting}: download coverage must not authorize load`,
      );
      assert.equal(loadDecision.requiresHumanApproval, true);

      if (choice.setting === "never-ask") {
        const newDownload = decideApproval(
          makeFacts({
            operation: "download",
            scope,
            scopeId,
            setting: "never-ask",
            itemId: newItemId,
            isNewItem: true,
            evidence: downloadOnly,
          }),
        );
        assert.equal(newDownload.outcome, "allowed");

        const newLoad = decideApproval(
          makeFacts({
            operation: "load",
            scope,
            scopeId,
            setting: "never-ask",
            itemId: newItemId,
            isNewItem: true,
            scan: "passed",
            evidence: downloadOnly,
          }),
        );
        assert.equal(newLoad.outcome, "approval-required");
        assert.equal(newLoad.requiresHumanApproval, true);
      }
    }
  }
});

test("incomplete, invalid, or mismatched evidence never silently broadens coverage", () => {
  const { scopeId, existingItemId } = idsFor("belt", "belt:incomplete-check");
  const baseEvidence = {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "one-time-plus-updates",
    operations: ["download", "load"],
    itemId: existingItemId,
    approvedVersion: BASE_VERSION,
  };

  // valid: false
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        evidence: deepFreeze({ ...baseEvidence, valid: false }),
      }),
    ).outcome,
    "approval-required",
  );

  // Empty operations list
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        evidence: deepFreeze({ ...baseEvidence, operations: [] }),
      }),
    ).outcome,
    "approval-required",
  );

  // Sparse operations array
  const sparseOperations = [];
  sparseOperations[1] = "load";
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        evidence: deepFreeze({ ...baseEvidence, operations: sparseOperations }),
      }),
    ).outcome,
    "approval-required",
  );

  // Unknown operation alongside valid one
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        evidence: deepFreeze({
          ...baseEvidence,
          operations: ["load", "install"],
        }),
      }),
    ).outcome,
    "approval-required",
  );

  // Missing approvedVersion on versioned operation
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        evidence: deepFreeze({ ...baseEvidence, approvedVersion: "" }),
      }),
    ).outcome,
    "unverified",
  );

  // Missing observedVersion entry under never-ask for an existing member
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        itemId: existingItemId,
        isNewItem: false,
        evidence: makeEvidence({
          scope: "belt",
          scopeId,
          setting: "never-ask",
          operations: ["load"],
          existingItemId,
          observedVersions: [],
        }),
      }),
    ).outcome,
    "unverified",
  );

  // Duplicate observedVersions entries for the same itemId
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        itemId: existingItemId,
        isNewItem: false,
        evidence: makeEvidence({
          scope: "belt",
          scopeId,
          setting: "never-ask",
          operations: ["load"],
          existingItemId,
          observedVersions: [
            { itemId: existingItemId, version: BASE_VERSION },
            { itemId: existingItemId, version: NEXT_VERSION },
          ],
        }),
      }),
    ).outcome,
    "unverified",
  );

  // Wrong setting in evidence (one-time evidence cannot satisfy never-ask)
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        itemId: existingItemId,
        evidence: deepFreeze({ ...baseEvidence, setting: "one-time" }),
      }),
    ).outcome,
    "approval-required",
  );

  // Mismatched itemId on non-search operation
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: "belt:other-member",
        evidence: deepFreeze(baseEvidence),
      }),
    ).outcome,
    "approval-required",
  );

  // Skill itemId must match scopeId
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "skill",
        scopeId: "skill:expected",
        setting: "one-time",
        itemId: "skill:different",
        evidence: makeEvidence({
          scope: "skill",
          scopeId: "skill:expected",
          setting: "one-time",
          operations: ["load"],
          existingItemId: "skill:expected",
        }),
      }),
    ).outcome,
    "unverified",
  );

  // Missing, ambiguous, or invalid scan evidence on load
  for (const badScan of ["missing", "ambiguous", "invalid"]) {
    const result = decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "one-time-plus-updates",
        itemId: existingItemId,
        scan: badScan,
        evidence: deepFreeze(baseEvidence),
      }),
    );
    assert.equal(result.outcome, "unverified");
    assert.equal(result.requiresHumanApproval, true);
  }

  // Disabled scan under never-ask without explicit item/version match requires approval
  assert.equal(
    decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: "never-ask",
        itemId: existingItemId,
        scan: "disabled",
        evidence: makeEvidence({
          scope: "belt",
          scopeId,
          setting: "never-ask",
          operations: ["load"],
          existingItemId,
        }),
      }),
    ).outcome,
    "approval-required",
  );

  // Failed scan pauses every offered setting even when evidence otherwise matches
  for (const choice of approvalChoices("belt")) {
    const paused = decideApproval(
      makeFacts({
        operation: "load",
        scope: "belt",
        scopeId,
        setting: choice.setting,
        itemId: existingItemId,
        scan: "failed",
        evidence: makeEvidence({
          scope: "belt",
          scopeId,
          setting: choice.setting,
          operations: ["load"],
          existingItemId,
        }),
      }),
    );
    assert.equal(paused.outcome, "paused");
    assert.equal(paused.requiresHumanApproval, true);
  }
});
