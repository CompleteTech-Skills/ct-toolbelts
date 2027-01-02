import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalFirstUnresolvedRevision } from "../packages/core/src/approval-first-unresolved-revision.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const SCOPE = "belt";
const SCOPE_ID = "belt:ops-stops-warnings";

const REPO = "github.com/acme/ops-skills";
const UPDATED_PATH = "skills/release-check";
const UPDATED_SKILL_ID = `${REPO}/${UPDATED_PATH}`;
const NEW_PATH = "skills/new-helper";
const NEW_SKILL_ID = `${REPO}/${NEW_PATH}`;

const SERVER_ALPHA = "server-alpha";
const SERVER_BETA = "server-beta";
const SHARED_TOOL_NAME = "lookup";
const TOOL_ALPHA_ID = `${SERVER_ALPHA}/${SHARED_TOOL_NAME}`;
const TOOL_BETA_ID = `${SERVER_BETA}/${SHARED_TOOL_NAME}`;

const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "fedcba9876543210fedcba9876543210fedcba98";
const V_NEW = "111122223333444455556666777788889999aaaa";
const FP_A1 = `sha256:${"a".repeat(64)}`;
const FP_A2 = `sha256:${"b".repeat(64)}`;
const FP_B1 = `sha256:${"c".repeat(64)}`;

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeEvidence({
  setting,
  operations,
  itemId,
  approvedVersion,
  observedVersions,
  valid = true,
}) {
  const base = {
    valid,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations,
  };
  if (itemId !== undefined) base.itemId = itemId;
  if (approvedVersion !== undefined) base.approvedVersion = approvedVersion;
  if (observedVersions !== undefined) base.observedVersions = observedVersions;
  return deepFreeze(base);
}

function makeMemberBelt({ includeNewMember, skillVersion, toolAlphaFp }) {
  const items = [
    {
      kind: "skill",
      name: "release-check",
      repo: REPO,
      path: UPDATED_PATH,
      commit: skillVersion,
    },
    {
      kind: "tool",
      server: SERVER_ALPHA,
      package: "npm:@acme/alpha@1.0.0",
      tools: [{ name: SHARED_TOOL_NAME, fingerprint: toolAlphaFp }],
    },
    {
      kind: "tool",
      server: SERVER_BETA,
      package: "npm:@acme/beta@1.0.0",
      tools: [{ name: SHARED_TOOL_NAME, fingerprint: FP_B1 }],
    },
  ];
  if (includeNewMember) {
    items.push({
      kind: "skill",
      name: "new-helper",
      repo: REPO,
      path: NEW_PATH,
      commit: V_NEW,
    });
  }
  return deepFreeze({ items });
}

