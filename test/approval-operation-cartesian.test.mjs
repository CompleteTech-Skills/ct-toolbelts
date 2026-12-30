import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const BELT_ID = "belt:alpha";
const SKILL_ID = "skill:writer";
const NEW_MEMBER_ID = "skill:new-member";
const TOOL_ID = "tool:check_links";
const OTHER_TOOL_ID = "tool:other_tool";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function allSubsets(items) {
  const subsets = [];
  const total = 1 << items.length;
  for (let mask = 0; mask < total; mask += 1) {
    const subset = [];
    for (let i = 0; i < items.length; i += 1) {
      if ((mask & (1 << i)) !== 0) subset.push(items[i]);
    }
    subsets.push(Object.freeze(subset));
  }
  return Object.freeze(subsets);
}

function permutations(items) {
  if (items.length <= 1) return [Object.freeze([...items])];
  const result = [];
  for (let i = 0; i < items.length; i += 1) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push(Object.freeze([items[i], ...tail]));
    }
  }
  return result;
}

function rotations(items) {
  if (items.length <= 1) return [Object.freeze([...items])];
  const result = [];
  for (let offset = 0; offset < items.length; offset += 1) {
    result.push(
      Object.freeze([...items.slice(offset), ...items.slice(0, offset)]),
    );
  }
  return result;
}

function makeEvidence({
  valid = true,
  scope = "belt",
  scopeId = BELT_ID,
  setting = "one-time",
  operations = [],
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function makeFacts({
  operation,
  scope = "belt",
  scopeId = BELT_ID,
  setting = "one-time",
  itemId,
  currentVersion,
  isNewItem,
  scan,
  evidence,
}) {
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting,
    ...(itemId === undefined ? {} : { itemId }),
    ...(currentVersion === undefined ? {} : { currentVersion }),
    ...(isNewItem === undefined ? {} : { isNewItem }),
    ...(scan === undefined ? {} : { scan }),
    ...(evidence === undefined ? {} : { evidence }),
  });
}

function baselineOperations(subset, operation, setting) {
  if (subset.includes(operation)) {
    return Object.freeze([operation]);
  }
  // Under never-ask, a load grant also covers download.
  if (
    setting === "never-ask" &&
    operation === "download" &&
    subset.includes("load")
  ) {
    return Object.freeze(["load"]);
  }
  return Object.freeze([]);
}

function assertDecisionShape(result, label) {
  assert.equal(Object.isFrozen(result), true, `${label}: frozen decision`);
  assert.equal(typeof result.outcome, "string", `${label}: outcome type`);
  assert.equal(typeof result.reason, "string", `${label}: reason type`);
  assert.ok(result.reason.length > 0, `${label}: non-empty reason`);
  assert.equal(
    typeof result.requiresHumanApproval,
    "boolean",
    `${label}: requiresHumanApproval boolean`,
  );
  const expectedReview =
    result.outcome === "approval-required" ||
    result.outcome === "paused" ||
    result.outcome === "unverified";
  assert.equal(
    result.requiresHumanApproval,
    expectedReview,
    `${label}: requiresHumanApproval matches outcome`,
  );
}

const SUBSETS = allSubsets(OPERATIONS);

const BELT_MEMBER_STATES = Object.freeze([
  deepFreeze({
    label: "exact-version",
    itemId: SKILL_ID,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
  }),
  deepFreeze({
    label: "update",
    itemId: SKILL_ID,
    currentVersion: "v2",
    isNewItem: false,
    scan: "passed",
  }),
  deepFreeze({
    label: "new-member",
    itemId: NEW_MEMBER_ID,
    currentVersion: "v1",
    isNewItem: true,
    scan: "passed",
  }),
]);

function beltEvidenceForState(setting, state, operations) {
  if (setting === "never-ask") {
    return makeEvidence({
      scope: "belt",
      scopeId: BELT_ID,
      setting,
      operations,
      ...(state.isNewItem
        ? {}
        : {
            observedVersions: Object.freeze([
              Object.freeze({ itemId: SKILL_ID, version: "v1" }),
            ]),
          }),
    });
  }
  return makeEvidence({
    scope: "belt",
    scopeId: BELT_ID,
    setting,
    operations,
    itemId: SKILL_ID,
    approvedVersion: "v1",
  });
}

