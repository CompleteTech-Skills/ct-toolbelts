import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalQuestionReturnHistory } from "../packages/core/src/approval-question-return-history.ts";
import { compareApprovalOperationQuestionChanges } from "../packages/core/src/approval-operation-question-changes.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:operation-gap-synthetic";
const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);

const SKILL_REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/pin-check";
const SKILL_NAME = "pin-check";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";

const TOOL_NAME = "read_item";
const SERVER_ALPHA = "alpha-server";
const SERVER_BETA = "beta-server";
const ALPHA_ID = `${SERVER_ALPHA}/${TOOL_NAME}`;
const BETA_ID = `${SERVER_BETA}/${TOOL_NAME}`;
const FP_ALPHA_OLD = `sha256:${"0".repeat(64)}`;
const FP_ALPHA_1 = `sha256:${"a".repeat(64)}`;
const FP_ALPHA_2 = `sha256:${"c".repeat(64)}`;
const FP_BETA_1 = `sha256:${"b".repeat(64)}`;

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function makeEvidence(setting, overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [...OPERATIONS],
    ...overrides,
  });
}

function makeSkillItem(commit = COMMIT_V1) {
  return deepFreeze({
    kind: "skill",
    repo: SKILL_REPO,
    path: SKILL_PATH,
    name: SKILL_NAME,
    commit,
  });
}

function makeToolItem(server, fingerprint) {
  return deepFreeze({
    kind: "tool",
    server,
    tools: [{ name: TOOL_NAME, fingerprint }],
  });
}

function makeSkillFact({
  setting,
  commit = COMMIT_V1,
  approvedVersion = COMMIT_V1,
  scan = "passed",
  isNewItem = false,
}) {
  const evidence =
    setting === "never-ask"
      ? makeEvidence(setting, {
          observedVersions: [{ itemId: SKILL_ID, version: approvedVersion }],
        })
      : makeEvidence(setting, { itemId: SKILL_ID, approvedVersion });
  return deepFreeze({
    repo: SKILL_REPO,
    path: SKILL_PATH,
    commit,
    scan,
    isNewItem,
    evidence,
  });
}

function makeToolFact({
  setting,
  server,
  fingerprint,
  approvedVersion,
  scan = "passed",
  isNewItem = false,
  evidenceOverride,
}) {
  const itemId = `${server}/${TOOL_NAME}`;
  const evidence =
    evidenceOverride !== undefined
      ? evidenceOverride
      : setting === "never-ask"
        ? makeEvidence(setting, {
            observedVersions:
              approvedVersion === undefined
                ? []
                : [{ itemId, version: approvedVersion }],
          })
        : makeEvidence(setting, {
            itemId,
            ...(approvedVersion === undefined ? {} : { approvedVersion }),
          });
  return deepFreeze({
    server,
    name: TOOL_NAME,
    fingerprint,
    scan,
    isNewItem,
    evidence,
  });
}

function directToolDecision({
  operation,
  setting,
  server,
  fingerprint,
  approvedVersion,
  scan = "passed",
  isNewItem = false,
}) {
  const itemId = `${server}/${TOOL_NAME}`;
  const evidence =
    setting === "never-ask"
      ? makeEvidence(setting, {
          observedVersions:
            approvedVersion === undefined
              ? []
              : [{ itemId, version: approvedVersion }],
        })
      : makeEvidence(setting, {
          itemId,
          ...(approvedVersion === undefined ? {} : { approvedVersion }),
        });
  return decideApproval(
    deepFreeze({
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      itemId,
      currentVersion: fingerprint,
      isNewItem,
      scan,
      evidence,
    }),
  );
}

function directSkillDecision({
  operation,
  setting,
  commit = COMMIT_V1,
  approvedVersion = COMMIT_V1,
  scan = "passed",
  isNewItem = false,
}) {
  const evidence =
    setting === "never-ask"
      ? makeEvidence(setting, {
          observedVersions: [{ itemId: SKILL_ID, version: approvedVersion }],
        })
      : makeEvidence(setting, { itemId: SKILL_ID, approvedVersion });
  return decideApproval(
    deepFreeze({
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      itemId: SKILL_ID,
      currentVersion: commit,
      isNewItem,
      scan,
      evidence,
    }),
  );
}

