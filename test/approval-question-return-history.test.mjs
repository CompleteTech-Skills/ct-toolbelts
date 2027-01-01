import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { buildApprovalQuestionReturnHistory } from "../packages/core/src/approval-question-return-history.ts";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:return-history-demo";
const OPERATIONS = ["search", "download", "load", "unload"];

function makeEvidence(setting, overrides = {}) {
  return {
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    operations: [...OPERATIONS],
    ...overrides,
  };
}

function makeAllColumns(buildColumn, omitSettings = []) {
  const columns = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    columns[setting] = buildColumn(setting);
  }
  return columns;
}

function buildGrid({
  belt,
  buildColumn,
  operation = "load",
  scope = SCOPE,
  scopeId = SCOPE_ID,
  omitSettings = [],
}) {
  return compareApprovalVersionTransitions({
    belt,
    operation,
    scope,
    scopeId,
    columns: makeAllColumns(buildColumn, omitSettings),
  });
}

function skillEntry(repo, path, name, commit) {
  return { kind: "skill", repo, path, name, commit };
}

function toolServer(server, tools) {
  return { kind: "tool", server, tools };
}

function skillFact({
  repo,
  path,
  commit,
  approvedVersion,
  scan = "passed",
  isNewItem = false,
  setting,
}) {
  const itemId = `${repo}/${path}`;
  return {
    repo,
    path,
    commit,
    isNewItem,
    scan,
    evidence:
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
          }),
  };
}

function toolFact({
  server,
  name,
  fingerprint,
  approvedVersion,
  scan = "passed",
  isNewItem = false,
  setting,
}) {
  const itemId = `${server}/${name}`;
  return {
    server,
    name,
    fingerprint,
    isNewItem,
    scan,
    evidence:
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
          }),
  };
}

function memberByItemId(history, itemId) {
  const found = history.members.find((m) => m.itemId === itemId);
  assert.ok(found, `Expected member ${itemId} in history`);
  return found;
}

test("detects a skill rollback where a question disappears and returns", () => {
  const makeRev = (commit) =>
    buildGrid({
      belt: {
        items: [
          skillEntry(
            "github.com/acme/skills",
            "skills/pin",
            "pin-skill",
            commit,
          ),
        ],
      },
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting, {
          observedVersions:
            setting === "never-ask"
              ? [
                  {
                    itemId: "github.com/acme/skills/skills/pin",
                    version: COMMIT_V1,
                  },
                ]
              : undefined,
        }),
        skillFacts: [
          skillFact({
            repo: "github.com/acme/skills",
            path: "skills/pin",
            commit,
            approvedVersion: COMMIT_V1,
            setting,
          }),
        ],
        toolFacts: [],
      }),
    });

  // Starts on v2 (question active), rolls back to v1 (question disappears), returns to v2 (question returns).
  const rev1 = makeRev(COMMIT_V2);
  const rev2 = makeRev(COMMIT_V1);
  const rev3 = makeRev(COMMIT_V2);

  const step1 = compareApprovalRevisionQuestions({ before: rev1, after: rev2 });
  const step2 = compareApprovalRevisionQuestions({ before: rev2, after: rev3 });
  const direct = compareApprovalRevisionQuestions({
    before: rev1,
    after: rev3,
  });

  // Direct comparison of rev1 and rev3 sees an apparently identical stayed-question revision.
  assert.equal(
    direct.rows[0].settings["one-time"].transition,
    "stayed-question",
  );

  const history = buildApprovalQuestionReturnHistory({ diffs: [step1, step2] });
  const member = memberByItemId(history, "github.com/acme/skills/skills/pin");

  const oneTime = member.settings["one-time"];
  assert.equal(oneTime.classification, "returned-after-removal");
  assert.equal(oneTime.returnedAfterRemoval, true);
  assert.equal(oneTime.uninterruptedQuestion, false);
  assert.equal(oneTime.returnEvents.length, 1);
  assert.deepEqual(oneTime.returnEvents[0], {
    disappearedAtStep: 0,
    returnedAtStep: 1,
    gapSteps: 1,
    disappearanceCause: "version-changed",
    returnCause: "version-changed",
  });

  assert.equal(
    member.settings["one-time-plus-updates"].classification,
    "never-question",
  );
  assert.equal(member.settings["never-ask"].classification, "never-question");
  assert.equal(history.summary.anyReturnedAfterRemoval, true);
  assert.equal(history.summary.anyUninterruptedQuestion, false);
  assert.equal(history.bySetting["one-time"].counts.returnedAfterRemoval, 1);
  assert.equal(Object.isFrozen(history), true);
  assert.equal(Object.isFrozen(history.members), true);
  assert.equal(Object.isFrozen(oneTime.returnEvents), true);
});