test("all 16 subsets in shared belt evidence match single-operation or absent baselines across settings and member states", () => {
  assert.equal(SUBSETS.length, 16);

  for (const setting of SETTINGS) {
    for (const state of BELT_MEMBER_STATES) {
      for (const operation of OPERATIONS) {
        const absentDecision = decideApproval(
          makeFacts({
            operation,
            scope: "belt",
            scopeId: BELT_ID,
            setting,
            itemId: state.itemId,
            currentVersion: state.currentVersion,
            isNewItem: state.isNewItem,
            scan: state.scan,
            evidence: beltEvidenceForState(setting, state, []),
          }),
        );
        const missingEvidenceDecision = decideApproval(
          makeFacts({
            operation,
            scope: "belt",
            scopeId: BELT_ID,
            setting,
            itemId: state.itemId,
            currentVersion: state.currentVersion,
            isNewItem: state.isNewItem,
            scan: state.scan,
          }),
        );
        assertDecisionShape(
          absentDecision,
          `${setting}/${state.label}/${operation}/absent`,
        );
        assert.deepStrictEqual(
          absentDecision,
          missingEvidenceDecision,
          `${setting}/${state.label}/${operation}: empty subset matches missing evidence`,
        );

        for (const subset of SUBSETS) {
          const label = `${setting}/${state.label}/${operation}/[${subset.join(",")}]`;
          const mixed = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidenceForState(setting, state, subset),
            }),
          );
          assertDecisionShape(mixed, label);

          const baseOps = baselineOperations(subset, operation, setting);
          const baseline = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidenceForState(setting, state, baseOps),
            }),
          );
          assert.deepStrictEqual(mixed, baseline, label);

          // Check explicit expected outcome and review flag for each cell.
          const covered =
            subset.includes(operation) ||
            (setting === "never-ask" &&
              operation === "download" &&
              subset.includes("load"));
          if (!covered) {
            assert.equal(mixed.outcome, "approval-required", label);
            assert.equal(mixed.requiresHumanApproval, true, label);
          } else if (operation === "search") {
            assert.equal(mixed.outcome, "allowed", label);
            assert.equal(mixed.requiresHumanApproval, false, label);
          } else if (operation === "unload") {
            const unloadCovered = setting === "never-ask" || !state.isNewItem;
            const expected = unloadCovered ? "allowed" : "approval-required";
            assert.equal(mixed.outcome, expected, label);
            assert.equal(mixed.requiresHumanApproval, !unloadCovered, label);
          } else if (state.label === "exact-version") {
            assert.equal(mixed.outcome, "allowed", label);
            assert.equal(mixed.requiresHumanApproval, false, label);
          } else if (state.label === "update") {
            const expected =
              setting === "one-time" ? "approval-required" : "soft-warning";
            assert.equal(mixed.outcome, expected, label);
            assert.equal(
              mixed.requiresHumanApproval,
              setting === "one-time",
              label,
            );
          } else if (state.label === "new-member") {
            const expected =
              setting === "never-ask" ? "allowed" : "approval-required";
            assert.equal(mixed.outcome, expected, label);
            assert.equal(
              mixed.requiresHumanApproval,
              setting !== "never-ask",
              label,
            );
          }
        }
      }
    }
  }
});

test("reordered operation combinations produce identical outcomes, reasons, and review flags", () => {
  for (const setting of SETTINGS) {
    for (const state of BELT_MEMBER_STATES) {
      for (const operation of OPERATIONS) {
        for (const subset of SUBSETS) {
          if (subset.length < 2) continue;
          const expected = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidenceForState(setting, state, subset),
            }),
          );
          const orders = [
            Object.freeze([...subset].reverse()),
            ...rotations(subset),
          ];
          for (const ordered of orders) {
            const actual = decideApproval(
              makeFacts({
                operation,
                scope: "belt",
                scopeId: BELT_ID,
                setting,
                itemId: state.itemId,
                currentVersion: state.currentVersion,
                isNewItem: state.isNewItem,
                scan: state.scan,
                evidence: beltEvidenceForState(setting, state, ordered),
              }),
            );
            assert.deepStrictEqual(
              actual,
              expected,
              `${setting}/${state.label}/${operation}/[${ordered.join(",")}]`,
            );
          }
        }
      }
    }
  }

  // Exhaustively verify all 24 permutations of the 4-operation set.
  const allPerms = permutations(OPERATIONS);
  assert.equal(allPerms.length, 24);
  for (const setting of SETTINGS) {
    for (const state of BELT_MEMBER_STATES) {
      for (const operation of OPERATIONS) {
        const expected = decideApproval(
          makeFacts({
            operation,
            scope: "belt",
            scopeId: BELT_ID,
            setting,
            itemId: state.itemId,
            currentVersion: state.currentVersion,
            isNewItem: state.isNewItem,
            scan: state.scan,
            evidence: beltEvidenceForState(setting, state, OPERATIONS),
          }),
        );
        for (const perm of allPerms) {
          const actual = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidenceForState(setting, state, perm),
            }),
          );
          assert.deepStrictEqual(
            actual,
            expected,
            `perm ${setting}/${state.label}/${operation}/[${perm.join(",")}]`,
          );
        }
      }
    }
  }
});