function permute(items, order) {
  return Object.freeze(order.map((idx) => items[idx]));
}

function buildGrid({ operation, items, buildColumn, omitSettings = [] }) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    columns[setting] = buildColumn(setting);
  }
  return compareApprovalVersionTransitions(
    deepFreeze({
      belt: { items },
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      columns,
    }),
  );
}

function memberById(collection, itemId) {
  const found = collection.find((entry) => entry.itemId === itemId);
  assert.ok(found, `Expected member ${itemId}`);
  return found;
}

function makeBaselineColumn(
  setting,
  {
    alphaFp,
    alphaApproved,
    alphaScan = "passed",
    includeAlpha = true,
    order = [0, 1, 2],
  },
) {
  const allTools = [
    makeToolFact({
      setting,
      server: SERVER_ALPHA,
      fingerprint: alphaFp,
      approvedVersion: alphaApproved,
      scan: alphaScan,
    }),
    makeToolFact({
      setting,
      server: SERVER_BETA,
      fingerprint: FP_BETA_1,
      approvedVersion: FP_BETA_1,
      scan: "passed",
    }),
  ];
  const toolFacts = includeAlpha
    ? order.filter((idx) => idx > 0).map((idx) => allTools[idx - 1])
    : [allTools[1]];
  return deepFreeze({
    evidence: makeEvidence(setting, {
      observedVersions:
        setting === "never-ask"
          ? [
              { itemId: SKILL_ID, version: COMMIT_V1 },
              ...(includeAlpha
                ? [{ itemId: ALPHA_ID, version: alphaApproved }]
                : []),
              { itemId: BETA_ID, version: FP_BETA_1 },
            ]
          : undefined,
    }),
    skillFacts: [makeSkillFact({ setting })],
    toolFacts,
  });
}

function makeBeltItems({ alphaFp, includeAlpha = true, order = [0, 1, 2] }) {
  const all = [
    makeSkillItem(COMMIT_V1),
    makeToolItem(SERVER_ALPHA, alphaFp),
    makeToolItem(SERVER_BETA, FP_BETA_1),
  ];
  return Object.freeze(
    order.filter((idx) => includeAlpha || idx !== 1).map((idx) => all[idx]),
  );
}