function buildLoadGrid({
  includeNewMember,
  skillVersion,
  toolAlphaFp,
  newMemberApproved = false,
}) {
  const belt = makeMemberBelt({
    includeNewMember,
    skillVersion,
    toolAlphaFp,
  });

  const columns = {};
  for (const setting of SETTINGS) {
    const scopeGrant = setting === "never-ask";
    const observedVersions = scopeGrant
      ? [
          { itemId: UPDATED_SKILL_ID, version: V1 },
          { itemId: TOOL_ALPHA_ID, version: FP_A1 },
          { itemId: TOOL_BETA_ID, version: FP_B1 },
        ]
      : undefined;

    const columnEvidence = scopeGrant
      ? makeEvidence({
          setting,
          operations: ["download", "load"],
          observedVersions,
        })
      : undefined;

    const skillFacts = [
      {
        repo: REPO,
        path: UPDATED_PATH,
        commit: skillVersion,
        isNewItem: false,
        scan: "passed",
        ...(scopeGrant
          ? {}
          : {
              evidence: makeEvidence({
                setting,
                operations: ["download", "load"],
                itemId: UPDATED_SKILL_ID,
                approvedVersion: V1,
              }),
            }),
      },
    ];

    if (includeNewMember) {
      skillFacts.push({
        repo: REPO,
        path: NEW_PATH,
        commit: V_NEW,
        isNewItem: true,
        scan: "passed",
        ...(scopeGrant
          ? {}
          : newMemberApproved
            ? {
                evidence: makeEvidence({
                  setting,
                  operations: ["download", "load"],
                  itemId: NEW_SKILL_ID,
                  approvedVersion: V_NEW,
                }),
              }
            : {}),
      });
    }

    const toolFacts = [
      {
        server: SERVER_ALPHA,
        name: SHARED_TOOL_NAME,
        fingerprint: toolAlphaFp,
        isNewItem: false,
        scan: "passed",
        ...(scopeGrant
          ? {}
          : {
              evidence: makeEvidence({
                setting,
                operations: ["download", "load"],
                itemId: TOOL_ALPHA_ID,
                approvedVersion: FP_A1,
              }),
            }),
      },
      {
        server: SERVER_BETA,
        name: SHARED_TOOL_NAME,
        fingerprint: FP_B1,
        isNewItem: false,
        scan: "passed",
        ...(scopeGrant
          ? {}
          : {
              evidence: makeEvidence({
                setting,
                operations: ["download", "load"],
                itemId: TOOL_BETA_ID,
                approvedVersion: FP_B1,
              }),
            }),
      },
    ];

    columns[setting] = deepFreeze({
      ...(columnEvidence ? { evidence: columnEvidence } : {}),
      skillFacts,
      toolFacts,
    });
  }

  return compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });
}

function makeJourney({
  itemId,
  setting,
  downloadVersion,
  downloadApprovedVersion,
  downloadScan = "passed",
  downloadOperations = ["download"],
  downloadValid = true,
  downloadIsNewItem = false,
  loadVersion,
  loadApprovedVersion,
  loadScan = "passed",
  loadOperations = ["load"],
  loadValid = true,
  loadIsNewItem = false,
  observedVersions,
}) {
  const scopeGrant = setting === "never-ask";
  return deepFreeze({
    itemId,
    steps: [
      {
        operation: "download",
        facts: {
          operation: "download",
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          itemId,
          currentVersion: downloadVersion,
          isNewItem: downloadIsNewItem,
          scan: downloadScan,
          evidence: makeEvidence({
            valid: downloadValid,
            setting,
            operations: downloadOperations,
            ...(scopeGrant
              ? { observedVersions }
              : {
                  itemId,
                  approvedVersion: downloadApprovedVersion,
                }),
          }),
        },
      },
      {
        operation: "load",
        facts: {
          operation: "load",
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          itemId,
          currentVersion: loadVersion,
          isNewItem: loadIsNewItem,
          scan: loadScan,
          evidence: makeEvidence({
            valid: loadValid,
            setting,
            operations: loadOperations,
            ...(scopeGrant
              ? { observedVersions }
              : {
                  itemId,
                  approvedVersion: loadApprovedVersion,
                }),
          }),
        },
      },
    ],
  });
}

function findWarningEntry(warningChanges, setting, rowKey) {
  const bucket = warningChanges.bySetting[setting];
  for (const list of [
    bucket.newWarning,
    bucket.stillWarning,
    bucket.warningEnded,
    bucket.replacedByQuestion,
    bucket.replacedByPause,
    bucket.otherOutcome,
    bucket.noWarning,
    bucket.unavailable,
  ]) {
    const found = list.find((entry) => entry.rowKey === rowKey);
    if (found) return found;
  }
  return undefined;
}

const UPDATED_ROW_KEY = `skill:${REPO}\0${UPDATED_PATH}`;
const NEW_ROW_KEY = `skill:${REPO}\0${NEW_PATH}`;
const TOOL_ALPHA_ROW_KEY = `tool:${SERVER_ALPHA}\0${SHARED_TOOL_NAME}`;
const TOOL_BETA_ROW_KEY = `tool:${SERVER_BETA}\0${SHARED_TOOL_NAME}`;