test("individual skill and named tool records with distinct subsets stay isolated from shared belt evidence", () => {
  const skillStates = [
    deepFreeze({
      label: "skill-exact",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    }),
    deepFreeze({
      label: "skill-update",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    }),
  ];

  // Paired distinct subsets: belt carries the complement of the individual/tool subset.
  for (const setting of ["one-time", "one-time-plus-updates"]) {
    for (const individualSubset of SUBSETS) {
      const complement = Object.freeze(
        OPERATIONS.filter((op) => !individualSubset.includes(op)),
      );
      const beltEvidence = makeEvidence({
        scope: "belt",
        scopeId: BELT_ID,
        setting,
        operations: complement,
        itemId: SKILL_ID,
        approvedVersion: "v1",
      });

      for (const state of skillStates) {
        for (const operation of OPERATIONS) {
          const skillEvidence = makeEvidence({
            scope: "skill",
            scopeId: SKILL_ID,
            setting,
            operations: individualSubset,
            itemId: SKILL_ID,
            approvedVersion: "v1",
          });
          const label = `skill/${setting}/${state.label}/${operation}/skill=[${individualSubset.join(",")}]/belt=[${complement.join(",")}]`;

          const skillResult = decideApproval(
            makeFacts({
              operation,
              scope: "skill",
              scopeId: SKILL_ID,
              setting,
              itemId: SKILL_ID,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: skillEvidence,
            }),
          );
          const skillBase = decideApproval(
            makeFacts({
              operation,
              scope: "skill",
              scopeId: SKILL_ID,
              setting,
              itemId: SKILL_ID,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: makeEvidence({
                scope: "skill",
                scopeId: SKILL_ID,
                setting,
                operations: baselineOperations(
                  individualSubset,
                  operation,
                  setting,
                ),
                itemId: SKILL_ID,
                approvedVersion: "v1",
              }),
            }),
          );
          assertDecisionShape(skillResult, label);
          assert.deepStrictEqual(skillResult, skillBase, label);

          // Shared belt evidence with complement operations cannot satisfy a skill-scope request.
          const crossScopeResult = decideApproval(
            makeFacts({
              operation,
              scope: "skill",
              scopeId: SKILL_ID,
              setting,
              itemId: SKILL_ID,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidence,
            }),
          );
          assertDecisionShape(crossScopeResult, `cross-scope/${label}`);
          assert.equal(crossScopeResult.outcome, "approval-required", label);
          assert.equal(crossScopeResult.requiresHumanApproval, true, label);
        }
      }

      // Named tool record inside the same belt with its own subset.
      for (const state of BELT_MEMBER_STATES) {
        const toolItemId = state.isNewItem ? OTHER_TOOL_ID : TOOL_ID;
        for (const operation of OPERATIONS) {
          const toolEvidence = makeEvidence({
            scope: "belt",
            scopeId: BELT_ID,
            setting,
            operations: individualSubset,
            itemId: TOOL_ID,
            approvedVersion: "v1",
          });
          const label = `tool/${setting}/${state.label}/${operation}/tool=[${individualSubset.join(",")}]/belt=[${complement.join(",")}]`;

          const toolResult = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: toolItemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: toolEvidence,
            }),
          );
          const toolBase = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: toolItemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: makeEvidence({
                scope: "belt",
                scopeId: BELT_ID,
                setting,
                operations: baselineOperations(
                  individualSubset,
                  operation,
                  setting,
                ),
                itemId: TOOL_ID,
                approvedVersion: "v1",
              }),
            }),
          );
          assertDecisionShape(toolResult, label);
          assert.deepStrictEqual(toolResult, toolBase, label);

          // Shared belt evidence tied to SKILL_ID never grants non-search operations for a named tool.
          const skillGrantOnTool = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: toolItemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: state.scan,
              evidence: beltEvidence,
            }),
          );
          assertDecisionShape(skillGrantOnTool, `belt-on-tool/${label}`);
          if (operation === "search") {
            const expectedSearch = complement.includes("search")
              ? "allowed"
              : "approval-required";
            assert.equal(skillGrantOnTool.outcome, expectedSearch, label);
            assert.equal(
              skillGrantOnTool.requiresHumanApproval,
              expectedSearch !== "allowed",
              label,
            );
          } else {
            assert.equal(skillGrantOnTool.outcome, "approval-required", label);
            assert.equal(skillGrantOnTool.requiresHumanApproval, true, label);
          }
        }
      }
    }
  }

  // never-ask is unavailable for an individual skill across all subsets and operations.
  for (const subset of SUBSETS) {
    for (const operation of OPERATIONS) {
      const result = decideApproval(
        makeFacts({
          operation,
          scope: "skill",
          scopeId: SKILL_ID,
          setting: "never-ask",
          itemId: SKILL_ID,
          currentVersion: "v1",
          isNewItem: false,
          scan: "passed",
          evidence: makeEvidence({
            scope: "skill",
            scopeId: SKILL_ID,
            setting: "never-ask",
            operations: subset,
            itemId: SKILL_ID,
            approvedVersion: "v1",
          }),
        }),
      );
      assertDecisionShape(result, `skill-never-ask/${operation}`);
      assert.equal(result.outcome, "unverified");
      assert.equal(result.requiresHumanApproval, true);
    }
  }
});