test("tool disappears from load only while download stays continuous, returns with changed fingerprint, and order does not affect reports", () => {
  const orders = [
    [0, 1, 2],
    [2, 0, 1],
    [1, 2, 0],
  ];
  const snapshots = [];

  for (const order of orders) {
    const dlR0 = buildGrid({
      operation: "download",
      items: makeBeltItems({ alphaFp: FP_ALPHA_1, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_1,
          alphaApproved: FP_ALPHA_1,
          order,
        }),
    });
    const dlR1 = buildGrid({
      operation: "download",
      items: makeBeltItems({ alphaFp: FP_ALPHA_1, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_1,
          alphaApproved: FP_ALPHA_1,
          order,
        }),
    });
    const dlR2 = buildGrid({
      operation: "download",
      items: makeBeltItems({ alphaFp: FP_ALPHA_1, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_1,
          alphaApproved: FP_ALPHA_1,
          order,
        }),
    });

    const loadR0 = buildGrid({
      operation: "load",
      items: makeBeltItems({ alphaFp: FP_ALPHA_1, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_1,
          alphaApproved: FP_ALPHA_OLD,
          order,
        }),
    });
    const loadR1 = buildGrid({
      operation: "load",
      items: makeBeltItems({ alphaFp: FP_ALPHA_1, includeAlpha: false, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_1,
          alphaApproved: FP_ALPHA_OLD,
          includeAlpha: false,
          order,
        }),
    });
    const loadR2 = buildGrid({
      operation: "load",
      items: makeBeltItems({ alphaFp: FP_ALPHA_2, order }),
      buildColumn: (setting) =>
        makeBaselineColumn(setting, {
          alphaFp: FP_ALPHA_2,
          alphaApproved: FP_ALPHA_OLD,
          order,
        }),
    });

    const downloadHistory = buildApprovalQuestionReturnHistory({
      diffs: [
        compareApprovalRevisionQuestions({ before: dlR0, after: dlR1 }),
        compareApprovalRevisionQuestions({ before: dlR1, after: dlR2 }),
      ],
    });
    const loadHistory = buildApprovalQuestionReturnHistory({
      diffs: [
        compareApprovalRevisionQuestions({ before: loadR0, after: loadR1 }),
        compareApprovalRevisionQuestions({ before: loadR1, after: loadR2 }),
      ],
    });

    const opReturnChanges = compareApprovalOperationQuestionChanges({
      comparisons: {
        download: { before: dlR1, after: dlR2 },
        load: { before: loadR1, after: loadR2 },
      },
    });

    // Check every member in download history stayed clear and matches direct decisions.
    for (const id of [SKILL_ID, ALPHA_ID, BETA_ID]) {
      const dlMember = memberById(downloadHistory.members, id);
      for (const setting of APPROVAL_TRANSITION_SETTINGS) {
        assert.equal(
          dlMember.settings[setting].classification,
          "never-question",
        );
        assert.equal(dlMember.settings[setting].returnedAfterRemoval, false);
        const expected =
          id === SKILL_ID
            ? directSkillDecision({ operation: "download", setting })
            : directToolDecision({
                operation: "download",
                setting,
                server: id === ALPHA_ID ? SERVER_ALPHA : SERVER_BETA,
                fingerprint: id === ALPHA_ID ? FP_ALPHA_1 : FP_BETA_1,
                approvedVersion: id === ALPHA_ID ? FP_ALPHA_1 : FP_BETA_1,
              });
        assert.equal(
          dlMember.settings[setting].steps[1].afterOutcome,
          expected.outcome,
        );
        assert.equal(
          dlMember.settings[setting].steps[1].questionAfter,
          expected.requiresHumanApproval,
        );
      }
    }

    // In load history, alpha-server/read_item disappears at step 0 and returns at step 1 with FP_ALPHA_2.
    const alphaLoad = memberById(loadHistory.members, ALPHA_ID);
    const betaLoad = memberById(loadHistory.members, BETA_ID);
    const skillLoad = memberById(loadHistory.members, SKILL_ID);

    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      const r0Decision = directToolDecision({
        operation: "load",
        setting,
        server: SERVER_ALPHA,
        fingerprint: FP_ALPHA_1,
        approvedVersion: FP_ALPHA_OLD,
      });
      const r2Decision = directToolDecision({
        operation: "load",
        setting,
        server: SERVER_ALPHA,
        fingerprint: FP_ALPHA_2,
        approvedVersion: FP_ALPHA_OLD,
      });

      const step0 = alphaLoad.settings[setting].steps[0];
      const step1 = alphaLoad.settings[setting].steps[1];
      assert.equal(step0.beforeOutcome, r0Decision.outcome);
      assert.equal(step0.questionBefore, r0Decision.requiresHumanApproval);
      assert.equal(step0.afterVersion, null);
      assert.equal(step1.afterVersion, FP_ALPHA_2);
      assert.equal(step1.afterOutcome, r2Decision.outcome);
      assert.equal(step1.questionAfter, r2Decision.requiresHumanApproval);

      if (setting === "one-time") {
        assert.equal(r0Decision.outcome, "approval-required");
        assert.equal(r2Decision.outcome, "approval-required");
        assert.equal(
          alphaLoad.settings[setting].classification,
          "returned-after-removal",
        );
        assert.equal(alphaLoad.settings[setting].returnedAfterRemoval, true);
        assert.equal(alphaLoad.settings[setting].returnEvents.length, 1);
        assert.equal(
          alphaLoad.settings[setting].returnEvents[0].disappearedAtStep,
          0,
        );
        assert.equal(
          alphaLoad.settings[setting].returnEvents[0].returnedAtStep,
          1,
        );
        assert.equal(alphaLoad.settings[setting].returnEvents[0].gapSteps, 1);
        assert.equal(
          alphaLoad.settings[setting].returnEvents[0].disappearanceCause,
          "member-removed",
        );
        assert.equal(
          alphaLoad.settings[setting].returnEvents[0].returnCause,
          "member-added",
        );
      } else {
        // Under one-time-plus-updates and never-ask, a version change on a passed scan is a soft warning (no question).
        assert.equal(r0Decision.outcome, "soft-warning");
        assert.equal(r2Decision.outcome, "soft-warning");
        assert.equal(
          alphaLoad.settings[setting].classification,
          "never-question",
        );
        assert.equal(alphaLoad.settings[setting].returnedAfterRemoval, false);
      }

      // Namesake peer on beta-server and the skill stay clear across load.
      assert.equal(betaLoad.settings[setting].classification, "never-question");
      assert.equal(
        skillLoad.settings[setting].classification,
        "never-question",
      );
      assert.equal(
        betaLoad.settings[setting].steps[1].afterOutcome,
        directToolDecision({
          operation: "load",
          setting,
          server: SERVER_BETA,
          fingerprint: FP_BETA_1,
          approvedVersion: FP_BETA_1,
        }).outcome,
      );
      assert.equal(
        skillLoad.settings[setting].steps[1].afterOutcome,
        directSkillDecision({ operation: "load", setting }).outcome,
      );
    }

    // Operation change report keeps download and load distinct.
    const dlOp = opReturnChanges.operations.find(
      (op) => op.operation === "download",
    );
    const loadOp = opReturnChanges.operations.find(
      (op) => op.operation === "load",
    );
    assert.ok(dlOp);
    assert.ok(loadOp);
    assert.equal(
      memberById(dlOp.members, ALPHA_ID).bySetting["one-time"].movement,
      "remained-clear",
    );
    assert.equal(
      memberById(loadOp.members, ALPHA_ID).bySetting["one-time"].movement,
      "arose",
    );
    assert.equal(
      memberById(loadOp.members, BETA_ID).bySetting["one-time"].movement,
      "remained-clear",
    );

    snapshots.push(
      JSON.stringify({ downloadHistory, loadHistory, opReturnChanges }),
    );
  }

  assert.equal(snapshots[1], snapshots[0]);
  assert.equal(snapshots[2], snapshots[0]);
});

