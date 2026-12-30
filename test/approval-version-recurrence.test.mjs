import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_OTHER = "c".repeat(40);

const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;
const FP_OTHER = `sha256:${"3".repeat(64)}`;

const SCOPE_ID = "belt:recurrence-fixture";
const SKILL_REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/primary-skill";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const OTHER_SKILL_PATH = "skills/other-skill";
const OTHER_SKILL_ID = `${SKILL_REPO}/${OTHER_SKILL_PATH}`;

const TOOL_SERVER = "sample-tools";
const TOOL_NAME = "primary_tool";
const TOOL_ID = `${TOOL_SERVER}/${TOOL_NAME}`;
const OTHER_TOOL_NAME = "other_tool";
const OTHER_TOOL_ID = `${TOOL_SERVER}/${OTHER_TOOL_NAME}`;

function snapshot(decision) {
  return deepFreeze({
    outcome: decision.outcome,
    requiresHumanApproval: decision.requiresHumanApproval,
    reason: decision.reason,
  });
}

function makeEvidence({
  scope = "belt",
  scopeId = SCOPE_ID,
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
}) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function makeBelt({ skillCommit, toolFingerprint }) {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "primary-skill",
        repo: SKILL_REPO,
        path: SKILL_PATH,
        commit: skillCommit,
      },
      {
        kind: "skill",
        name: "other-skill",
        repo: SKILL_REPO,
        path: OTHER_SKILL_PATH,
        commit: COMMIT_OTHER,
      },
      {
        kind: "tool",
        server: TOOL_SERVER,
        package: "npm:@example-org/sample-tools@1.0.0",
        tools: [
          {
            name: TOOL_NAME,
            fingerprint: toolFingerprint,
          },
          {
            name: OTHER_TOOL_NAME,
            fingerprint: FP_OTHER,
          },
        ],
      },
    ],
  });
}