test("failed scans, missing scans, and invalid or missing evidence behave consistently across all subsets", () => {
  for (const setting of SETTINGS) {
    for (const state of BELT_MEMBER_STATES) {
      for (const subset of SUBSETS) {
        const evidence = beltEvidenceForState(setting, state, subset);
        for (const operation of OPERATIONS) {
          const label = `${setting}/${state.label}/${operation}/[${subset.join(",")}]`;

          // Failed scan: pauses download/load; search/unload follow their own rules.
          const failedScan = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: "failed",
              evidence,
            }),
          );
          assertDecisionShape(failedScan, `failed-scan/${label}`);
          if (operation === "download" || operation === "load") {
            assert.equal(failedScan.outcome, "paused", `failed-scan/${label}`);
            assert.equal(
              failedScan.requiresHumanApproval,
              true,
              `failed-scan/${label}`,
            );
            assert.equal(
              failedScan.reason,
              "The security scan failed; the item is paused.",
              `failed-scan/${label}`,
            );
          } else {
            const itemMatches =
              operation === "search" ||
              setting === "never-ask" ||
              !state.isNewItem;
            const expected =
              subset.includes(operation) && itemMatches
                ? "allowed"
                : "approval-required";
            assert.equal(failedScan.outcome, expected, `failed-scan/${label}`);
            assert.equal(
              failedScan.requiresHumanApproval,
              expected !== "allowed",
              `failed-scan/${label}`,
            );
          }

          // Missing scan: load is unverified; download precedes scanning; search/unload ignore scan.
          const missingScan = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: "missing",
              evidence,
            }),
          );
          assertDecisionShape(missingScan, `missing-scan/${label}`);
          if (operation === "load") {
            assert.equal(
              missingScan.outcome,
              "unverified",
              `missing-scan/${label}`,
            );
            assert.equal(
              missingScan.requiresHumanApproval,
              true,
              `missing-scan/${label}`,
            );
            assert.equal(
              missingScan.reason,
              "Scan evidence is missing, ambiguous, or invalid.",
              `missing-scan/${label}`,
            );
          } else {
            const baseline = decideApproval(
              makeFacts({
                operation,
                scope: "belt",
                scopeId: BELT_ID,
                setting,
                itemId: state.itemId,
                currentVersion: state.currentVersion,
                isNewItem: state.isNewItem,
                scan: "missing",
                evidence: beltEvidenceForState(
                  setting,
                  state,
                  baselineOperations(subset, operation, setting),
                ),
              }),
            );
            assert.deepStrictEqual(
              missingScan,
              baseline,
              `missing-scan/${label}`,
            );
          }

          // Invalid evidence flag never grants consent for any subset.
          const invalidEvidence = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: "passed",
              evidence: makeEvidence({
                valid: false,
                scope: "belt",
                scopeId: BELT_ID,
                setting,
                operations: subset,
                ...(setting === "never-ask"
                  ? {}
                  : { itemId: SKILL_ID, approvedVersion: "v1" }),
              }),
            }),
          );
          assertDecisionShape(invalidEvidence, `invalid-evidence/${label}`);
          assert.equal(
            invalidEvidence.outcome,
            "approval-required",
            `invalid-evidence/${label}`,
          );
          assert.equal(
            invalidEvidence.requiresHumanApproval,
            true,
            `invalid-evidence/${label}`,
          );
          assert.equal(
            invalidEvidence.reason,
            "No valid approval evidence matches this operation and scope.",
            `invalid-evidence/${label}`,
          );

          // Unknown operation mixed into evidence invalidates the entire record.
          const unknownOpEvidence = decideApproval(
            makeFacts({
              operation,
              scope: "belt",
              scopeId: BELT_ID,
              setting,
              itemId: state.itemId,
              currentVersion: state.currentVersion,
              isNewItem: state.isNewItem,
              scan: "passed",
              evidence: makeEvidence({
                valid: true,
                scope: "belt",
                scopeId: BELT_ID,
                setting,
                operations: [...subset, "unknown"],
                ...(setting === "never-ask"
                  ? {}
                  : { itemId: SKILL_ID, approvedVersion: "v1" }),
              }),
            }),
          );
          assertDecisionShape(unknownOpEvidence, `unknown-op/${label}`);
          assert.equal(
            unknownOpEvidence.outcome,
            "approval-required",
            `unknown-op/${label}`,
          );
          assert.equal(
            unknownOpEvidence.requiresHumanApproval,
            true,
            `unknown-op/${label}`,
          );
        }
      }
    }
  }
});

