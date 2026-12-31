import test from "node:test";
import assert from "node:assert/strict";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";

const COMMIT_V1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_V2 = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_V3 = "2123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:revision-diff-demo";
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

test("separates additions, removals, version changes, and evidence-only changes per setting", () => {
  const beforeBelt = {
    items: [
      skillEntry(
        "github.com/acme/skills",
        "skills/removed",
        "removed-skill",
        COMMIT_V1,
      ),
      skillEntry(
        "github.com/acme/skills",
        "skills/updated",
        "updated-skill",
        COMMIT_V1,
      ),
      skillEntry(
        "github.com/acme/skills",
        "skills/evidence-shift",
        "evidence-skill",
        COMMIT_V1,
      ),
      toolServer("srv-core", [{ name: "ping", fingerprint: FP_A }]),
    ],
  };

  const afterBelt = {
    items: [
      skillEntry(
        "github.com/acme/skills",
        "skills/updated",
        "updated-skill",
        COMMIT_V2,
      ),
      skillEntry(
        "github.com/acme/skills",
        "skills/evidence-shift",
        "evidence-skill",
        COMMIT_V1,
      ),
      toolServer("srv-core", [
        { name: "ping", fingerprint: FP_A },
        { name: "added_tool", fingerprint: FP_B },
      ]),
    ],
  };

  const before = buildGrid({
    belt: beforeBelt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [
                {
                  itemId: "github.com/acme/skills/skills/removed",
                  version: COMMIT_V1,
                },
                {
                  itemId: "github.com/acme/skills/skills/updated",
                  version: COMMIT_V1,
                },
                {
                  itemId: "github.com/acme/skills/skills/evidence-shift",
                  version: COMMIT_V1,
                },
                { itemId: "srv-core/ping", version: FP_A },
              ]
            : undefined,
      }),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/removed",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V3,
          setting,
        }),
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/updated",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          setting,
        }),
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/evidence-shift",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          scan: "passed",
          setting,
        }),
      ],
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
    belt: afterBelt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [
                {
                  itemId: "github.com/acme/skills/skills/updated",
                  version: COMMIT_V1,
                },
                {
                  itemId: "github.com/acme/skills/skills/evidence-shift",
                  version: COMMIT_V1,
                },
                { itemId: "srv-core/ping", version: FP_A },
              ]
            : undefined,
      }),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/updated",
          commit: COMMIT_V2,
          approvedVersion: COMMIT_V1,
          setting,
        }),
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/evidence-shift",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          scan: "missing",
          setting,
        }),
      ],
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

  assert.equal(diff.operation, "load");
  assert.equal(diff.scope, SCOPE);
  assert.equal(diff.scopeId, SCOPE_ID);
  assert.deepEqual(diff.summary, {
    totalResolvedRows: 5,
    addedCount: 1,
    removedCount: 1,
    versionChangedCount: 1,
    evidenceChangedCount: 1,
    unresolvedCount: 0,
    anyQuestionChange: true,
    anyUnavailable: false,
  });

  assert.equal(diff.added[0].itemId, "srv-core/added_tool");
  assert.equal(diff.removed[0].itemId, "github.com/acme/skills/skills/removed");
  assert.equal(
    diff.versionChanged[0].itemId,
    "github.com/acme/skills/skills/updated",
  );
  assert.equal(
    diff.evidenceChanged[0].itemId,
    "github.com/acme/skills/skills/evidence-shift",
  );

  // one-time:
  // - removed skill had a question (COMMIT_V1 != COMMIT_V3) -> disappeared (member-removed)
  // - updated skill changed version -> appeared (version-changed)
  // - evidence-shift skill scan became missing -> appeared (evidence-changed)
  // - added_tool is new -> appeared (member-added)
  const oneTime = diff.bySetting["one-time"];
  assert.deepEqual(oneTime.questionChangesByCause, {
    memberAdded: { appeared: 1, disappeared: 0 },
    memberRemoved: { appeared: 0, disappeared: 1 },
    versionChanged: { appeared: 1, disappeared: 0 },
    evidenceChanged: { appeared: 1, disappeared: 0 },
  });

  // one-time-plus-updates:
  // - removed skill was soft-warning (no question) -> stayed-clear
  // - updated skill is soft-warning (no question) -> stayed-clear
  // - evidence-shift scan became missing -> appeared (evidence-changed)
  // - added_tool is new -> appeared (member-added)
  const updates = diff.bySetting["one-time-plus-updates"];
  assert.deepEqual(updates.questionChangesByCause, {
    memberAdded: { appeared: 1, disappeared: 0 },
    memberRemoved: { appeared: 0, disappeared: 0 },
    versionChanged: { appeared: 0, disappeared: 0 },
    evidenceChanged: { appeared: 1, disappeared: 0 },
  });

  // never-ask:
  // - added_tool is covered by scope grant -> stayed-clear
  // - evidence-shift scan became missing -> appeared (evidence-changed)
  const neverAsk = diff.bySetting["never-ask"];
  assert.deepEqual(neverAsk.questionChangesByCause, {
    memberAdded: { appeared: 0, disappeared: 0 },
    memberRemoved: { appeared: 0, disappeared: 0 },
    versionChanged: { appeared: 0, disappeared: 0 },
    evidenceChanged: { appeared: 1, disappeared: 0 },
  });

  assert.equal(Object.isFrozen(diff), true);
  assert.equal(Object.isFrozen(diff.rows), true);
  assert.equal(Object.isFrozen(diff.bySetting), true);
  assert.equal(Object.isFrozen(diff.summary), true);
});