function expectedForSetting(setting, matchesBaseline) {
  if (matchesBaseline) {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  if (setting === "one-time") {
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  return { outcome: "soft-warning", requiresHumanApproval: false };
}

test("decideApproval walks skill commits and tool fingerprints through A, B, A with baseline A then baseline B", () => {
  const cases = [
    {
      label: "skill-commit",
      itemId: SKILL_ID,
      versionA: COMMIT_A,
      versionB: COMMIT_B,
      buildItem: (previous, current) => ({
        kind: "skill",
        name: "primary-skill",
        repository: SKILL_REPO,
        previousCommit: previous,
        currentCommit: current,
      }),
    },
    {
      label: "tool-fingerprint",
      itemId: TOOL_ID,
      versionA: FP_A,
      versionB: FP_B,
      buildItem: (previous, current) => ({
        kind: "tool",
        name: TOOL_NAME,
        server: TOOL_SERVER,
        previousFingerprint: previous,
        currentFingerprint: current,
      }),
    },
  ];

  const settings = ["one-time", "one-time-plus-updates", "never-ask"];
  const recordedCalls = [];

  for (const itemCase of cases) {
    for (const setting of settings) {
      for (const baselineKey of ["A", "B"]) {
        const baselineVersion =
          baselineKey === "A" ? itemCase.versionA : itemCase.versionB;
        const otherVersion =
          baselineKey === "A" ? itemCase.versionB : itemCase.versionA;
        const evidence =
          setting === "never-ask"
            ? makeEvidence({
                setting,
                operations: ["download", "load"],
                observedVersions: [
                  { itemId: itemCase.itemId, version: baselineVersion },
                ],
              })
            : makeEvidence({
                setting,
                operations: ["download", "load"],
                itemId: itemCase.itemId,
                approvedVersion: baselineVersion,
              });

        const walk = [
          { step: "first-A", version: itemCase.versionA },
          { step: "change-B", version: itemCase.versionB },
          { step: "return-A", version: itemCase.versionA },
        ];

        for (const entry of walk) {
          const facts = deepFreeze({
            operation: "load",
            scope: "belt",
            scopeId: SCOPE_ID,
            setting,
            itemId: itemCase.itemId,
            currentVersion: entry.version,
            isNewItem: false,
            scan: "passed",
            evidence,
          });
          const result = decideApproval(facts);
          const expected = expectedForSetting(
            setting,
            entry.version === baselineVersion,
          );
          const label = `${itemCase.label}/${setting}/baseline-${baselineKey}/${entry.step}`;

          assert.equal(Object.isFrozen(result), true, label);
          assert.equal(result.outcome, expected.outcome, label);
          assert.equal(
            result.requiresHumanApproval,
            expected.requiresHumanApproval,
            label,
          );
          assert.ok(result.reason.length > 0, label);

          // Observing a warning never replaces evidence; notices only exist for soft-warning.
          const notice = createUpdateNotice(
            result,
            deepFreeze(itemCase.buildItem(baselineVersion, entry.version)),
          );
          if (expected.outcome === "soft-warning") {
            assert.notEqual(notice, null, `${label} notice`);
            assert.equal(notice.previousVersion, baselineVersion, label);
            assert.equal(notice.currentVersion, entry.version, label);
            assert.equal(entry.version, otherVersion, label);
          } else {
            assert.equal(notice, null, `${label} no notice`);
          }

          recordedCalls.push({ label, facts, expected: snapshot(result) });
        }
      }
    }
  }

  // Replaying every frozen call in reverse order proves no decision mutated state.
  for (let i = recordedCalls.length - 1; i >= 0; i -= 1) {
    const call = recordedCalls[i];
    const replayed = decideApproval(call.facts);
    assert.deepStrictEqual(snapshot(replayed), call.expected, call.label);
  }
});

test("decideNamedTools walks fingerprints through A, B, A while unrelated tool retains its outcome", () => {
  const settings = ["one-time", "one-time-plus-updates", "never-ask"];
  const recorded = [];

  for (const setting of settings) {
    for (const baselineKey of ["A", "B"]) {
      const baselineFp = baselineKey === "A" ? FP_A : FP_B;
      const primaryEvidence =
        setting === "never-ask"
          ? makeEvidence({
              setting,
              operations: ["load"],
              observedVersions: [
                { itemId: TOOL_ID, version: baselineFp },
                { itemId: OTHER_TOOL_ID, version: FP_OTHER },
              ],
            })
          : makeEvidence({
              setting,
              operations: ["load"],
              itemId: TOOL_ID,
              approvedVersion: baselineFp,
            });
      const unrelatedEvidence =
        setting === "never-ask"
          ? primaryEvidence
          : makeEvidence({
              setting,
              operations: ["load"],
              itemId: OTHER_TOOL_ID,
              approvedVersion: FP_OTHER,
            });

      const walk = [
        { step: "first-A", fp: FP_A },
        { step: "change-B", fp: FP_B },
        { step: "return-A", fp: FP_A },
      ];

      for (const entry of walk) {
        const input = deepFreeze({
          belt: makeBelt({
            skillCommit: COMMIT_A,
            toolFingerprint: entry.fp,
          }),
          operation: "load",
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          toolFacts: [
            {
              server: TOOL_SERVER,
              name: TOOL_NAME,
              isNewItem: false,
              scan: "passed",
              evidence: primaryEvidence,
            },
            {
              server: TOOL_SERVER,
              name: OTHER_TOOL_NAME,
              isNewItem: false,
              scan: "passed",
              evidence: unrelatedEvidence,
            },
          ],
        });

        const decisions = decideNamedTools(input);
        const label = `named-tools/${setting}/baseline-${baselineKey}/${entry.step}`;
        assert.equal(Object.isFrozen(decisions), true, label);
        assert.equal(decisions.length, 2, label);

        const [primary, other] = decisions;
        const expectedPrimary = expectedForSetting(
          setting,
          entry.fp === baselineFp,
        );
        assert.equal(Object.isFrozen(primary), true, label);
        assert.equal(primary.itemId, TOOL_ID, label);
        assert.equal(primary.fingerprint, entry.fp, label);
        assert.equal(primary.outcome, expectedPrimary.outcome, label);
        assert.equal(
          primary.requiresHumanApproval,
          expectedPrimary.requiresHumanApproval,
          label,
        );

        assert.equal(Object.isFrozen(other), true, label);
        assert.equal(other.itemId, OTHER_TOOL_ID, label);
        assert.equal(other.fingerprint, FP_OTHER, label);
        assert.equal(other.outcome, "allowed", `${label} unrelated tool`);
        assert.equal(other.requiresHumanApproval, false, label);

        recorded.push({
          label,
          input,
          expected: [snapshot(primary), snapshot(other)],
        });
      }
    }
  }

  for (const call of recorded) {
    const replayed = decideNamedTools(call.input);
    assert.deepStrictEqual(replayed.map(snapshot), call.expected, call.label);
  }
});

test("decideMixedBelt walks skills and named tools through A, B, A while unrelated items retain outcomes", () => {
  const settings = ["one-time", "one-time-plus-updates", "never-ask"];
  const recorded = [];

  for (const setting of settings) {
    for (const baselineKey of ["A", "B"]) {
      const baselineCommit = baselineKey === "A" ? COMMIT_A : COMMIT_B;
      const baselineFp = baselineKey === "A" ? FP_A : FP_B;

      const scopeEvidence =
        setting === "never-ask"
          ? makeEvidence({
              setting,
              operations: ["load"],
              observedVersions: [
                { itemId: SKILL_ID, version: baselineCommit },
                { itemId: OTHER_SKILL_ID, version: COMMIT_OTHER },
                { itemId: TOOL_ID, version: baselineFp },
                { itemId: OTHER_TOOL_ID, version: FP_OTHER },
              ],
            })
          : undefined;

      const walk = [
        { step: "first-A", commit: COMMIT_A, fp: FP_A },
        { step: "change-B", commit: COMMIT_B, fp: FP_B },
        { step: "return-A", commit: COMMIT_A, fp: FP_A },
      ];

      for (const entry of walk) {
        const input = deepFreeze({
          belt: makeBelt({
            skillCommit: entry.commit,
            toolFingerprint: entry.fp,
          }),
          operation: "load",
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          ...(scopeEvidence === undefined ? {} : { evidence: scopeEvidence }),
          skillFacts: [
            {
              repo: SKILL_REPO,
              path: SKILL_PATH,
              commit: entry.commit,
              isNewItem: false,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      setting,
                      operations: ["load"],
                      itemId: SKILL_ID,
                      approvedVersion: baselineCommit,
                    }),
                  }),
            },
            {
              repo: SKILL_REPO,
              path: OTHER_SKILL_PATH,
              commit: COMMIT_OTHER,
              isNewItem: false,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      setting,
                      operations: ["load"],
                      itemId: OTHER_SKILL_ID,
                      approvedVersion: COMMIT_OTHER,
                    }),
                  }),
            },
          ],
          toolFacts: [
            {
              server: TOOL_SERVER,
              name: TOOL_NAME,
              fingerprint: entry.fp,
              isNewItem: false,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      setting,
                      operations: ["load"],
                      itemId: TOOL_ID,
                      approvedVersion: baselineFp,
                    }),
                  }),
            },
            {
              server: TOOL_SERVER,
              name: OTHER_TOOL_NAME,
              fingerprint: FP_OTHER,
              isNewItem: false,
              scan: "passed",
              ...(setting === "never-ask"
                ? {}
                : {
                    evidence: makeEvidence({
                      setting,
                      operations: ["load"],
                      itemId: OTHER_TOOL_ID,
                      approvedVersion: FP_OTHER,
                    }),
                  }),
            },
          ],
        });

        const decisions = decideMixedBelt(input);
        const label = `mixed-belt/${setting}/baseline-${baselineKey}/${entry.step}`;
        assert.equal(Object.isFrozen(decisions), true, label);
        assert.equal(decisions.length, 4, label);

        const [primarySkill, otherSkill, primaryTool, otherTool] = decisions;
        const expectedSkill = expectedForSetting(
          setting,
          entry.commit === baselineCommit,
        );
        const expectedTool = expectedForSetting(
          setting,
          entry.fp === baselineFp,
        );

        assert.equal(primarySkill.outcome, expectedSkill.outcome, label);
        assert.equal(
          primarySkill.requiresHumanApproval,
          expectedSkill.requiresHumanApproval,
          label,
        );
        assert.equal(primaryTool.outcome, expectedTool.outcome, label);
        assert.equal(
          primaryTool.requiresHumanApproval,
          expectedTool.requiresHumanApproval,
          label,
        );
        assert.equal(otherSkill.outcome, "allowed", `${label} other skill`);
        assert.equal(otherTool.outcome, "allowed", `${label} other tool`);

        recorded.push({
          label,
          input,
          expected: decisions.map(snapshot),
        });
      }
    }
  }

  for (let i = recorded.length - 1; i >= 0; i -= 1) {
    const call = recorded[i];
    const replayed = decideMixedBelt(call.input);
    assert.deepStrictEqual(replayed.map(snapshot), call.expected, call.label);
  }
});