test("search follows its own rules across scopes, settings, and absent item or scan fields", () => {
  const scopes = Object.freeze([
    "skill",
    "belt",
    "provider",
    "source",
    "organization",
  ]);
  for (const scope of scopes) {
    const scopeId = scope === "skill" ? SKILL_ID : `${scope}:alpha`;
    for (const setting of SETTINGS) {
      for (const subset of SUBSETS) {
        const label = `search/${scope}/${setting}/[${subset.join(",")}]`;
        const evidence = makeEvidence({
          scope,
          scopeId,
          setting,
          operations: subset,
          itemId: "skill:unrelated",
          approvedVersion: undefined,
        });
        const actual = decideApproval(
          makeFacts({
            operation: "search",
            scope,
            scopeId,
            setting,
            itemId: undefined,
            currentVersion: "",
            isNewItem: undefined,
            scan: "failed",
            evidence,
          }),
        );
        assertDecisionShape(actual, label);

        if (scope === "skill" && setting === "never-ask") {
          assert.equal(actual.outcome, "unverified", label);
          assert.equal(actual.requiresHumanApproval, true, label);
          continue;
        }

        const single = decideApproval(
          makeFacts({
            operation: "search",
            scope,
            scopeId,
            setting,
            evidence: makeEvidence({
              scope,
              scopeId,
              setting,
              operations: subset.includes("search") ? ["search"] : [],
            }),
          }),
        );
        assert.deepStrictEqual(actual, single, label);
        const expectedOutcome = subset.includes("search")
          ? "allowed"
          : "approval-required";
        assert.equal(actual.outcome, expectedOutcome, label);
        assert.equal(
          actual.requiresHumanApproval,
          expectedOutcome !== "allowed",
          label,
        );
      }

      // Blank scopeId is always unverified for search.
      const blankScope = decideApproval(
        makeFacts({
          operation: "search",
          scope,
          scopeId: "   ",
          setting,
          evidence: makeEvidence({
            scope,
            scopeId: "   ",
            setting,
            operations: OPERATIONS,
          }),
        }),
      );
      assertDecisionShape(blankScope, `search-blank-scope/${scope}/${setting}`);
      assert.equal(blankScope.outcome, "unverified");
      assert.equal(blankScope.requiresHumanApproval, true);
    }
  }
});
