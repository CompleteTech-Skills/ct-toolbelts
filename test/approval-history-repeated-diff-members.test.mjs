import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalQuestionReturnHistory } from "../packages/core/src/approval-question-return-history.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:repeated-diff-members";
const REPO = "github.com/acme/skills";
const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "1123456789abcdef0123456789abcdef01234567";
const F1 = `sha256:${"a".repeat(64)}`;
const F2 = `sha256:${"b".repeat(64)}`;

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const child of Object.values(value)) {
    deepFreeze(child);
  }
  return Object.freeze(value);
}

function makeRevision({
  operation = "load",
  scope = SCOPE,
  scopeId = SCOPE_ID,
  skills = [],
  tools = [],
  pausedSkills = [],
}) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    columns[setting] = {
      evidence: {
        valid: true,
        scope,
        scopeId,
        setting,
        operations: [operation],
        ...(setting === "never-ask"
          ? {
              observedVersions: [
                ...skills.map(({ path, commit, approved = V1 }) => ({
                  itemId: `${REPO}/${path}`,
                  version: approved ?? commit,
                })),
                ...tools.map(
                  ({ server, name, fingerprint, approved = F1 }) => ({
                    itemId: `${server}/${name}`,
                    version: approved ?? fingerprint,
                  }),
                ),
              ],
            }
          : {}),
      },
      skillFacts: skills.map(
        ({ path, commit, approved = V1, isNewItem = false }) => ({
          repo: REPO,
          path,
          commit,
          isNewItem,
          scan: pausedSkills.includes(path) ? "failed" : "passed",
          evidence: {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
            itemId: `${REPO}/${path}`,
            approvedVersion: approved,
          },
        }),
      ),
      toolFacts: tools.map(
        ({ server, name, fingerprint, approved = F1, isNewItem = false }) => ({
          server,
          name,
          fingerprint,
          isNewItem,
          scan: "passed",
          evidence: {
            valid: true,
            scope,
            scopeId,
            setting,
            operations: [operation],
            itemId: `${server}/${name}`,
            approvedVersion: approved,
          },
        }),
      ),
    };
  }

  return compareApprovalVersionTransitions({
    belt: {
      items: [
        ...skills.map(({ path, name = path, commit }) => ({
          kind: "skill",
          repo: REPO,
          path,
          name,
          commit,
        })),
        ...tools.map(({ server, name, fingerprint }) => ({
          kind: "tool",
          server,
          tools: [{ name, fingerprint }],
        })),
      ],
    },
    operation,
    scope,
    scopeId,
    columns,
  });
}

function diffRevisions(before, after) {
  return compareApprovalRevisionQuestions({ before, after });
}

function findRow(diff, itemId) {
  const row = diff.rows.find((entry) => entry.itemId === itemId);
  assert.ok(row, `expected row for ${itemId}`);
  return row;
}

function findMember(history, itemId) {
  const member = history.members.find((entry) => entry.itemId === itemId);
  assert.ok(member, `expected member for ${itemId}`);
  return member;
}

function withConflictingDuplicateRows({
  baseDiff,
  rowKey,
  firstCopy,
  secondCopy,
}) {
  const others = baseDiff.rows.filter((row) => row.rowKey !== rowKey);
  return {
    ...baseDiff,
    rows: [...others, firstCopy, secondCopy],
  };
}