test("download and load facts stay independent across version recurrence", () => {
  const downloadOnlyUpdates = makeEvidence({
    setting: "one-time-plus-updates",
    operations: ["download"],
    itemId: SKILL_ID,
    approvedVersion: COMMIT_A,
  });
  const loadOnlyExact = makeEvidence({
    setting: "one-time",
    operations: ["load"],
    itemId: SKILL_ID,
    approvedVersion: COMMIT_B,
  });

  // download at B warns against baseline A, then returns allowed at A.
  const dlB = deepFreeze({
    operation: "download",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId: SKILL_ID,
    currentVersion: COMMIT_B,
    isNewItem: false,
    scan: "missing",
    evidence: downloadOnlyUpdates,
  });
  const dlA = deepFreeze({
    ...dlB,
    currentVersion: COMMIT_A,
  });
  // load with the download-only evidence is refused even at baseline A.
  const loadWithDownloadEvidence = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId: SKILL_ID,
    currentVersion: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: downloadOnlyUpdates,
  });
  // load with missing scan is unverified, unlike download before retrieval.
  const loadMissingScan = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId: SKILL_ID,
    currentVersion: COMMIT_B,
    isNewItem: false,
    scan: "missing",
    evidence: loadOnlyExact,
  });
  const loadAtB = deepFreeze({
    ...loadMissingScan,
    scan: "passed",
  });
  const loadAtA = deepFreeze({
    ...loadAtB,
    currentVersion: COMMIT_A,
  });

  const rDlB = decideApproval(dlB);
  const rDlA = decideApproval(dlA);
  const rLoadWrongOp = decideApproval(loadWithDownloadEvidence);
  const rLoadMissingScan = decideApproval(loadMissingScan);
  const rLoadB = decideApproval(loadAtB);
  const rLoadA = decideApproval(loadAtA);

  assert.equal(rDlB.outcome, "soft-warning");
  assert.equal(rDlA.outcome, "allowed");
  assert.equal(rLoadWrongOp.outcome, "approval-required");
  assert.equal(rLoadMissingScan.outcome, "unverified");
  assert.equal(rLoadB.outcome, "allowed");
  assert.equal(rLoadA.outcome, "approval-required");

  // Re-evaluate earlier download call to confirm load calls did not alter it.
  assert.deepStrictEqual(decideApproval(dlB), rDlB);
  assert.deepStrictEqual(decideApproval(dlA), rDlA);
});