test("omitting a load comparison differs from an explicit clear decision, and missing columns block return chains", () => {
  const items = makeBeltItems({ alphaFp: FP_ALPHA_1 });
  const dlBefore = buildGrid({
    operation: "download",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });
  const dlAfter = buildGrid({
    operation: "download",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });

  // Load comparison omitted completely.
  const omitted = compareApprovalOperationQuestionChanges({
    comparisons: {
      download: { before: dlBefore, after: dlAfter },
    },
  });
  assert.deepEqual(
    omitted.operations.map((entry) => entry.operation),
    ["download"],
  );
  assert.equal(
    omitted.operations.find((entry) => entry.operation === "load"),
    undefined,
  );

  // Explicit clear load comparison.
  const loadClearBefore = buildGrid({
    operation: "load",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });
  const loadClearAfter = buildGrid({
    operation: "load",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });
  const explicitClear = compareApprovalOperationQuestionChanges({
    comparisons: {
      download: { before: dlBefore, after: dlAfter },
      load: { before: loadClearBefore, after: loadClearAfter },
    },
  });
  assert.deepEqual(
    explicitClear.operations.map((entry) => entry.operation),
    ["download", "load"],
  );
  const explicitLoad = explicitClear.operations.find(
    (entry) => entry.operation === "load",
  );
  for (const id of [SKILL_ID, ALPHA_ID, BETA_ID]) {
    const member = memberById(explicitLoad.members, id);
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      assert.equal(member.bySetting[setting].movement, "remained-clear");
      assert.equal(member.bySetting[setting].questionBefore, false);
      assert.equal(member.bySetting[setting].questionAfter, false);
      assert.equal(member.bySetting[setting].beforeOutcome, "allowed");
      assert.equal(member.bySetting[setting].afterOutcome, "allowed");
    }
  }

  // Omitting one setting column in an intermediate load revision blocks return rather than treating it as clear.
  const r0 = buildGrid({
    operation: "load",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });
  const r1MissingColumn = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_1, includeAlpha: false }),
    omitSettings: ["one-time"],
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
        includeAlpha: false,
      }),
  });
  const r2Restored = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_2 }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_2,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });
  const historyWithGap = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: r0, after: r1MissingColumn }),
      compareApprovalRevisionQuestions({
        before: r1MissingColumn,
        after: r2Restored,
      }),
    ],
  });
  const alphaWithGap = memberById(historyWithGap.members, ALPHA_ID);
  assert.equal(alphaWithGap.settings["one-time"].classification, "disappeared");
  assert.equal(alphaWithGap.settings["one-time"].returnedAfterRemoval, false);
  assert.equal(
    alphaWithGap.settings["one-time"].blockedReturnByUnavailable,
    true,
  );
  assert.equal(historyWithGap.summary.anyUnavailable, true);
  // Other settings that kept their columns remain unaffected.
  assert.equal(
    alphaWithGap.settings["one-time-plus-updates"].hasUnavailableStep,
    false,
  );
  assert.equal(alphaWithGap.settings["never-ask"].hasUnavailableStep, false);

  // When a member remains present while one setting column is omitted, it is marked unavailable.
  const r1PresentMissingCol = buildGrid({
    operation: "load",
    items,
    omitSettings: ["one-time"],
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });
  const historyPresentUnavailable = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({
        before: r0,
        after: r1PresentMissingCol,
      }),
      compareApprovalRevisionQuestions({
        before: r1PresentMissingCol,
        after: r2Restored,
      }),
    ],
  });
  const alphaPresentUnavailable = memberById(
    historyPresentUnavailable.members,
    ALPHA_ID,
  );
  assert.equal(
    alphaPresentUnavailable.settings["one-time"].classification,
    "unavailable",
  );
  assert.equal(
    alphaPresentUnavailable.settings["one-time"].hasUnavailableStep,
    true,
  );
  assert.equal(
    alphaPresentUnavailable.settings["one-time"].returnedAfterRemoval,
    false,
  );
});

