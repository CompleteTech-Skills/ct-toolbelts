import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalQuestionReturnHistory } from "../packages/core/src/approval-question-return-history.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const SHARED_NAME = "check_links";
const SERVER_A = "server-a";
const SERVER_B = "server-b";
const SKILL_REPO = "github.com/acme/skills";
const SKILL_PATH = `skills/${SHARED_NAME}`;

const TOOL_A_ID = `${SERVER_A}/${SHARED_NAME}`;
const TOOL_B_ID = `${SERVER_B}/${SHARED_NAME}`;
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_V3 = "2123456789abcdef0123456789abcdef01234567";

const FP_1 = `sha256:${"a".repeat(64)}`;
const FP_2 = `sha256:${"b".repeat(64)}`;
const FP_3 = `sha256:${"c".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:operation-interleaving";
const ALL_OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);

function makeEvidence(setting, overrides = {}) {
  return {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [...ALL_OPERATIONS],
    ...overrides,
  };
}

function makeToolMember(
  server,
  version,
  approvedVersion,
  { scan = "passed", isNewItem = false } = {},
) {
  return {
    kind: "tool",
    server,
    name: SHARED_NAME,
    itemId: `${server}/${SHARED_NAME}`,
    version,
    approvedVersion,
    scan,
    isNewItem,
  };
}

function makeSkillMember(
  version,
  approvedVersion,
  { scan = "passed", isNewItem = false } = {},
) {
  return {
    kind: "skill",
    repo: SKILL_REPO,
    path: SKILL_PATH,
    name: SHARED_NAME,
    itemId: SKILL_ID,
    version,
    approvedVersion,
    scan,
    isNewItem,
  };
}

function memberRowKey(member) {
  return member.kind === "skill"
    ? `skill:${member.repo}\0${member.path}`
    : `tool:${member.server}\0${member.name}`;
}

function memberEvidence(member, setting) {
  if (setting === "never-ask") {
    return makeEvidence(setting, {
      observedVersions:
        member.approvedVersion === undefined
          ? []
          : [{ itemId: member.itemId, version: member.approvedVersion }],
    });
  }
  return makeEvidence(setting, {
    itemId: member.itemId,
    ...(member.approvedVersion === undefined
      ? {}
      : { approvedVersion: member.approvedVersion }),
  });
}

function buildRevision({
  operation,
  members,
  omitSettings = [],
  scope = SCOPE,
  scopeId = SCOPE_ID,
}) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    columns[setting] = {
      evidence: makeEvidence(setting, {
        scope,
        scopeId,
        ...(setting === "never-ask"
          ? {
              observedVersions: members
                .filter((member) => member.approvedVersion !== undefined)
                .map((member) => ({
                  itemId: member.itemId,
                  version: member.approvedVersion,
                })),
            }
          : {}),
      }),
      skillFacts: members
        .filter((member) => member.kind === "skill")
        .map((member) => ({
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem: member.isNewItem,
          scan: member.scan,
          evidence: {
            ...memberEvidence(member, setting),
            scope,
            scopeId,
          },
        })),
      toolFacts: members
        .filter((member) => member.kind === "tool")
        .map((member) => ({
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem: member.isNewItem,
          scan: member.scan,
          evidence: {
            ...memberEvidence(member, setting),
            scope,
            scopeId,
          },
        })),
    };
  }

  const items = members.map((member) =>
    member.kind === "skill"
      ? {
          kind: "skill",
          repo: member.repo,
          path: member.path,
          name: member.name,
          commit: member.version,
        }
      : {
          kind: "tool",
          server: member.server,
          tools: [{ name: member.name, fingerprint: member.version }],
        },
  );

  return compareApprovalVersionTransitions({
    belt: { items },
    operation,
    scope,
    scopeId,
    columns,
  });
}

function directDecisionForMember({ operation, member, setting }) {
  if (!member) return null;
  if (operation === "search") {
    return decideApproval({
      operation: "search",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      itemId: member.itemId,
      currentVersion: member.version,
      evidence: makeEvidence(setting, {
        ...(setting === "never-ask"
          ? {
              observedVersions:
                member.approvedVersion === undefined
                  ? []
                  : [
                      {
                        itemId: member.itemId,
                        version: member.approvedVersion,
                      },
                    ],
            }
          : {}),
      }),
    });
  }
  return decideApproval({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    itemId: member.itemId,
    currentVersion: member.version,
    isNewItem: member.isNewItem,
    scan: member.scan,
    evidence: memberEvidence(member, setting),
  });
}

function buildAdjacentDiffs(grids) {
  const diffs = [];
  for (let i = 0; i < grids.length - 1; i += 1) {
    diffs.push(
      compareApprovalRevisionQuestions({
        before: grids[i],
        after: grids[i + 1],
      }),
    );
  }
  return diffs;
}

function findMemberHistory(history, itemId) {
  const found = history.members.find((member) => member.itemId === itemId);
  assert.ok(found, `Expected member ${itemId} in history`);
  return found;
}

function assertHistoryMatchesDirectDecisions({
  history,
  operation,
  revisionSpecs,
  trackedMembers,
}) {
  assert.equal(history.operation, operation);
  assert.equal(history.scope, SCOPE);
  assert.equal(history.scopeId, SCOPE_ID);
  assert.equal(history.stepCount, revisionSpecs.length - 1);

  for (const itemId of trackedMembers) {
    const memberHistory = findMemberHistory(history, itemId);
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const settingHistory = memberHistory.settings[setting];
      assert.equal(settingHistory.steps.length, revisionSpecs.length - 1);

      for (
        let stepIndex = 0;
        stepIndex < revisionSpecs.length - 1;
        stepIndex += 1
      ) {
        const beforeSpec = revisionSpecs[stepIndex];
        const afterSpec = revisionSpecs[stepIndex + 1];
        const beforeMember = beforeSpec.members.find(
          (m) => m.itemId === itemId,
        );
        const afterMember = afterSpec.members.find((m) => m.itemId === itemId);
        const beforeMissing = (beforeSpec.omitSettings ?? []).includes(setting);
        const afterMissing = (afterSpec.omitSettings ?? []).includes(setting);
        const step = settingHistory.steps[stepIndex];

        if (!beforeMember && !afterMember) {
          if (beforeMissing || afterMissing) {
            assert.equal(step.status, "unavailable");
            assert.equal(step.cause, "column-unavailable");
          } else {
            assert.equal(step.status, "absent");
            assert.equal(step.cause, "absent");
          }
          continue;
        }

        const expectedBefore =
          beforeMember && !beforeMissing
            ? directDecisionForMember({
                operation,
                member: beforeMember,
                setting,
              })
            : null;
        const expectedAfter =
          afterMember && !afterMissing
            ? directDecisionForMember({
                operation,
                member: afterMember,
                setting,
              })
            : null;

        assert.equal(step.beforeAvailable, expectedBefore !== null);
        assert.equal(step.afterAvailable, expectedAfter !== null);
        assert.equal(step.beforeOutcome, expectedBefore?.outcome ?? null);
        assert.equal(step.afterOutcome, expectedAfter?.outcome ?? null);
        assert.equal(step.beforeReason, expectedBefore?.reason ?? null);
        assert.equal(step.afterReason, expectedAfter?.reason ?? null);
        assert.equal(
          step.questionBefore,
          expectedBefore?.requiresHumanApproval ?? null,
        );
        assert.equal(
          step.questionAfter,
          expectedAfter?.requiresHumanApproval ?? null,
        );
        assert.equal(
          step.hasPausedOutcome,
          expectedBefore?.outcome === "paused" ||
            expectedAfter?.outcome === "paused",
        );

        const membershipChanged =
          (beforeMember && !afterMember) || (!beforeMember && afterMember);
        if (
          (beforeMember && beforeMissing) ||
          (afterMember && afterMissing) ||
          (membershipChanged &&
            ((beforeMember && beforeMissing) || (afterMember && afterMissing)))
        ) {
          assert.equal(step.status, "unavailable");
          assert.equal(step.cause, "column-unavailable");
        } else if (!beforeMember && afterMember) {
          assert.equal(
            step.status,
            expectedAfter.requiresHumanApproval ? "appeared" : "stayed-clear",
          );
          assert.equal(step.cause, "member-added");
        } else if (beforeMember && !afterMember) {
          assert.equal(
            step.status,
            expectedBefore.requiresHumanApproval
              ? "disappeared"
              : "stayed-clear",
          );
          assert.equal(step.cause, "member-removed");
        } else {
          const qb = expectedBefore.requiresHumanApproval;
          const qa = expectedAfter.requiresHumanApproval;
          const expectedStatus =
            !qb && qa
              ? "appeared"
              : qb && !qa
                ? "disappeared"
                : qb && qa
                  ? "stayed-question"
                  : "stayed-clear";
          assert.equal(step.status, expectedStatus);
        }
      }
    }
  }
}

test("same-name tools across servers and a skill keep distinct histories when one stays open and another leaves and rejoins", () => {
  const revisionSpecs = [
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        makeToolMember(SERVER_B, FP_2, FP_1),
        makeSkillMember(COMMIT_V1, COMMIT_V1),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        // server-b/check_links leaves while server-a/check_links remains open
        makeSkillMember(COMMIT_V2, COMMIT_V1),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        // server-b/check_links rejoins at a different unapproved version
        makeToolMember(SERVER_B, FP_3, FP_1),
        makeSkillMember(COMMIT_V2, COMMIT_V1),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        makeToolMember(SERVER_B, FP_3, FP_1),
        makeSkillMember(COMMIT_V1, COMMIT_V1),
      ],
    },
  ];

  const grids = revisionSpecs.map((spec) =>
    buildRevision({ operation: "load", members: spec.members }),
  );
  const history = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(grids),
  });

  assert.equal(history.members.length, 3);
  assert.deepEqual(
    history.members.map((m) => m.rowKey),
    [
      memberRowKey(makeSkillMember(COMMIT_V1, COMMIT_V1)),
      memberRowKey(makeToolMember(SERVER_A, FP_2, FP_1)),
      memberRowKey(makeToolMember(SERVER_B, FP_2, FP_1)),
    ],
  );

  const serverA = findMemberHistory(history, TOOL_A_ID).settings["one-time"];
  const serverB = findMemberHistory(history, TOOL_B_ID).settings["one-time"];
  const skill = findMemberHistory(history, SKILL_ID).settings["one-time"];

  // An open question on server-a cannot make server-b's returning question look uninterrupted.
  assert.equal(serverA.classification, "uninterrupted-question");
  assert.equal(serverA.uninterruptedQuestion, true);
  assert.equal(serverA.returnedAfterRemoval, false);

  assert.equal(serverB.classification, "returned-after-removal");
  assert.equal(serverB.uninterruptedQuestion, false);
  assert.equal(serverB.returnedAfterRemoval, true);
  assert.deepEqual(serverB.returnEvents, [
    {
      disappearedAtStep: 0,
      returnedAtStep: 1,
      gapSteps: 1,
      disappearanceCause: "member-removed",
      returnCause: "member-added",
    },
  ]);

  assert.equal(skill.classification, "disappeared");
  assert.equal(skill.uninterruptedQuestion, false);
  assert.equal(skill.returnedAfterRemoval, false);

  for (const itemId of [TOOL_A_ID, TOOL_B_ID, SKILL_ID]) {
    const member = findMemberHistory(history, itemId);
    assert.equal(
      member.settings["one-time-plus-updates"].classification,
      "never-question",
    );
    assert.equal(member.settings["never-ask"].classification, "never-question");
  }

  assertHistoryMatchesDirectDecisions({
    history,
    operation: "load",
    revisionSpecs,
    trackedMembers: [TOOL_A_ID, TOOL_B_ID, SKILL_ID],
  });
});

test("alternates evidence loss across operations while server-b leaves and rejoins at a different version", () => {
  const baseRevisions = [
    [
      makeToolMember(SERVER_A, FP_2, FP_1),
      makeToolMember(SERVER_B, FP_2, FP_1),
      makeSkillMember(COMMIT_V2, COMMIT_V1),
    ],
    [
      makeToolMember(SERVER_A, FP_2, FP_1),
      makeSkillMember(COMMIT_V2, COMMIT_V1),
    ],
    [
      makeToolMember(SERVER_A, FP_2, FP_1),
      makeToolMember(SERVER_B, FP_3, FP_1),
      makeSkillMember(COMMIT_V3, COMMIT_V1),
    ],
    [
      makeToolMember(SERVER_A, FP_2, FP_1),
      makeToolMember(SERVER_B, FP_3, FP_1),
      makeSkillMember(COMMIT_V3, COMMIT_V1),
    ],
  ];

  // Phase 1: download loses one-time evidence during the gap; load loses one-time on rejoin.
  const phase1 = {
    search: baseRevisions.map((members, index) => ({
      members,
      omitSettings: index === 1 ? ["never-ask"] : [],
    })),
    download: baseRevisions.map((members, index) => ({
      members,
      omitSettings: index === 1 ? ["one-time"] : [],
    })),
    load: baseRevisions.map((members, index) => ({
      members,
      omitSettings: index === 2 ? ["one-time"] : [],
    })),
    unload: baseRevisions.map((members, index) => ({
      members,
      omitSettings: index === 2 ? ["one-time-plus-updates"] : [],
    })),
  };

  for (const operation of ALL_OPERATIONS) {
    const revisionSpecs = phase1[operation];
    const grids = revisionSpecs.map((spec) =>
      buildRevision({
        operation,
        members: spec.members,
        omitSettings: spec.omitSettings,
      }),
    );
    const history = buildApprovalQuestionReturnHistory({
      diffs: buildAdjacentDiffs(grids),
    });

    assertHistoryMatchesDirectDecisions({
      history,
      operation,
      revisionSpecs,
      trackedMembers: [TOOL_A_ID, TOOL_B_ID, SKILL_ID],
    });

    const serverBOneTime = findMemberHistory(history, TOOL_B_ID).settings[
      "one-time"
    ];
    const serverAOneTime = findMemberHistory(history, TOOL_A_ID).settings[
      "one-time"
    ];

    if (operation === "download") {
      assert.equal(serverBOneTime.blockedReturnByUnavailable, true);
      assert.equal(serverBOneTime.returnedAfterRemoval, false);
      assert.deepEqual(serverBOneTime.returnEvents, []);
      assert.equal(serverAOneTime.classification, "unavailable");
    } else if (operation === "load") {
      assert.equal(serverBOneTime.classification, "unavailable");
      assert.equal(serverBOneTime.hasUnavailableStep, true);
      assert.equal(serverBOneTime.blockedReturnByUnavailable, true);
      assert.equal(serverBOneTime.returnedAfterRemoval, false);
      assert.deepEqual(serverBOneTime.returnEvents, []);
      assert.equal(serverAOneTime.classification, "unavailable");
    } else {
      assert.equal(serverBOneTime.classification, "never-question");
      assert.equal(serverBOneTime.hasUnavailableStep, false);
      assert.equal(serverAOneTime.classification, "never-question");
    }
  }

  // Phase 2: swap so download keeps complete evidence while load loses one-time during the gap.
  const downloadCompleteSpecs = baseRevisions.map((members) => ({
    members,
    omitSettings: [],
  }));
  const loadMissingSpecs = baseRevisions.map((members, index) => ({
    members,
    omitSettings: index === 1 ? ["one-time"] : [],
  }));

  const downloadHistory = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(
      downloadCompleteSpecs.map((spec) =>
        buildRevision({
          operation: "download",
          members: spec.members,
          omitSettings: spec.omitSettings,
        }),
      ),
    ),
  });
  const loadHistory = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(
      loadMissingSpecs.map((spec) =>
        buildRevision({
          operation: "load",
          members: spec.members,
          omitSettings: spec.omitSettings,
        }),
      ),
    ),
  });

  assertHistoryMatchesDirectDecisions({
    history: downloadHistory,
    operation: "download",
    revisionSpecs: downloadCompleteSpecs,
    trackedMembers: [TOOL_A_ID, TOOL_B_ID, SKILL_ID],
  });
  assertHistoryMatchesDirectDecisions({
    history: loadHistory,
    operation: "load",
    revisionSpecs: loadMissingSpecs,
    trackedMembers: [TOOL_A_ID, TOOL_B_ID, SKILL_ID],
  });

  const downloadB = findMemberHistory(downloadHistory, TOOL_B_ID).settings[
    "one-time"
  ];
  const loadB = findMemberHistory(loadHistory, TOOL_B_ID).settings["one-time"];

  assert.equal(downloadB.classification, "returned-after-removal");
  assert.equal(downloadB.blockedReturnByUnavailable, false);
  assert.equal(downloadB.returnEvents.length, 1);
  assert.equal(
    findMemberHistory(downloadHistory, TOOL_A_ID).settings["one-time"]
      .classification,
    "uninterrupted-question",
  );

  assert.equal(loadB.blockedReturnByUnavailable, true);
  assert.equal(loadB.returnedAfterRemoval, false);
  assert.deepEqual(loadB.returnEvents, []);
});

test("distinguishes unavailable evidence from a resolved question and a failed-scan pause", () => {
  const resolvedSpecs = [
    { members: [makeToolMember(SERVER_B, FP_2, FP_1)] },
    { members: [makeToolMember(SERVER_B, FP_1, FP_1)] },
    { members: [makeToolMember(SERVER_B, FP_3, FP_1)] },
  ];
  const unavailableSpecs = [
    { members: [makeToolMember(SERVER_B, FP_2, FP_1)] },
    {
      members: [makeToolMember(SERVER_B, FP_1, FP_1)],
      omitSettings: ["one-time"],
    },
    { members: [makeToolMember(SERVER_B, FP_3, FP_1)] },
  ];
  const pausedSpecs = [
    { members: [makeToolMember(SERVER_B, FP_2, FP_1)] },
    { members: [makeToolMember(SERVER_B, FP_2, FP_1, { scan: "failed" })] },
    { members: [makeToolMember(SERVER_B, FP_2, FP_1)] },
  ];

  const resolvedHistory = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(
      resolvedSpecs.map((spec) =>
        buildRevision({ operation: "load", ...spec }),
      ),
    ),
  });
  const unavailableHistory = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(
      unavailableSpecs.map((spec) =>
        buildRevision({ operation: "load", ...spec }),
      ),
    ),
  });
  const pausedHistory = buildApprovalQuestionReturnHistory({
    diffs: buildAdjacentDiffs(
      pausedSpecs.map((spec) => buildRevision({ operation: "load", ...spec })),
    ),
  });

  const resolvedOneTime = findMemberHistory(resolvedHistory, TOOL_B_ID)
    .settings["one-time"];
  assert.equal(resolvedOneTime.classification, "returned-after-removal");
  assert.equal(resolvedOneTime.hasUnavailableStep, false);
  assert.equal(resolvedOneTime.blockedReturnByUnavailable, false);
  assert.equal(resolvedOneTime.steps[0].status, "disappeared");
  assert.equal(resolvedOneTime.steps[0].afterAvailable, true);
  assert.equal(resolvedOneTime.steps[0].afterOutcome, "allowed");
  assert.equal(resolvedOneTime.steps[0].questionAfter, false);

  const unavailableOneTime = findMemberHistory(unavailableHistory, TOOL_B_ID)
    .settings["one-time"];
  assert.equal(unavailableOneTime.classification, "unavailable");
  assert.equal(unavailableOneTime.hasUnavailableStep, true);
  assert.equal(unavailableOneTime.blockedReturnByUnavailable, false);
  assert.equal(unavailableOneTime.returnedAfterRemoval, false);
  assert.equal(unavailableOneTime.steps[0].status, "unavailable");
  assert.equal(unavailableOneTime.steps[0].afterAvailable, false);
  assert.equal(unavailableOneTime.steps[0].afterOutcome, null);
  assert.equal(unavailableOneTime.steps[0].questionAfter, null);

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const pausedSetting = findMemberHistory(pausedHistory, TOOL_B_ID).settings[
      setting
    ];
    assert.equal(pausedSetting.everPaused, true);
    assert.deepEqual(pausedSetting.pausedStepIndices, [0, 1]);
  }
  assert.equal(pausedHistory.summary.anyPausedOutcome, true);

  assertHistoryMatchesDirectDecisions({
    history: resolvedHistory,
    operation: "load",
    revisionSpecs: resolvedSpecs,
    trackedMembers: [TOOL_B_ID],
  });
  assertHistoryMatchesDirectDecisions({
    history: unavailableHistory,
    operation: "load",
    revisionSpecs: unavailableSpecs,
    trackedMembers: [TOOL_B_ID],
  });
  assertHistoryMatchesDirectDecisions({
    history: pausedHistory,
    operation: "load",
    revisionSpecs: pausedSpecs,
    trackedMembers: [TOOL_B_ID],
  });
});

test("verifies warning transitions independently across same-name members and unavailable columns", () => {
  const loadSpecs = [
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        makeToolMember(SERVER_B, FP_2, FP_1),
        makeSkillMember(COMMIT_V1, COMMIT_V1),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        // server-b removed while warning was active
        makeSkillMember(COMMIT_V2, COMMIT_V1),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1),
        // server-b rejoins at a different changed version
        makeToolMember(SERVER_B, FP_3, FP_1),
        makeSkillMember(COMMIT_V2, COMMIT_V1, { scan: "failed" }),
      ],
    },
    {
      members: [
        makeToolMember(SERVER_A, FP_2, FP_1, { scan: "disabled" }),
        makeToolMember(SERVER_B, FP_1, FP_1),
        makeSkillMember(COMMIT_V1, COMMIT_V1),
      ],
    },
  ];

  const loadDiffs = buildAdjacentDiffs(
    loadSpecs.map((spec) => buildRevision({ operation: "load", ...spec })),
  );
  const warnings = loadDiffs.map((diff) =>
    compareApprovalRevisionWarningChanges(diff),
  );

  // Step 0: server-a still warning, server-b removed (other-outcome), skill new warning.
  const step0Updates = warnings[0].bySetting["one-time-plus-updates"];
  assert.deepEqual(
    step0Updates.stillWarning.map((item) => item.itemId),
    [TOOL_A_ID],
  );
  assert.deepEqual(
    step0Updates.newWarning.map((item) => item.itemId),
    [SKILL_ID],
  );
  assert.equal(step0Updates.otherOutcome.length, 1);
  assert.equal(step0Updates.otherOutcome[0].itemId, TOOL_B_ID);
  assert.equal(step0Updates.otherOutcome[0].membershipChange, "removed");
  assert.equal(step0Updates.otherOutcome[0].beforeOutcome, "soft-warning");
  assert.equal(step0Updates.otherOutcome[0].afterOutcome, null);
  assert.equal(step0Updates.otherOutcome[0].afterPresent, false);
  assert.equal(step0Updates.counts.unavailable, 0);

  // Step 1: server-a still warning, server-b added with warning, skill replaced by pause.
  const step1Updates = warnings[1].bySetting["one-time-plus-updates"];
  assert.deepEqual(
    step1Updates.stillWarning.map((item) => item.itemId),
    [TOOL_A_ID],
  );
  assert.equal(step1Updates.newWarning.length, 1);
  assert.equal(step1Updates.newWarning[0].itemId, TOOL_B_ID);
  assert.equal(step1Updates.newWarning[0].membershipChange, "added");
  assert.equal(step1Updates.newWarning[0].beforePresent, false);
  assert.equal(step1Updates.newWarning[0].afterVersion, FP_3);
  assert.deepEqual(
    step1Updates.replacedByPause.map((item) => item.itemId),
    [SKILL_ID],
  );

  // Step 2: server-a replaced by question (disabled scan), server-b warning ended.
  const step2Updates = warnings[2].bySetting["one-time-plus-updates"];
  assert.deepEqual(
    step2Updates.replacedByQuestion.map((item) => item.itemId),
    [TOOL_A_ID],
  );
  assert.deepEqual(
    step2Updates.warningEnded.map((item) => item.itemId),
    [TOOL_B_ID],
  );
  assert.equal(step2Updates.warningEnded[0].afterOutcome, "allowed");
  assert.deepEqual(
    step2Updates.noWarning.map((item) => item.itemId),
    [SKILL_ID],
  );

  // Independent download diff with one-time-plus-updates missing in step 0's after grid.
  const downloadDiffs = buildAdjacentDiffs(
    loadSpecs.map((spec, index) =>
      buildRevision({
        operation: "download",
        ...spec,
        omitSettings: index === 1 ? ["one-time-plus-updates"] : [],
      }),
    ),
  );
  const downloadStep0Warnings = compareApprovalRevisionWarningChanges(
    downloadDiffs[0],
  );
  const downloadUpdates =
    downloadStep0Warnings.bySetting["one-time-plus-updates"];
  const downloadNeverAsk = downloadStep0Warnings.bySetting["never-ask"];

  // server-a and skill exist in rev1 (missing column) -> unavailable.
  // server-b was removed before rev1 and had valid evidence in rev0 -> other-outcome.
  assert.equal(downloadUpdates.counts.unavailable, 2);
  assert.deepEqual(
    downloadUpdates.unavailable.map((item) => item.itemId),
    [SKILL_ID, TOOL_A_ID],
  );
  assert.deepEqual(
    downloadUpdates.otherOutcome.map((item) => item.itemId),
    [TOOL_B_ID],
  );
  assert.equal(downloadUpdates.counts["warning-ended"], 0);
  assert.equal(downloadUpdates.counts["new-warning"], 0);
  assert.equal(downloadUpdates.counts["still-warning"], 0);

  // never-ask remains independently computed with exact warning transitions.
  assert.deepEqual(
    downloadNeverAsk.stillWarning.map((item) => item.itemId),
    [TOOL_A_ID],
  );
  assert.deepEqual(
    downloadNeverAsk.newWarning.map((item) => item.itemId),
    [SKILL_ID],
  );
  assert.deepEqual(
    downloadNeverAsk.otherOutcome.map((item) => item.itemId),
    [TOOL_B_ID],
  );
  assert.equal(Object.isFrozen(downloadStep0Warnings), true);
  assert.equal(Object.isFrozen(downloadUpdates.unavailable), true);
});

test("keeps history pure, frozen, single-operation, and respects skill scope setting limits", () => {
  const members = [
    makeToolMember(SERVER_A, FP_2, FP_1),
    makeToolMember(SERVER_B, FP_2, FP_1),
    makeSkillMember(COMMIT_V2, COMMIT_V1),
  ];

  const downloadDiff = compareApprovalRevisionQuestions({
    before: buildRevision({ operation: "download", members }),
    after: buildRevision({ operation: "download", members }),
  });
  const loadDiff = compareApprovalRevisionQuestions({
    before: buildRevision({ operation: "load", members }),
    after: buildRevision({ operation: "load", members }),
  });

  const beforeSnapshot = structuredClone(downloadDiff);
  const history = buildApprovalQuestionReturnHistory({ diffs: [downloadDiff] });

  assert.deepEqual(downloadDiff, beforeSnapshot);
  assert.equal(Object.isFrozen(history), true);
  assert.equal(Object.isFrozen(history.members), true);
  assert.equal(Object.isFrozen(history.bySetting), true);

  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({ diffs: [downloadDiff, loadDiff] }),
    RangeError,
  );

  // never-ask is not an applicable setting for an individual skill scope.
  const skillNeverAsk = decideApproval({
    operation: "load",
    scope: "skill",
    scopeId: SKILL_ID,
    setting: "never-ask",
    itemId: SKILL_ID,
    currentVersion: COMMIT_V2,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "skill",
      scopeId: SKILL_ID,
      setting: "never-ask",
      operations: ["load"],
    },
  });
  assert.equal(skillNeverAsk.outcome, "unverified");
  assert.equal(skillNeverAsk.requiresHumanApproval, true);
});