test("repeated rowKey with conflicting outcomes is ambiguous in both orders across all three settings", () => {
  const targetPath = "skills/target";
  const targetId = `${REPO}/${targetPath}`;
  const unrelatedPath = "skills/unrelated";
  const unrelatedId = `${REPO}/${unrelatedPath}`;
  const pausedPath = "skills/paused";
  const pausedId = `${REPO}/${pausedPath}`;
  const dupPath = "skills/existing-dup";
  const dupId = `${REPO}/${dupPath}`;

  // Step 0: target disappears (V2 -> V1); unrelated & tools stay questioned; paused stays paused.
  const rev0 = makeRevision({
    skills: [
      { path: targetPath, commit: V2 },
      { path: unrelatedPath, commit: V2 },
      { path: pausedPath, commit: V2, approved: V2 },
      { path: dupPath, commit: V1 },
    ],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
    pausedSkills: [pausedPath],
  });
  const rev1 = makeRevision({
    skills: [
      { path: targetPath, commit: V1 },
      { path: unrelatedPath, commit: V2 },
      { path: pausedPath, commit: V2, approved: V2 },
      { path: dupPath, commit: V1 },
    ],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
    pausedSkills: [pausedPath],
  });

  // rev1WithDup introduces an existing unresolved ambiguous-identity entry for dupPath.
  const rev1WithDup = makeRevision({
    skills: [
      { path: targetPath, commit: V1 },
      { path: unrelatedPath, commit: V2 },
      { path: pausedPath, commit: V2, approved: V2 },
      { path: dupPath, name: "dup-a", commit: V1 },
      { path: dupPath, name: "dup-b", commit: V2 },
    ],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
    pausedSkills: [pausedPath],
  });

  // rev2 returns target back to V2 (clean following pair: rev2 -> rev3 keeps target questioned).
  const rev2 = makeRevision({
    skills: [
      { path: targetPath, commit: V2 },
      { path: unrelatedPath, commit: V2 },
      { path: pausedPath, commit: V2, approved: V2 },
      { path: dupPath, commit: V1 },
    ],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
    pausedSkills: [pausedPath],
  });
  const rev3 = makeRevision({
    skills: [
      { path: targetPath, commit: V2 },
      { path: unrelatedPath, commit: V2 },
      { path: pausedPath, commit: V2, approved: V2 },
      { path: dupPath, commit: V1 },
    ],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
    pausedSkills: [pausedPath],
  });

  // Build authentic diffs from compareApprovalRevisionQuestions.
  const step0 = diffRevisions(rev0, rev1);
  const step1Base = diffRevisions(rev1WithDup, rev2);
  const step2 = diffRevisions(rev2, rev3);

  // Two conflicting rows for target from real diffs:
  // - disappearedRow: target V2 -> V1 (disappeared)
  // - stayedRow: target V2 -> V2 (stayed-question)
  const disappearedRow = findRow(step0, targetId);
  const stayedRow = findRow(step2, targetId);
  assert.equal(disappearedRow.settings["one-time"].transition, "disappeared");
  assert.equal(stayedRow.settings["one-time"].transition, "stayed-question");
  assert.equal(disappearedRow.rowKey, stayedRow.rowKey);

  // Existing unresolved entry is already present in step1Base.
  assert.ok(
    step1Base.unresolved.some(
      (entry) =>
        entry.itemId === dupId && entry.reason === "ambiguous-identity",
    ),
  );

  // Run in both orders: [disappeared, stayed] and [stayed, disappeared].
  const step1DisappearedFirst = withConflictingDuplicateRows({
    baseDiff: step1Base,
    rowKey: disappearedRow.rowKey,
    firstCopy: disappearedRow,
    secondCopy: stayedRow,
  });
  const step1StayedFirst = withConflictingDuplicateRows({
    baseDiff: step1Base,
    rowKey: disappearedRow.rowKey,
    firstCopy: stayedRow,
    secondCopy: disappearedRow,
  });

  const inputA = deepFreeze({ diffs: [step0, step1DisappearedFirst, step2] });
  const inputB = deepFreeze({ diffs: [step0, step1StayedFirst, step2] });
  const snapshotA = structuredClone(inputA);
  const snapshotB = structuredClone(inputB);

  const historyA = buildApprovalQuestionReturnHistory(inputA);
  const historyB = buildApprovalQuestionReturnHistory(inputB);

  // Inputs remain immutable and unchanged.
  assert.deepEqual(inputA, snapshotA);
  assert.deepEqual(inputB, snapshotB);

  // Both orders produce identical results.
  assert.deepEqual(historyA, historyB);

  for (const history of [historyA, historyB]) {
    assert.equal(history.stepCount, 3);
    assert.equal(history.summary.anyAmbiguous, true);
    assert.equal(history.summary.anyReturnedAfterRemoval, false);
    assert.equal(history.summary.anyUninterruptedQuestion, true);
    assert.equal(history.summary.anyPausedOutcome, true);

    // Existing unresolved entry is preserved, and repeated target row is recorded as ambiguous.
    assert.ok(
      history.unresolvedSteps.some(
        (entry) =>
          entry.stepIndex === 1 &&
          entry.itemId === dupId &&
          entry.reason === "ambiguous-identity",
      ),
    );
    const targetUnresolved = history.unresolvedSteps.find(
      (entry) =>
        entry.stepIndex === 1 &&
        entry.rowKey === disappearedRow.rowKey &&
        entry.reason === "ambiguous-identity",
    );
    assert.ok(targetUnresolved);
    assert.equal(targetUnresolved.itemId, targetId);
    assert.equal(targetUnresolved.beforeCount, 2);
    assert.equal(targetUnresolved.afterCount, 2);

    const target = findMember(history, targetId);
    const unrelated = findMember(history, unrelatedId);
    const paused = findMember(history, pausedId);
    const toolA = findMember(history, "srv-a/check_links");
    const toolB = findMember(history, "srv-b/check_links");

    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const targetSetting = target.settings[setting];
      assert.equal(targetSetting.classification, "ambiguous");
      assert.equal(targetSetting.hasAmbiguousStep, true);
      assert.equal(targetSetting.uninterruptedQuestion, false);
      assert.equal(targetSetting.returnedAfterRemoval, false);
      assert.deepEqual(targetSetting.returnEvents, []);

      // Step 1 is strictly ambiguous with no surviving row fields.
      const gapStep = targetSetting.steps[1];
      assert.equal(gapStep.stepIndex, 1);
      assert.equal(gapStep.status, "ambiguous");
      assert.equal(gapStep.cause, "ambiguous-identity");
      assert.equal(gapStep.membershipChange, null);
      assert.equal(gapStep.beforeVersion, null);
      assert.equal(gapStep.afterVersion, null);
      assert.equal(gapStep.beforeAvailable, false);
      assert.equal(gapStep.afterAvailable, false);
      assert.equal(gapStep.questionBefore, null);
      assert.equal(gapStep.questionAfter, null);
      assert.equal(gapStep.beforeOutcome, null);
      assert.equal(gapStep.afterOutcome, null);
      assert.equal(gapStep.beforeReason, null);
      assert.equal(gapStep.afterReason, null);
      assert.equal(gapStep.hasPausedOutcome, false);

      // Step 2 stays clean from the following pair.
      assert.equal(
        targetSetting.steps[2].status,
        setting === "one-time" ? "stayed-question" : "stayed-clear",
      );

      if (setting === "one-time") {
        // Disappeared at step 0, ambiguous at step 1, stayed-question at step 2 -> blocked return.
        assert.equal(targetSetting.blockedReturnByAmbiguous, true);
        assert.ok(
          history.bySetting[setting].blockedReturnByAmbiguous.includes(
            target.rowKey,
          ),
        );
      } else {
        // Under one-time-plus-updates and never-ask, target never disappeared at step 0.
        assert.equal(targetSetting.blockedReturnByAmbiguous, false);
      }

      const settingSummary = history.bySetting[setting];
      assert.ok(settingSummary.ambiguous.includes(target.rowKey));
      assert.ok(settingSummary.counts.ambiguous >= 1);
      assert.ok(settingSummary.pausedMembers.includes(paused.rowKey));
      assert.equal(settingSummary.anyPausedOutcome, true);

      // Unrelated skill and identically named tools remain completely unaffected.
      const expectedUnrelatedClassification =
        setting === "one-time" ? "uninterrupted-question" : "never-question";
      assert.equal(
        unrelated.settings[setting].classification,
        expectedUnrelatedClassification,
      );
      assert.equal(unrelated.settings[setting].hasAmbiguousStep, false);
      assert.equal(
        toolA.settings[setting].classification,
        expectedUnrelatedClassification,
      );
      assert.equal(
        toolB.settings[setting].classification,
        expectedUnrelatedClassification,
      );
      assert.equal(paused.settings[setting].everPaused, true);
      assert.deepEqual(paused.settings[setting].pausedStepIndices, [0, 1, 2]);
      assert.equal(paused.settings[setting].hasAmbiguousStep, false);
    }
  }
});