test("unresolved duplicate namesake rows cannot supply evidence for a peer or bridge a return", () => {
  const clearItems = makeBeltItems({ alphaFp: FP_ALPHA_1 });
  const duplicateAlphaItems = Object.freeze([
    makeSkillItem(COMMIT_V1),
    makeToolItem(SERVER_ALPHA, FP_ALPHA_1),
    makeToolItem(SERVER_ALPHA, FP_ALPHA_2),
    makeToolItem(SERVER_BETA, FP_BETA_1),
  ]);

  const r0 = buildGrid({
    operation: "load",
    items: clearItems,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });
  const r1Disappeared = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_1, includeAlpha: false }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
        includeAlpha: false,
      }),
  });
  const r2Ambiguous = buildGrid({
    operation: "load",
    items: duplicateAlphaItems,
    buildColumn: (setting) =>
      deepFreeze({
        evidence: makeEvidence(setting, {
          observedVersions:
            setting === "never-ask"
              ? [
                  { itemId: SKILL_ID, version: COMMIT_V1 },
                  { itemId: ALPHA_ID, version: FP_ALPHA_1 },
                  { itemId: BETA_ID, version: FP_BETA_1 },
                ]
              : undefined,
        }),
        skillFacts: [makeSkillFact({ setting })],
        toolFacts: [
          makeToolFact({
            setting,
            server: SERVER_ALPHA,
            fingerprint: FP_ALPHA_1,
            approvedVersion: FP_ALPHA_1,
          }),
          makeToolFact({
            setting,
            server: SERVER_ALPHA,
            fingerprint: FP_ALPHA_2,
            approvedVersion: FP_ALPHA_2,
          }),
          makeToolFact({
            setting,
            server: SERVER_BETA,
            fingerprint: FP_BETA_1,
            approvedVersion: FP_BETA_1,
          }),
        ],
      }),
  });
  const r3Restored = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_2 }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_2,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });

  const dlContinuous = buildGrid({
    operation: "download",
    items: clearItems,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });

  const diff0 = compareApprovalRevisionQuestions({
    before: r0,
    after: r1Disappeared,
  });
  const diff1 = compareApprovalRevisionQuestions({
    before: r1Disappeared,
    after: r2Ambiguous,
  });
  const diff2 = compareApprovalRevisionQuestions({
    before: r2Ambiguous,
    after: r3Restored,
  });

  assert.equal(diff1.unresolved.length, 1);
  assert.equal(diff1.unresolved[0].reason, "ambiguous-identity");
  assert.equal(diff1.unresolved[0].itemId, ALPHA_ID);
  assert.equal(
    diff1.rows.some((row) => row.itemId === ALPHA_ID),
    false,
  );

  const history = buildApprovalQuestionReturnHistory({
    diffs: [diff0, diff1, diff2],
  });
  const alphaHistory = memberById(history.members, ALPHA_ID);
  const betaHistory = memberById(history.members, BETA_ID);

  assert.equal(alphaHistory.settings["one-time"].classification, "ambiguous");
  assert.equal(alphaHistory.settings["one-time"].returnedAfterRemoval, false);
  assert.equal(
    alphaHistory.settings["one-time"].blockedReturnByAmbiguous,
    true,
  );
  assert.equal(history.summary.anyAmbiguous, true);

  // Peer tool beta-server/read_item stays clear and never inherits alpha's ambiguity or approval.
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    assert.equal(
      betaHistory.settings[setting].classification,
      "never-question",
    );
    assert.equal(betaHistory.settings[setting].hasAmbiguousStep, false);
  }

  // Operation change report keeps unresolved rows on load only, not download.
  const opChanges = compareApprovalOperationQuestionChanges({
    comparisons: {
      download: { before: dlContinuous, after: dlContinuous },
      load: { before: r1Disappeared, after: r2Ambiguous },
    },
  });
  const dlOp = opChanges.operations.find(
    (entry) => entry.operation === "download",
  );
  const loadOp = opChanges.operations.find(
    (entry) => entry.operation === "load",
  );
  assert.equal(dlOp.unresolved.length, 0);
  assert.equal(loadOp.unresolved.length, 1);
  assert.equal(loadOp.unresolved[0].itemId, ALPHA_ID);
  assert.equal(
    memberById(loadOp.members, BETA_ID).bySetting["one-time"].movement,
    "remained-clear",
  );

  // Reverse check: an unapproved beta-server/read_item cannot borrow alpha's resolved or unresolved evidence.
  const rBetaMissingEvidence = buildGrid({
    operation: "load",
    items: duplicateAlphaItems,
    buildColumn: (setting) =>
      deepFreeze({
        evidence: makeEvidence(setting, {
          observedVersions:
            setting === "never-ask"
              ? [
                  { itemId: SKILL_ID, version: COMMIT_V1 },
                  { itemId: ALPHA_ID, version: FP_ALPHA_1 },
                ]
              : undefined,
        }),
        skillFacts: [makeSkillFact({ setting })],
        toolFacts: [
          makeToolFact({
            setting,
            server: SERVER_ALPHA,
            fingerprint: FP_ALPHA_1,
            approvedVersion: FP_ALPHA_1,
          }),
          makeToolFact({
            setting,
            server: SERVER_ALPHA,
            fingerprint: FP_ALPHA_2,
            approvedVersion: FP_ALPHA_2,
          }),
          makeToolFact({
            setting,
            server: SERVER_BETA,
            fingerprint: FP_BETA_1,
            approvedVersion: undefined,
            evidenceOverride:
              setting === "never-ask"
                ? makeEvidence(setting, { observedVersions: [] })
                : undefined,
          }),
        ],
      }),
  });
  const betaUnapprovedDiff = compareApprovalRevisionQuestions({
    before: r1Disappeared,
    after: rBetaMissingEvidence,
  });
  const betaRow = memberById(betaUnapprovedDiff.rows, BETA_ID);
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const direct = directToolDecision({
      operation: "load",
      setting,
      server: SERVER_BETA,
      fingerprint: FP_BETA_1,
      approvedVersion: undefined,
    });
    assert.equal(betaRow.settings[setting].afterOutcome, direct.outcome);
    assert.equal(
      betaRow.settings[setting].questionAfter,
      direct.requiresHumanApproval,
    );
    assert.equal(direct.requiresHumanApproval, true);
  }
});