test("missing evidence and failed scans produce required or paused outcomes without affecting unrelated items", () => {
  const settings = ["one-time", "one-time-plus-updates", "never-ask"];

  for (const setting of settings) {
    // Missing approval evidence requires human approval.
    const missingEvidence = deepFreeze({
      operation: "load",
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      itemId: SKILL_ID,
      currentVersion: COMMIT_A,
      isNewItem: false,
      scan: "passed",
    });
    const rMissing = decideApproval(missingEvidence);
    assert.equal(rMissing.outcome, "approval-required", setting);
    assert.equal(rMissing.requiresHumanApproval, true, setting);

    // Failed scan pauses at A, B, and returning to A regardless of setting or baseline.
    for (const version of [COMMIT_A, COMMIT_B, COMMIT_A]) {
      const failed = deepFreeze({
        operation: "load",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        itemId: SKILL_ID,
        currentVersion: version,
        isNewItem: false,
        scan: "failed",
        evidence:
          setting === "never-ask"
            ? makeEvidence({
                setting,
                operations: ["load"],
                observedVersions: [{ itemId: SKILL_ID, version: COMMIT_A }],
              })
            : makeEvidence({
                setting,
                operations: ["load"],
                itemId: SKILL_ID,
                approvedVersion: COMMIT_A,
              }),
      });
      const rFailed = decideApproval(failed);
      assert.equal(rFailed.outcome, "paused", `${setting}/${version}`);
      assert.equal(rFailed.requiresHumanApproval, true, setting);
    }
  }

  // never-ask with missing observedVersions for an existing item is unverified.
  const noObserved = deepFreeze({
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId: SKILL_ID,
    currentVersion: COMMIT_A,
    isNewItem: false,
    scan: "passed",
    evidence: makeEvidence({
      setting: "never-ask",
      operations: ["load"],
    }),
  });
  const rNoObserved = decideApproval(noObserved);
  assert.equal(rNoObserved.outcome, "unverified");
  assert.equal(rNoObserved.requiresHumanApproval, true);

  // In a mixed belt, missing skill facts and failed tool scans stay isolated from unrelated items.
  const mixedInput = deepFreeze({
    belt: makeBelt({
      skillCommit: COMMIT_A,
      toolFingerprint: FP_B,
    }),
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    skillFacts: [
      {
        repo: SKILL_REPO,
        path: OTHER_SKILL_PATH,
        commit: COMMIT_OTHER,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: OTHER_SKILL_ID,
          approvedVersion: COMMIT_OTHER,
        }),
      },
    ],
    toolFacts: [
      {
        server: TOOL_SERVER,
        name: TOOL_NAME,
        fingerprint: FP_B,
        isNewItem: false,
        scan: "failed",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: TOOL_ID,
          approvedVersion: FP_A,
        }),
      },
      {
        server: TOOL_SERVER,
        name: OTHER_TOOL_NAME,
        fingerprint: FP_OTHER,
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: OTHER_TOOL_ID,
          approvedVersion: FP_OTHER,
        }),
      },
    ],
  });

  const mixed = decideMixedBelt(mixedInput);
  assert.equal(mixed.length, 4);
  assert.equal(mixed[0].outcome, "unverified");
  assert.equal(mixed[1].outcome, "allowed");
  assert.equal(mixed[2].outcome, "paused");
  assert.equal(mixed[3].outcome, "allowed");
  assert.deepStrictEqual(decideMixedBelt(mixedInput), mixed);
});