test("distinguishes uninterrupted questions from removal and reintroduction", () => {
  const makeRev = (includeFlaky) =>
    buildGrid({
      belt: {
        items: [
          skillEntry(
            "github.com/acme/skills",
            "skills/always-ask",
            "always-ask",
            COMMIT_V2,
          ),
          ...(includeFlaky
            ? [
                skillEntry(
                  "github.com/acme/skills",
                  "skills/flaky",
                  "flaky",
                  COMMIT_V2,
                ),
              ]
            : []),
        ],
      },
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting, {
          observedVersions:
            setting === "never-ask"
              ? [
                  {
                    itemId: "github.com/acme/skills/skills/always-ask",
                    version: COMMIT_V1,
                  },
                  ...(includeFlaky
                    ? [
                        {
                          itemId: "github.com/acme/skills/skills/flaky",
                          version: COMMIT_V1,
                        },
                      ]
                    : []),
                ]
              : undefined,
        }),
        skillFacts: [
          skillFact({
            repo: "github.com/acme/skills",
            path: "skills/always-ask",
            commit: COMMIT_V2,
            approvedVersion: COMMIT_V1,
            setting,
          }),
          ...(includeFlaky
            ? [
                skillFact({
                  repo: "github.com/acme/skills",
                  path: "skills/flaky",
                  commit: COMMIT_V2,
                  approvedVersion: COMMIT_V1,
                  setting,
                }),
              ]
            : []),
        ],
        toolFacts: [],
      }),
    });

  const rev1 = makeRev(true);
  const rev2 = makeRev(false);
  const rev3 = makeRev(false);
  const rev4 = makeRev(true);

  const history = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: rev1, after: rev2 }),
      compareApprovalRevisionQuestions({ before: rev2, after: rev3 }),
      compareApprovalRevisionQuestions({ before: rev3, after: rev4 }),
    ],
  });

  const steady = memberByItemId(
    history,
    "github.com/acme/skills/skills/always-ask",
  );
  assert.equal(
    steady.settings["one-time"].classification,
    "uninterrupted-question",
  );
  assert.equal(steady.settings["one-time"].uninterruptedQuestion, true);
  assert.equal(steady.settings["one-time"].returnedAfterRemoval, false);

  const flaky = memberByItemId(history, "github.com/acme/skills/skills/flaky");
  assert.equal(
    flaky.settings["one-time"].classification,
    "returned-after-removal",
  );
  assert.equal(flaky.settings["one-time"].uninterruptedQuestion, false);
  assert.equal(flaky.settings["one-time"].returnEvents.length, 1);
  assert.deepEqual(flaky.settings["one-time"].returnEvents[0], {
    disappearedAtStep: 0,
    returnedAtStep: 2,
    gapSteps: 2,
    disappearanceCause: "member-removed",
    returnCause: "member-added",
  });
  assert.equal(flaky.settings["one-time"].steps[1].status, "absent");
  assert.equal(history.summary.anyUninterruptedQuestion, true);
  assert.equal(history.summary.anyReturnedAfterRemoval, true);
});

test("does not bridge a tool returning under a different server", () => {
  const makeToolRev = (server, fingerprint) =>
    buildGrid({
      belt: {
        items:
          server === null
            ? []
            : [toolServer(server, [{ name: "check", fingerprint }])],
      },
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting),
        skillFacts: [],
        toolFacts:
          server === null
            ? []
            : [
                toolFact({
                  server,
                  name: "check",
                  fingerprint,
                  approvedVersion: FP_A,
                  isNewItem: server === "srv-b",
                  setting,
                }),
              ],
      }),
    });

  const rev1 = makeToolRev("srv-a", FP_B);
  const rev2 = makeToolRev(null, FP_B);
  const rev3 = makeToolRev("srv-b", FP_B);

  const history = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: rev1, after: rev2 }),
      compareApprovalRevisionQuestions({ before: rev2, after: rev3 }),
    ],
  });

  const oldTool = memberByItemId(history, "srv-a/check");
  const newTool = memberByItemId(history, "srv-b/check");

  assert.equal(oldTool.settings["one-time"].classification, "disappeared");
  assert.equal(oldTool.settings["one-time"].returnedAfterRemoval, false);
  assert.equal(newTool.settings["one-time"].classification, "appeared");
  assert.equal(newTool.settings["one-time"].returnedAfterRemoval, false);
  assert.equal(history.summary.anyReturnedAfterRemoval, false);
  assert.equal(history.members.length, 2);
});