test("matches reordered members identically by exact repo/path and server/name", () => {
  const beltA = {
    items: [
      skillEntry("github.com/acme/skills", "alpha", "shared", COMMIT_V1),
      skillEntry("github.com/acme/skills", "beta", "shared", COMMIT_V2),
      toolServer("srv-a", [{ name: "check", fingerprint: FP_A }]),
      toolServer("srv-b", [{ name: "check", fingerprint: FP_B }]),
    ],
  };

  const beltB = {
    items: [
      toolServer("srv-b", [{ name: "check", fingerprint: FP_B }]),
      skillEntry("github.com/acme/skills", "beta", "shared", COMMIT_V2),
      toolServer("srv-a", [{ name: "check", fingerprint: FP_A }]),
      skillEntry("github.com/acme/skills", "alpha", "shared", COMMIT_V1),
    ],
  };

  const makeCols = (setting) => ({
    evidence: makeEvidence(setting, {
      observedVersions:
        setting === "never-ask"
          ? [
              { itemId: "github.com/acme/skills/alpha", version: COMMIT_V1 },
              { itemId: "github.com/acme/skills/beta", version: COMMIT_V2 },
              { itemId: "srv-a/check", version: FP_A },
              { itemId: "srv-b/check", version: FP_B },
            ]
          : undefined,
    }),
    skillFacts: [
      skillFact({
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_V1,
        approvedVersion: COMMIT_V1,
        setting,
      }),
      skillFact({
        repo: "github.com/acme/skills",
        path: "beta",
        commit: COMMIT_V2,
        approvedVersion: COMMIT_V2,
        setting,
      }),
    ],
    toolFacts: [
      toolFact({
        server: "srv-a",
        name: "check",
        fingerprint: FP_A,
        approvedVersion: FP_A,
        setting,
      }),
      toolFact({
        server: "srv-b",
        name: "check",
        fingerprint: FP_B,
        approvedVersion: FP_B,
        setting,
      }),
    ],
  });

  const before = buildGrid({ belt: beltA, buildColumn: makeCols });
  const after = buildGrid({ belt: beltB, buildColumn: makeCols });
  const diff = compareApprovalRevisionQuestions({ before, after });

  assert.equal(diff.summary.totalResolvedRows, 4);
  assert.equal(diff.summary.addedCount, 0);
  assert.equal(diff.summary.removedCount, 0);
  assert.equal(diff.summary.versionChangedCount, 0);
  assert.equal(diff.summary.evidenceChangedCount, 0);
  assert.equal(diff.summary.anyQuestionChange, false);

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    assert.equal(diff.bySetting[setting].counts.stayedClear, 4);
    assert.equal(diff.bySetting[setting].questionSetChanged, false);
  }
});

test("detects unchanged question totals hiding a swap", () => {
  const belt = {
    items: [
      skillEntry("github.com/acme/skills", "skills/a", "skill-a", COMMIT_V1),
      skillEntry("github.com/acme/skills", "skills/b", "skill-b", COMMIT_V1),
    ],
  };

  const before = buildGrid({
    belt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/a",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V2, // question in before for one-time
          setting,
        }),
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/b",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1, // clear in before
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const after = buildGrid({
    belt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/a",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1, // clear in after
          setting,
        }),
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/b",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V2, // question in after for one-time
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const diff = compareApprovalRevisionQuestions({ before, after });
  const oneTime = diff.bySetting["one-time"];

  assert.equal(oneTime.questionsBefore, 1);
  assert.equal(oneTime.questionsAfter, 1);
  assert.equal(oneTime.netQuestionChange, 0);
  assert.equal(oneTime.questionSetChanged, true);
  assert.equal(oneTime.swappedWithoutTotalChange, true);
  assert.deepEqual(oneTime.appeared, [
    "skill:github.com/acme/skills\0skills/b",
  ]);
  assert.deepEqual(oneTime.disappeared, [
    "skill:github.com/acme/skills\0skills/a",
  ]);
});