test("load soft warnings stay visible even when an earlier download stop makes load hypothetical", () => {
  const beforeGrid = buildLoadGrid({
    includeNewMember: false,
    skillVersion: V1,
    toolAlphaFp: FP_A1,
  });
  const afterGrid = buildLoadGrid({
    includeNewMember: true,
    skillVersion: V2,
    toolAlphaFp: FP_A2,
  });

  const questionDiff = compareApprovalRevisionQuestions({
    before: beforeGrid,
    after: afterGrid,
  });
  const warningChanges = compareApprovalRevisionWarningChanges(questionDiff);

  for (const setting of SETTINGS) {
    const skillWarning = findWarningEntry(
      warningChanges,
      setting,
      UPDATED_ROW_KEY,
    );
    const alphaWarning = findWarningEntry(
      warningChanges,
      setting,
      TOOL_ALPHA_ROW_KEY,
    );
    const betaWarning = findWarningEntry(
      warningChanges,
      setting,
      TOOL_BETA_ROW_KEY,
    );
    const newMemberWarning = findWarningEntry(
      warningChanges,
      setting,
      NEW_ROW_KEY,
    );

    assert.ok(skillWarning);
    assert.ok(alphaWarning);
    assert.ok(betaWarning);
    assert.ok(newMemberWarning);

    if (setting === "one-time") {
      assert.equal(skillWarning.kind, "no-warning");
      assert.equal(skillWarning.afterOutcome, "approval-required");
      assert.equal(alphaWarning.kind, "no-warning");
      assert.equal(alphaWarning.afterOutcome, "approval-required");
    } else {
      assert.equal(skillWarning.kind, "new-warning");
      assert.equal(skillWarning.afterOutcome, "soft-warning");
      assert.equal(alphaWarning.kind, "new-warning");
      assert.equal(alphaWarning.afterOutcome, "soft-warning");
    }

    // Same display name on a different server remains unaffected and separate.
    assert.equal(betaWarning.kind, "no-warning");
    assert.equal(betaWarning.beforeOutcome, "allowed");
    assert.equal(betaWarning.afterOutcome, "allowed");
    assert.equal(betaWarning.server, SERVER_BETA);
    assert.equal(alphaWarning.server, SERVER_ALPHA);

    // New member asks under one-time and one-time-plus-updates, allowed under never-ask.
    assert.equal(newMemberWarning.membershipChange, "added");
    assert.equal(newMemberWarning.beforePresent, false);
    assert.equal(newMemberWarning.afterPresent, true);
    assert.equal(newMemberWarning.kind, "no-warning");
    assert.equal(
      newMemberWarning.afterOutcome,
      setting === "never-ask" ? "allowed" : "approval-required",
    );
  }

  // Hold load fixed at V1 -> V2 while varying earlier download evidence.
  for (const setting of SETTINGS) {
    const observedVersions =
      setting === "never-ask"
        ? [{ itemId: UPDATED_SKILL_ID, version: V1 }]
        : undefined;

    const beforeJourney = makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting,
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      loadVersion: V1,
      loadApprovedVersion: V1,
      observedVersions,
    });

    // Variant 1: download is resolved (allowed at V1), so load V2 is reached.
    const downloadAllowedNext = makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting,
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      loadVersion: V2,
      loadApprovedVersion: V1,
      observedVersions,
    });
    const reachedRevision = compareApprovalFirstUnresolvedRevision(
      beforeJourney,
      downloadAllowedNext,
    );

    assert.equal(reachedRevision.steps[0].next.status, "completed");
    assert.equal(reachedRevision.steps[0].next.outcome, "allowed");
    if (setting === "one-time") {
      assert.equal(reachedRevision.firstUnresolved.movement, "introduced");
      assert.equal(reachedRevision.firstUnresolved.nextIndex, 1);
      assert.equal(reachedRevision.steps[1].next.status, "unresolved");
      assert.equal(reachedRevision.steps[1].next.outcome, "approval-required");
    } else {
      assert.equal(reachedRevision.firstUnresolved.movement, "unchanged");
      assert.equal(reachedRevision.firstUnresolved.nextIndex, null);
      assert.equal(reachedRevision.steps[1].next.status, "completed");
      assert.equal(reachedRevision.steps[1].next.outcome, "soft-warning");
    }

    // Variant 2: download lacks valid evidence, so load V2 becomes hypothetical.
    const downloadBlockedNext = makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting,
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      downloadValid: false,
      loadVersion: V2,
      loadApprovedVersion: V1,
      observedVersions,
    });
    const blockedRevision = compareApprovalFirstUnresolvedRevision(
      beforeJourney,
      downloadBlockedNext,
    );

    assert.equal(blockedRevision.firstUnresolved.movement, "introduced");
    assert.equal(blockedRevision.firstUnresolved.nextIndex, 0);
    assert.equal(blockedRevision.steps[0].next.status, "unresolved");
    assert.equal(blockedRevision.steps[0].next.outcome, "approval-required");
    assert.equal(blockedRevision.steps[1].next.status, "hypothetical");
    assert.equal(
      blockedRevision.steps[1].next.outcome,
      setting === "one-time" ? "approval-required" : "soft-warning",
    );
    assert.equal(blockedRevision.becameHypothetical.length, 1);
    assert.equal(blockedRevision.becameHypothetical[0].index, 1);

    // Variant 3: download scan failed, pausing at download across every setting.
    const downloadPausedNext = makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting,
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      downloadScan: "failed",
      loadVersion: V2,
      loadApprovedVersion: V1,
      observedVersions,
    });
    const pausedRevision = compareApprovalFirstUnresolvedRevision(
      beforeJourney,
      downloadPausedNext,
    );

    assert.equal(pausedRevision.firstUnresolved.nextIndex, 0);
    assert.equal(pausedRevision.steps[0].next.outcome, "paused");
    assert.equal(pausedRevision.steps[0].next.status, "unresolved");
    assert.equal(pausedRevision.steps[1].next.status, "hypothetical");
    assert.equal(
      pausedRevision.steps[1].next.outcome,
      setting === "one-time" ? "approval-required" : "soft-warning",
    );
  }
});