test("tracks a new belt member differently under one-time-plus-updates and never-ask", () => {
  const before = buildGrid({
    belt: {
      items: [toolServer("srv-core", [{ name: "ping", fingerprint: FP_A }])],
    },
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [{ itemId: "srv-core/ping", version: FP_A }]
            : undefined,
      }),
      skillFacts: [],
      toolFacts: [
        toolFact({
          server: "srv-core",
          name: "ping",
          fingerprint: FP_A,
          approvedVersion: FP_A,
          setting,
        }),
      ],
    }),
  });

  const after = buildGrid({
    belt: {
      items: [
        toolServer("srv-core", [
          { name: "ping", fingerprint: FP_A },
          { name: "added_tool", fingerprint: FP_B },
        ]),
      ],
    },
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [{ itemId: "srv-core/ping", version: FP_A }]
            : undefined,
      }),
      skillFacts: [],
      toolFacts: [
        toolFact({
          server: "srv-core",
          name: "ping",
          fingerprint: FP_A,
          approvedVersion: FP_A,
          setting,
        }),
        toolFact({
          server: "srv-core",
          name: "added_tool",
          fingerprint: FP_B,
          isNewItem: true,
          scan: "passed",
          setting,
        }),
      ],
    }),
  });

  const diff = compareApprovalRevisionQuestions({ before, after });
  const history = buildApprovalQuestionReturnHistory({ diffs: [diff] });
  const added = memberByItemId(history, "srv-core/added_tool");

  assert.equal(added.settings["one-time"].classification, "appeared");
  assert.equal(
    added.settings["one-time-plus-updates"].classification,
    "appeared",
  );
  assert.equal(added.settings["never-ask"].classification, "never-question");
  assert.equal(history.bySetting["one-time-plus-updates"].counts.appeared, 1);
  assert.equal(history.bySetting["never-ask"].counts.neverQuestion, 2);
  assert.equal(history.bySetting["never-ask"].counts.appeared, 0);
});

test("never bridges across missing columns or ambiguous identities", () => {
  const makeSkillRev = (commit, omitSettings = []) =>
    buildGrid({
      belt: {
        items: [
          skillEntry(
            "github.com/acme/skills",
            "skills/pin",
            "pin-skill",
            commit,
          ),
        ],
      },
      omitSettings,
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting),
        skillFacts: [
          skillFact({
            repo: "github.com/acme/skills",
            path: "skills/pin",
            commit,
            approvedVersion: COMMIT_V1,
            setting,
          }),
        ],
        toolFacts: [],
      }),
    });

  // Missing column breaks the chain between disappearance at step 0 and reappearance at step 2.
  const rev1 = makeSkillRev(COMMIT_V2);
  const rev2 = makeSkillRev(COMMIT_V1);
  const rev3 = makeSkillRev(COMMIT_V1, ["one-time"]);
  const rev4 = makeSkillRev(COMMIT_V2);

  const missingHistory = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: rev1, after: rev2 }),
      compareApprovalRevisionQuestions({ before: rev2, after: rev3 }),
      compareApprovalRevisionQuestions({ before: rev3, after: rev4 }),
    ],
  });

  const missingMember = memberByItemId(
    missingHistory,
    "github.com/acme/skills/skills/pin",
  );
  assert.equal(
    missingMember.settings["one-time"].classification,
    "unavailable",
  );
  assert.equal(missingMember.settings["one-time"].hasUnavailableStep, true);
  assert.equal(missingMember.settings["one-time"].returnedAfterRemoval, false);
  assert.equal(
    missingMember.settings["one-time"].blockedReturnByUnavailable,
    true,
  );
  assert.equal(missingHistory.summary.anyUnavailable, true);
  assert.equal(missingHistory.summary.anyReturnedAfterRemoval, false);

  // Ambiguous duplicate identity also breaks the chain and is never bridged.
  const duplicateRev = buildGrid({
    belt: {
      items: [
        skillEntry("github.com/acme/skills", "skills/pin", "dup-a", COMMIT_V1),
        skillEntry("github.com/acme/skills", "skills/pin", "dup-b", COMMIT_V2),
      ],
    },
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting),
      skillFacts: [],
      toolFacts: [],
    }),
  });

  const ambiguousHistory = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({ before: rev1, after: rev2 }),
      compareApprovalRevisionQuestions({ before: rev2, after: duplicateRev }),
      compareApprovalRevisionQuestions({ before: duplicateRev, after: rev4 }),
    ],
  });

  const ambiguousMember = memberByItemId(
    ambiguousHistory,
    "github.com/acme/skills/skills/pin",
  );
  assert.equal(
    ambiguousMember.settings["one-time"].classification,
    "ambiguous",
  );
  assert.equal(ambiguousMember.settings["one-time"].hasAmbiguousStep, true);
  assert.equal(
    ambiguousMember.settings["one-time"].returnedAfterRemoval,
    false,
  );
  assert.equal(
    ambiguousMember.settings["one-time"].blockedReturnByAmbiguous,
    true,
  );
  assert.equal(ambiguousHistory.summary.anyAmbiguous, true);
  assert.equal(ambiguousHistory.unresolvedSteps.length, 2);
});