test("tracks a paused member across all three settings", () => {
  const belt = {
    items: [
      skillEntry(
        "github.com/acme/skills",
        "skills/paused",
        "paused-skill",
        COMMIT_V1,
      ),
    ],
  };

  const before = buildGrid({
    belt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [
                {
                  itemId: "github.com/acme/skills/skills/paused",
                  version: COMMIT_V1,
                },
              ]
            : undefined,
      }),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/paused",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          scan: "passed",
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const after = buildGrid({
    belt,
    buildColumn: (setting) => ({
      evidence: makeEvidence(setting, {
        observedVersions:
          setting === "never-ask"
            ? [
                {
                  itemId: "github.com/acme/skills/skills/paused",
                  version: COMMIT_V1,
                },
              ]
            : undefined,
      }),
      skillFacts: [
        skillFact({
          repo: "github.com/acme/skills",
          path: "skills/paused",
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          scan: "failed",
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const diff = compareApprovalRevisionQuestions({ before, after });
  const row = diff.rows[0];
  assert.equal(row.membershipChange, "version-unchanged");
  assert.equal(row.evidenceChanged, true);

  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const cell = row.settings[setting];
    assert.equal(cell.transition, "appeared");
    assert.equal(cell.cause, "evidence-changed");
    assert.equal(cell.beforeOutcome, "allowed");
    assert.equal(cell.afterOutcome, "paused");
    assert.equal(diff.bySetting[setting].counts.appeared, 1);
  }
});

test("handles a returning version sequence (v1 -> v2 -> v1)", () => {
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
            scan: "passed",
            setting,
          }),
        ],
        toolFacts: [],
      }),
    });

  const rev1 = makeRev(COMMIT_V1);
  const rev2 = makeRev(COMMIT_V2);
  const rev3 = makeRev(COMMIT_V1);

  const step1 = compareApprovalRevisionQuestions({ before: rev1, after: rev2 });
  assert.equal(step1.rows[0].membershipChange, "version-changed");
  assert.equal(step1.rows[0].settings["one-time"].transition, "appeared");
  assert.equal(step1.rows[0].settings["one-time"].cause, "version-changed");
  assert.equal(
    step1.rows[0].settings["one-time-plus-updates"].transition,
    "stayed-clear",
  );
  assert.equal(step1.rows[0].settings["never-ask"].transition, "stayed-clear");

  const step2 = compareApprovalRevisionQuestions({ before: rev2, after: rev3 });
  assert.equal(step2.rows[0].membershipChange, "version-changed");
  assert.equal(step2.rows[0].settings["one-time"].transition, "disappeared");
  assert.equal(step2.rows[0].settings["one-time"].cause, "version-changed");
  assert.equal(
    step2.rows[0].settings["one-time-plus-updates"].transition,
    "stayed-clear",
  );

  const roundTrip = compareApprovalRevisionQuestions({
    before: rev1,
    after: rev3,
  });
  assert.equal(roundTrip.rows[0].membershipChange, "version-unchanged");
  assert.equal(
    roundTrip.rows[0].settings["one-time"].transition,
    "stayed-clear",
  );
  assert.equal(roundTrip.rows[0].settings["one-time"].cause, "none");
  assert.equal(roundTrip.summary.anyQuestionChange, false);
});