test("reversing which operation first needs an answer moves load into and out of hypothetical", () => {
  // Download blocked first, load V2 waiting behind it -> then download cleared, load V2 reached.
  const downloadBlocked = makeJourney({
    itemId: UPDATED_SKILL_ID,
    setting: "one-time",
    downloadVersion: V1,
    downloadApprovedVersion: V1,
    downloadValid: false,
    loadVersion: V2,
    loadApprovedVersion: V1,
  });
  const loadFirstUnresolved = makeJourney({
    itemId: UPDATED_SKILL_ID,
    setting: "one-time",
    downloadVersion: V1,
    downloadApprovedVersion: V1,
    loadVersion: V2,
    loadApprovedVersion: V1,
  });

  const movedLater = compareApprovalFirstUnresolvedRevision(
    downloadBlocked,
    loadFirstUnresolved,
  );
  assert.equal(movedLater.firstUnresolved.previousIndex, 0);
  assert.equal(movedLater.firstUnresolved.nextIndex, 1);
  assert.equal(movedLater.firstUnresolved.movement, "moved-later");
  assert.equal(movedLater.steps[0].next.status, "completed");
  assert.equal(movedLater.steps[1].next.status, "unresolved");
  assert.equal(movedLater.stoppedBeingHypothetical.length, 1);
  assert.equal(movedLater.stoppedBeingHypothetical[0].index, 1);
  assert.equal(movedLater.becameHypothetical.length, 0);

  // Reverse: load V2 was first unresolved -> download becomes blocked, pushing load to hypothetical.
  const movedEarlier = compareApprovalFirstUnresolvedRevision(
    loadFirstUnresolved,
    downloadBlocked,
  );
  assert.equal(movedEarlier.firstUnresolved.previousIndex, 1);
  assert.equal(movedEarlier.firstUnresolved.nextIndex, 0);
  assert.equal(movedEarlier.firstUnresolved.movement, "moved-earlier");
  assert.equal(movedEarlier.steps[0].next.status, "unresolved");
  assert.equal(movedEarlier.steps[1].next.status, "hypothetical");
  assert.equal(movedEarlier.becameHypothetical.length, 1);
  assert.equal(movedEarlier.becameHypothetical[0].index, 1);
  assert.equal(movedEarlier.stoppedBeingHypothetical.length, 0);

  // Under never-ask, clearing download makes the load soft-warning reachable directly.
  const neverAskObserved = [{ itemId: UPDATED_SKILL_ID, version: V1 }];
  const neverAskDownloadBlocked = makeJourney({
    itemId: UPDATED_SKILL_ID,
    setting: "never-ask",
    downloadVersion: V1,
    downloadScan: "failed",
    loadVersion: V2,
    observedVersions: neverAskObserved,
  });
  const neverAskDownloadCleared = makeJourney({
    itemId: UPDATED_SKILL_ID,
    setting: "never-ask",
    downloadVersion: V1,
    loadVersion: V2,
    observedVersions: neverAskObserved,
  });

  const resolvedWarning = compareApprovalFirstUnresolvedRevision(
    neverAskDownloadBlocked,
    neverAskDownloadCleared,
  );
  assert.equal(resolvedWarning.firstUnresolved.previousIndex, 0);
  assert.equal(resolvedWarning.firstUnresolved.nextIndex, null);
  assert.equal(resolvedWarning.firstUnresolved.movement, "resolved");
  assert.equal(resolvedWarning.steps[0].next.status, "completed");
  assert.equal(resolvedWarning.steps[1].next.status, "completed");
  assert.equal(resolvedWarning.steps[1].next.outcome, "soft-warning");
  assert.equal(resolvedWarning.stoppedBeingHypothetical.length, 1);
});