test("missing columns block membership return events, including empty revisions", () => {
  const makeSkillRev = (commit, omitSettings = []) =>
    buildGrid({
      belt: {
        items: [
          skillEntry(
            "github.com/acme/skills",
            "skills/pin",
            "pin-skill",
            commit,
          ),
        ],
      },
      omitSettings,
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting),
        skillFacts: [
          skillFact({
            repo: "github.com/acme/skills",
            path: "skills/pin",
            commit,
            approvedVersion: COMMIT_V1,
            setting,
          }),
        ],
        toolFacts: [],
      }),
    });
  const emptyWithoutOneTime = buildGrid({
    belt: { items: [] },
    omitSettings: ["one-time"],
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting),
      skillFacts: [],
      toolFacts: [],
    }),
  });
  const questioned = makeSkillRev(COMMIT_V2);
  const reintroduced = makeSkillRev(COMMIT_V1);
  const history = buildApprovalQuestionReturnHistory({
    diffs: [
      compareApprovalRevisionQuestions({
        before: questioned,
        after: emptyWithoutOneTime,
      }),
      compareApprovalRevisionQuestions({
        before: emptyWithoutOneTime,
        after: reintroduced,
      }),
    ],
  });

  const member = memberByItemId(history, "github.com/acme/skills/skills/pin");
  assert.equal(member.settings["one-time"].returnedAfterRemoval, false);
  assert.deepEqual(member.settings["one-time"].returnEvents, []);
  assert.equal(member.settings["one-time"].blockedReturnByUnavailable, true);
});

test("reports unavailable columns when no members exist", () => {
  const emptyGrid = (omitSettings) =>
    buildGrid({
      belt: { items: [] },
      omitSettings,
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting),
        skillFacts: [],
        toolFacts: [],
      }),
    });
  const before = emptyGrid(["one-time"]);
  const after = emptyGrid(["one-time"]);
  const diff = compareApprovalRevisionQuestions({ before, after });
  assert.equal(diff.summary.anyUnavailable, true);

  const history = buildApprovalQuestionReturnHistory({ diffs: [diff] });
  assert.equal(history.members.length, 0);
  assert.equal(history.summary.anyUnavailable, true);
});