test("repeated tool row only marks that server's tool ambiguous, not same-named tool on another server", () => {
  const rev0 = makeRevision({
    skills: [{ path: "skills/solo", commit: V2 }],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
  });
  const rev1 = makeRevision({
    skills: [{ path: "skills/solo", commit: V2 }],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F1 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
  });
  const rev2 = makeRevision({
    skills: [{ path: "skills/solo", commit: V2 }],
    tools: [
      { server: "srv-a", name: "check_links", fingerprint: F2 },
      { server: "srv-b", name: "check_links", fingerprint: F2 },
    ],
  });

  const step0 = diffRevisions(rev0, rev1);
  const step1 = diffRevisions(rev1, rev2);

  const srvADisappeared = findRow(step0, "srv-a/check_links");
  const srvAStayed = {
    ...findRow(step1, "srv-a/check_links"),
    beforeVersion: F2,
    afterVersion: F2,
    membershipChange: "unchanged",
    settings: Object.fromEntries(
      APPROVAL_TRANSITION_SETTINGS.map((setting) => [
        setting,
        {
          ...findRow(step0, "srv-b/check_links").settings[setting],
        },
      ]),
    ),
  };

  // Repeat srv-a row three times to ensure a third copy cannot overwrite back into rowMap.
  const step0Repeated = {
    ...step0,
    rows: [
      ...step0.rows.filter((row) => row.rowKey !== srvADisappeared.rowKey),
      srvADisappeared,
      srvAStayed,
      srvADisappeared,
    ],
  };

  const history = buildApprovalQuestionReturnHistory({
    diffs: [step0Repeated, step1],
  });

  const toolA = findMember(history, "srv-a/check_links");
  const toolB = findMember(history, "srv-b/check_links");
  const solo = findMember(history, "github.com/acme/skills/skills/solo");

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    assert.equal(toolA.settings[setting].classification, "ambiguous");
    assert.equal(toolA.settings[setting].steps[0].status, "ambiguous");
    assert.equal(toolA.settings[setting].returnedAfterRemoval, false);

    const expectedUnaffected =
      setting === "one-time" ? "uninterrupted-question" : "never-question";
    assert.equal(toolB.settings[setting].classification, expectedUnaffected);
    assert.equal(toolB.settings[setting].hasAmbiguousStep, false);
    assert.equal(solo.settings[setting].classification, expectedUnaffected);
    assert.equal(solo.settings[setting].hasAmbiguousStep, false);
  }
});