test("same-named tools on different servers and a new member keep distinct warning and stop results", () => {
  const beforeGrid = buildLoadGrid({
    includeNewMember: false,
    skillVersion: V1,
    toolAlphaFp: FP_A1,
  });
  const afterGrid = buildLoadGrid({
    includeNewMember: true,
    skillVersion: V1,
    toolAlphaFp: FP_A2,
  });

  const questionDiff = compareApprovalRevisionQuestions({
    before: beforeGrid,
    after: afterGrid,
  });
  const warningChanges = compareApprovalRevisionWarningChanges(questionDiff);

  assert.equal(questionDiff.unresolved.length, 0);
  assert.equal(warningChanges.unresolved.length, 0);
  assert.equal(
    questionDiff.bySetting["one-time"].appeared.includes(TOOL_ALPHA_ROW_KEY),
    true,
  );
  assert.equal(
    questionDiff.bySetting["one-time"].appeared.includes(TOOL_BETA_ROW_KEY),
    false,
  );
  assert.equal(
    questionDiff.bySetting["one-time"].appeared.includes(NEW_ROW_KEY),
    true,
  );
  assert.equal(
    questionDiff.bySetting["one-time-plus-updates"].appeared.includes(
      NEW_ROW_KEY,
    ),
    true,
  );
  assert.equal(
    questionDiff.bySetting["never-ask"].appeared.includes(NEW_ROW_KEY),
    false,
  );

  // Under one-time-plus-updates, server-alpha tool stops at download if unapproved,
  // while server-beta tool with the same display name stays completed.
  const alphaBlocked = makeJourney({
    itemId: TOOL_ALPHA_ID,
    setting: "one-time-plus-updates",
    downloadVersion: FP_A2,
    downloadApprovedVersion: FP_A1,
    downloadValid: false,
    loadVersion: FP_A2,
    loadApprovedVersion: FP_A1,
  });
  const betaClear = makeJourney({
    itemId: TOOL_BETA_ID,
    setting: "one-time-plus-updates",
    downloadVersion: FP_B1,
    downloadApprovedVersion: FP_B1,
    loadVersion: FP_B1,
    loadApprovedVersion: FP_B1,
  });

  const alphaRevision = compareApprovalFirstUnresolvedRevision(
    makeJourney({
      itemId: TOOL_ALPHA_ID,
      setting: "one-time-plus-updates",
      downloadVersion: FP_A1,
      downloadApprovedVersion: FP_A1,
      loadVersion: FP_A1,
      loadApprovedVersion: FP_A1,
    }),
    alphaBlocked,
  );
  const betaRevision = compareApprovalFirstUnresolvedRevision(
    betaClear,
    betaClear,
  );

  assert.equal(alphaRevision.firstUnresolved.nextIndex, 0);
  assert.equal(alphaRevision.steps[1].next.status, "hypothetical");
  assert.equal(alphaRevision.steps[1].next.outcome, "soft-warning");
  assert.equal(betaRevision.firstUnresolved.nextIndex, null);
  assert.equal(betaRevision.steps[1].next.status, "completed");
  assert.equal(betaRevision.steps[1].next.outcome, "allowed");

  // New member added without prior approval stops at download under
  // one-time and one-time-plus-updates, but is allowed under never-ask.
  for (const setting of SETTINGS) {
    const newMemberBefore = deepFreeze({
      itemId: NEW_SKILL_ID,
      steps: [],
    });
    const newMemberAfter = makeJourney({
      itemId: NEW_SKILL_ID,
      setting,
      downloadVersion: V_NEW,
      downloadApprovedVersion: undefined,
      downloadIsNewItem: true,
      loadVersion: V_NEW,
      loadApprovedVersion: undefined,
      loadIsNewItem: true,
    });
    const newMemberRev = compareApprovalFirstUnresolvedRevision(
      newMemberBefore,
      newMemberAfter,
    );

    if (setting === "never-ask") {
      assert.equal(newMemberRev.firstUnresolved.nextIndex, null);
      assert.equal(newMemberRev.steps[0].next.outcome, "allowed");
      assert.equal(newMemberRev.steps[1].next.outcome, "allowed");
    } else {
      assert.equal(newMemberRev.firstUnresolved.nextIndex, 0);
      assert.equal(newMemberRev.steps[0].next.outcome, "approval-required");
      assert.equal(newMemberRev.steps[1].next.status, "hypothetical");
      assert.equal(newMemberRev.steps[1].next.outcome, "approval-required");
    }
  }
});