test("keeps a paused outcome visible even if no question is counted", () => {
  // Synthetic diff where outcome is "paused" but questionBefore/questionAfter are both false.
  const syntheticSettings = {};
  const syntheticBySetting = {};
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    syntheticSettings[setting] = Object.freeze({
      setting,
      transition: "stayed-clear",
      cause: "evidence-changed",
      beforeAvailable: true,
      afterAvailable: true,
      questionBefore: false,
      questionAfter: false,
      beforeOutcome: "allowed",
      afterOutcome: "paused",
      beforeReason: "ok",
      afterReason: "Failed scan pauses item.",
      versionChanged: false,
      outcomeChanged: true,
      reasonChanged: true,
    });
    syntheticBySetting[setting] = Object.freeze({
      setting,
      availableInBefore: true,
      availableInAfter: true,
      questionsBefore: 0,
      questionsAfter: 0,
      netQuestionChange: 0,
      appeared: [],
      disappeared: [],
      stayedQuestion: [],
      stayedClear: ["skill:github.com/acme/skills\0skills/paused"],
      unavailable: [],
      questionSetChanged: false,
      swappedWithoutTotalChange: false,
      counts: {
        appeared: 0,
        disappeared: 0,
        stayedQuestion: 0,
        stayedClear: 1,
        unavailable: 0,
      },
      questionChangesByCause: {
        memberAdded: { appeared: 0, disappeared: 0 },
        memberRemoved: { appeared: 0, disappeared: 0 },
        versionChanged: { appeared: 0, disappeared: 0 },
        evidenceChanged: { appeared: 0, disappeared: 0 },
      },
    });
  }

  const syntheticDiff = Object.freeze({
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    settings: APPROVAL_TRANSITION_SETTINGS,
    rows: [
      {
        kind: "skill",
        rowKey: "skill:github.com/acme/skills\0skills/paused",
        itemId: "github.com/acme/skills/skills/paused",
        name: "paused-skill",
        repo: "github.com/acme/skills",
        path: "skills/paused",
        server: null,
        membershipChange: "version-unchanged",
        beforeVersion: COMMIT_V1,
        afterVersion: COMMIT_V1,
        versionChanged: false,
        evidenceChanged: true,
        settings: syntheticSettings,
      },
    ],
    added: [],
    removed: [],
    versionChanged: [],
    evidenceChanged: [],
    unresolved: [],
    bySetting: syntheticBySetting,
    summary: {
      totalResolvedRows: 1,
      addedCount: 0,
      removedCount: 0,
      versionChangedCount: 0,
      evidenceChangedCount: 1,
      unresolvedCount: 0,
      anyQuestionChange: false,
      anyUnavailable: false,
    },
  });

  const history = buildApprovalQuestionReturnHistory({
    diffs: [syntheticDiff],
  });
  const member = memberByItemId(
    history,
    "github.com/acme/skills/skills/paused",
  );

  assert.equal(history.summary.anyPausedOutcome, true);
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    assert.equal(member.settings[setting].classification, "never-question");
    assert.equal(member.settings[setting].everPaused, true);
    assert.deepEqual(member.settings[setting].pausedStepIndices, [0]);
    assert.equal(member.settings[setting].steps[0].hasPausedOutcome, true);
    assert.equal(member.settings[setting].steps[0].afterOutcome, "paused");
    assert.equal(history.bySetting[setting].anyPausedOutcome, true);
    assert.equal(history.bySetting[setting].counts.pausedMembers, 1);
  }
});

test("rejects changes of operation, scope, empty input, and never mutates inputs", () => {
  const makeGrid = (operation, scope = SCOPE, scopeId = SCOPE_ID) =>
    buildGrid({
      operation,
      scope,
      scopeId,
      belt: {
        items: [
          skillEntry(
            "github.com/acme/skills",
            "skills/ok",
            "ok-skill",
            COMMIT_V1,
          ),
        ],
      },
      buildColumn: (setting) => ({
        evidence: makeEvidence(setting, { scope, scopeId }),
        skillFacts: [],
        toolFacts: [],
      }),
    });

  const loadDiff = compareApprovalRevisionQuestions({
    before: makeGrid("load"),
    after: makeGrid("load"),
  });
  const downloadDiff = compareApprovalRevisionQuestions({
    before: makeGrid("download"),
    after: makeGrid("download"),
  });
  const otherScopeIdDiff = compareApprovalRevisionQuestions({
    before: makeGrid("load", SCOPE, "belt:other"),
    after: makeGrid("load", SCOPE, "belt:other"),
  });
  const otherScopeDiff = compareApprovalRevisionQuestions({
    before: makeGrid("load", "organization", SCOPE_ID),
    after: makeGrid("load", "organization", SCOPE_ID),
  });

  assert.throws(
    () => buildApprovalQuestionReturnHistory({ diffs: [] }),
    RangeError,
  );
  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({ diffs: [loadDiff, downloadDiff] }),
    RangeError,
  );
  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({
        diffs: [loadDiff, otherScopeIdDiff],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      buildApprovalQuestionReturnHistory({ diffs: [loadDiff, otherScopeDiff] }),
    RangeError,
  );
  assert.throws(() => buildApprovalQuestionReturnHistory(null), TypeError);

  const snapshot = JSON.stringify(loadDiff);
  buildApprovalQuestionReturnHistory({ diffs: [loadDiff] });
  assert.equal(JSON.stringify(loadDiff), snapshot);
});