test("preserves original operation and scope checks when repeated rows are present", () => {
  const rev0 = makeRevision({
    operation: "load",
    skills: [{ path: "skills/a", commit: V2 }],
  });
  const rev1 = makeRevision({
    operation: "load",
    skills: [{ path: "skills/a", commit: V1 }],
  });
  const download0 = makeRevision({
    operation: "download",
    skills: [{ path: "skills/a", commit: V2 }],
  });
  const download1 = makeRevision({
    operation: "download",
    skills: [{ path: "skills/a", commit: V1 }],
  });
  const otherScope0 = makeRevision({
    operation: "load",
    scope: "provider",
    scopeId: "provider:acme",
    skills: [{ path: "skills/a", commit: V2 }],
  });
  const otherScope1 = makeRevision({
    operation: "load",
    scope: "provider",
    scopeId: "provider:acme",
    skills: [{ path: "skills/a", commit: V1 }],
  });
  const otherScopeId0 = makeRevision({
    operation: "load",
    scope: "belt",
    scopeId: "belt:other",
    skills: [{ path: "skills/a", commit: V2 }],
  });
  const otherScopeId1 = makeRevision({
    operation: "load",
    scope: "belt",
    scopeId: "belt:other",
    skills: [{ path: "skills/a", commit: V1 }],
  });

  const loadDiff = diffRevisions(rev0, rev1);
  const row = findRow(loadDiff, `${REPO}/skills/a`);
  const repeatedLoadDiff = {
    ...loadDiff,
    rows: [row, row],
  };

  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({
        diffs: [repeatedLoadDiff, diffRevisions(download0, download1)],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({
        diffs: [repeatedLoadDiff, diffRevisions(otherScope0, otherScope1)],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({
        diffs: [repeatedLoadDiff, diffRevisions(otherScopeId0, otherScopeId1)],
      }),
    RangeError,
  );
});