test("comparison outputs are frozen and pure without granting or mutating inputs", () => {
  const beforeGrid = buildLoadGrid({
    includeNewMember: false,
    skillVersion: V1,
    toolAlphaFp: FP_A1,
  });
  const afterGrid = buildLoadGrid({
    includeNewMember: true,
    skillVersion: V2,
    toolAlphaFp: FP_A2,
  });

  const questionDiff = compareApprovalRevisionQuestions({
    before: beforeGrid,
    after: afterGrid,
  });
  const warningChanges = compareApprovalRevisionWarningChanges(questionDiff);
  const revision = compareApprovalFirstUnresolvedRevision(
    makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting: "one-time-plus-updates",
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      loadVersion: V1,
      loadApprovedVersion: V1,
    }),
    makeJourney({
      itemId: UPDATED_SKILL_ID,
      setting: "one-time-plus-updates",
      downloadVersion: V1,
      downloadApprovedVersion: V1,
      downloadValid: false,
      loadVersion: V2,
      loadApprovedVersion: V1,
    }),
  );

  assert.equal(Object.isFrozen(beforeGrid), true);
  assert.equal(Object.isFrozen(afterGrid), true);
  assert.equal(Object.isFrozen(questionDiff), true);
  assert.equal(Object.isFrozen(warningChanges), true);
  assert.equal(Object.isFrozen(revision), true);
  assert.equal(Object.isFrozen(revision.firstUnresolved), true);
  assert.equal(Object.isFrozen(revision.steps), true);
});