test("treats a missing column as unavailable without affecting sibling settings", () => {
  const belt = {
    items: [
      skillEntry(
        "github.com/acme/skills",
        "skills/pin",
        "pin-skill",
        COMMIT_V1,
      ),
    ],
  };

  const before = buildGrid({
    belt,
    omitSettings: ["one-time-plus-updates"],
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
          commit: COMMIT_V1,
          approvedVersion: COMMIT_V1,
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const after = buildGrid({
    belt: {
      items: [
        skillEntry(
          "github.com/acme/skills",
          "skills/pin",
          "pin-skill",
          COMMIT_V2,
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
          commit: COMMIT_V2,
          approvedVersion: COMMIT_V1,
          setting,
        }),
      ],
      toolFacts: [],
    }),
  });

  const diff = compareApprovalRevisionQuestions({ before, after });
  assert.equal(diff.summary.anyUnavailable, true);

  const missingSetting = diff.bySetting["one-time-plus-updates"];
  assert.equal(missingSetting.availableInBefore, false);
  assert.equal(missingSetting.availableInAfter, true);
  assert.equal(missingSetting.questionsBefore, null);
  assert.equal(missingSetting.questionsAfter, 0);
  assert.equal(missingSetting.netQuestionChange, null);
  assert.equal(missingSetting.counts.unavailable, 1);
  assert.equal(
    diff.rows[0].settings["one-time-plus-updates"].transition,
    "unavailable",
  );
  assert.equal(
    diff.rows[0].settings["one-time-plus-updates"].cause,
    "column-unavailable",
  );

  // Sibling settings remain unaffected.
  assert.equal(diff.bySetting["one-time"].availableInBefore, true);
  assert.equal(diff.bySetting["one-time"].availableInAfter, true);
  assert.equal(diff.bySetting["one-time"].counts.appeared, 1);
  assert.equal(diff.bySetting["never-ask"].counts.stayedClear, 1);
});

test("reports duplicate and malformed identities as unresolved", () => {
  const duplicateBelt = {
    items: [
      skillEntry("github.com/acme/skills", "skills/dup", "dup-a", COMMIT_V1),
      skillEntry("github.com/acme/skills", "skills/dup", "dup-b", COMMIT_V2),
      skillEntry("github.com/acme/skills", "skills/ok", "ok-skill", COMMIT_V1),
    ],
  };

  const singleBelt = {
    items: [
      skillEntry("github.com/acme/skills", "skills/dup", "dup-a", COMMIT_V1),
      skillEntry("github.com/acme/skills", "skills/ok", "ok-skill", COMMIT_V1),
    ],
  };

  const makeCols = (setting) => ({
    evidence: makeEvidence(setting),
    skillFacts: [
      skillFact({
        repo: "github.com/acme/skills",
        path: "skills/ok",
        commit: COMMIT_V1,
        approvedVersion: COMMIT_V1,
        setting,
      }),
    ],
    toolFacts: [],
  });

  const before = buildGrid({ belt: duplicateBelt, buildColumn: makeCols });
  const after = buildGrid({ belt: singleBelt, buildColumn: makeCols });

  const diff = compareApprovalRevisionQuestions({ before, after });
  assert.equal(diff.summary.totalResolvedRows, 1);
  assert.equal(diff.summary.unresolvedCount, 1);
  assert.equal(diff.rows[0].itemId, "github.com/acme/skills/skills/ok");
  assert.equal(diff.unresolved[0].reason, "ambiguous-identity");
  assert.equal(diff.unresolved[0].beforeCount, 2);
  assert.equal(diff.unresolved[0].afterCount, 1);
  assert.equal(diff.unresolved[0].itemId, "github.com/acme/skills/skills/dup");
});

test("rejects comparisons across unrelated operations or scopes and never mutates inputs", () => {
  const belt = {
    items: [
      skillEntry("github.com/acme/skills", "skills/ok", "ok-skill", COMMIT_V1),
    ],
  };
  const makeCols = (setting) => ({
    evidence: makeEvidence(setting),
    skillFacts: [],
    toolFacts: [],
  });

  const loadGrid = buildGrid({
    belt,
    operation: "load",
    buildColumn: makeCols,
  });
  const downloadGrid = buildGrid({
    belt,
    operation: "download",
    buildColumn: makeCols,
  });
  const otherScopeId = buildGrid({
    belt,
    scopeId: "belt:other",
    buildColumn: makeCols,
  });
  const otherScope = buildGrid({
    belt,
    scope: "organization",
    scopeId: SCOPE_ID,
    buildColumn: makeCols,
  });

  assert.throws(
    () =>
      compareApprovalRevisionQuestions({
        before: loadGrid,
        after: downloadGrid,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareApprovalRevisionQuestions({
        before: loadGrid,
        after: otherScopeId,
      }),
    RangeError,
  );
  assert.throws(
    () =>
      compareApprovalRevisionQuestions({ before: loadGrid, after: otherScope }),
    RangeError,
  );
  assert.throws(() => compareApprovalRevisionQuestions(null), TypeError);

  const snapshot = JSON.stringify(loadGrid);
  compareApprovalRevisionQuestions({ before: loadGrid, after: loadGrid });
  assert.equal(JSON.stringify(loadGrid), snapshot);
});