test("failed scan status on return pauses the item under every setting and stays isolated to load", () => {
  const dlContinuous = buildGrid({
    operation: "download",
    items: makeBeltItems({ alphaFp: FP_ALPHA_1 }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });

  const loadR0 = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_1 }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
      }),
  });
  const loadR1 = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_1, includeAlpha: false }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_OLD,
        includeAlpha: false,
      }),
  });
  const loadR2Failed = buildGrid({
    operation: "load",
    items: makeBeltItems({ alphaFp: FP_ALPHA_2 }),
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_2,
        alphaApproved: FP_ALPHA_2,
        alphaScan: "failed",
      }),
  });

  const history = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: loadR0, after: loadR1 }),
      compareApprovalRevisionQuestions({ before: loadR1, after: loadR2Failed }),
    ],
  });
  const alphaHistory = memberById(history.members, ALPHA_ID);
  const betaHistory = memberById(history.members, BETA_ID);

  assert.equal(history.summary.anyPausedOutcome, true);
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const directFailed = directToolDecision({
      operation: "load",
      setting,
      server: SERVER_ALPHA,
      fingerprint: FP_ALPHA_2,
      approvedVersion: FP_ALPHA_2,
      scan: "failed",
    });
    assert.equal(directFailed.outcome, "paused");
    assert.equal(directFailed.requiresHumanApproval, true);

    const alphaSetting = alphaHistory.settings[setting];
    assert.equal(alphaSetting.everPaused, true);
    assert.deepEqual(alphaSetting.pausedStepIndices, [1]);
    assert.equal(alphaSetting.steps[1].afterOutcome, "paused");
    assert.equal(alphaSetting.steps[1].questionAfter, true);
    assert.equal(alphaSetting.steps[1].hasPausedOutcome, true);
    assert.equal(betaHistory.settings[setting].everPaused, false);
  }

  // Under one-time, the earlier question disappeared at step 0 and returned paused at step 1.
  assert.equal(
    alphaHistory.settings["one-time"].classification,
    "returned-after-removal",
  );
  assert.equal(alphaHistory.settings["one-time"].returnedAfterRemoval, true);

  const opChanges = compareApprovalOperationQuestionChanges({
    comparisons: {
      download: { before: dlContinuous, after: dlContinuous },
      load: { before: loadR1, after: loadR2Failed },
    },
  });
  const dlOp = opChanges.operations.find(
    (entry) => entry.operation === "download",
  );
  const loadOp = opChanges.operations.find(
    (entry) => entry.operation === "load",
  );
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    assert.equal(
      memberById(dlOp.members, ALPHA_ID).bySetting[setting].afterOutcome,
      "allowed",
    );
    const loadCell = memberById(loadOp.members, ALPHA_ID).bySetting[setting];
    assert.equal(loadCell.movement, "arose");
    assert.equal(loadCell.afterOutcome, "paused");
    assert.equal(loadCell.questionAfter, true);
  }
});

test("history fold refuses to mix download and load diffs across operations", () => {
  const items = makeBeltItems({ alphaFp: FP_ALPHA_1 });
  const dl = buildGrid({
    operation: "download",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });
  const load = buildGrid({
    operation: "load",
    items,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
      }),
  });
  const dlDiff = compareApprovalRevisionQuestions({ before: dl, after: dl });
  const loadDiff = compareApprovalRevisionQuestions({
    before: load,
    after: load,
  });

  assert.throws(
    () => buildApprovalQuestionReturnHistory({ diffs: [dlDiff, loadDiff] }),
    RangeError,
  );
  // Permuting member array order into load still matches direct pure results.
  const reversed = permute(items, [2, 1, 0]);
  const loadReversed = buildGrid({
    operation: "load",
    items: reversed,
    buildColumn: (setting) =>
      makeBaselineColumn(setting, {
        alphaFp: FP_ALPHA_1,
        alphaApproved: FP_ALPHA_1,
        order: [2, 1, 0],
      }),
  });
  const revDiff = compareApprovalRevisionQuestions({
    before: load,
    after: loadReversed,
  });
  assert.equal(revDiff.summary.anyQuestionChange, false);
  assert.equal(revDiff.summary.unresolvedCount, 0);
});
