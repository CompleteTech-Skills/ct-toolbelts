import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const SCOPE_ID = "belt:evidence-restoration";

const S_V1 = "0123456789abcdef0123456789abcdef01234567";
const S_V2 = "1123456789abcdef0123456789abcdef01234567";
const S_V3 = "2123456789abcdef0123456789abcdef01234567";

const FP1 = `sha256:${"a".repeat(64)}`;
const FP2 = `sha256:${"b".repeat(64)}`;
const FP3 = `sha256:${"c".repeat(64)}`;

const SKILL_REPO = "github.com/example/skills";
const SKILL_PATH = "skills/check";
const TOOL_NAME = "lookup";
const SERVER_ALPHA = "srv-alpha";
const SERVER_BETA = "srv-beta";
const NEW_SKILL_PATH = "skills/audit";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeSkill(path, version, approved, extra = {}) {
  const repo = extra.repo ?? SKILL_REPO;
  return deepFreeze({
    kind: "skill",
    repo,
    path,
    name: extra.name ?? path.split("/").at(-1),
    id: `${repo}/${path}`,
    rowKey: `skill:${repo}\0${path}`,
    version,
    approved,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
  });
}

function makeTool(server, name, version, approved, extra = {}) {
  return deepFreeze({
    kind: "tool",
    server,
    name,
    id: `${server}/${name}`,
    rowKey: `tool:${server}\0${name}`,
    version,
    approved,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
  });
}

function makeMemberEvidence(member, setting, operations) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [...operations],
    itemId: member.id,
    ...(member.approved !== undefined
      ? { approvedVersion: member.approved }
      : {}),
  });
}

function makeScopeEvidence(members, setting, operations) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [...operations],
    ...(setting === "never-ask"
      ? {
          observedVersions: members
            .filter((member) => member.approved !== undefined)
            .map((member) => ({
              itemId: member.id,
              version: member.approved,
            })),
        }
      : {}),
  });
}

function factsForMember(member, members, operation, setting, operations) {
  const evidence =
    setting === "never-ask"
      ? makeScopeEvidence(members, setting, operations)
      : makeMemberEvidence(member, setting, operations);
  return deepFreeze({
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    itemId: member.id,
    currentVersion: member.version,
    isNewItem: member.isNew,
    scan: member.scan,
    evidence,
  });
}

function buildGrid({ operation, members, operations = ["download", "load"] }) {
  const columns = {};
  for (const setting of SETTINGS) {
    const scopeEvidence = makeScopeEvidence(members, setting, operations);
    const skillFacts = members
      .filter((member) => member.kind === "skill")
      .map((member) => ({
        repo: member.repo,
        path: member.path,
        commit: member.version,
        isNewItem: member.isNew,
        scan: member.scan,
        ...(setting === "never-ask"
          ? {}
          : { evidence: makeMemberEvidence(member, setting, operations) }),
      }));
    const toolFacts = members
      .filter((member) => member.kind === "tool")
      .map((member) => ({
        server: member.server,
        name: member.name,
        fingerprint: member.version,
        isNewItem: member.isNew,
        scan: member.scan,
        ...(setting === "never-ask"
          ? {}
          : { evidence: makeMemberEvidence(member, setting, operations) }),
      }));
    columns[setting] = {
      evidence: scopeEvidence,
      skillFacts,
      toolFacts,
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
  return compareApprovalVersionTransitions(
    deepFreeze({
      belt: { items },
      operation,
      scope: "belt",
      scopeId: SCOPE_ID,
      columns,
    }),
  );
}

function assertGridMatchesDecideApproval(
  grid,
  members,
  operations = ["download", "load"],
) {
  assert.equal(grid.rows.length, members.length);
  for (const member of members) {
    const row = grid.rows.find(
      (candidate) => candidate.rowKey === member.rowKey,
    );
    assert.ok(row, `missing grid row for ${member.rowKey}`);
    assert.equal(row.itemId, member.id);
    assert.equal(row.version, member.version);
    for (const setting of SETTINGS) {
      const expected = decideApproval(
        factsForMember(member, members, grid.operation, setting, operations),
      );
      const cell = row.cells[setting];
      assert.equal(cell.present, true);
      assert.equal(
        cell.outcome,
        expected.outcome,
        `${grid.operation} ${member.id} ${setting} outcome`,
      );
      assert.equal(
        cell.requiresHumanApproval,
        expected.requiresHumanApproval,
        `${grid.operation} ${member.id} ${setting} requiresHumanApproval`,
      );
      assert.equal(
        cell.reason,
        expected.reason,
        `${grid.operation} ${member.id} ${setting} reason`,
      );
    }
  }
}

function findRow(diff, rowKey) {
  const row = diff.rows.find((candidate) => candidate.rowKey === rowKey);
  assert.ok(row, `missing diff row for ${rowKey}`);
  return row;
}

function findWarning(warnings, setting, rowKey) {
  const buckets = warnings.bySetting[setting];
  const all = [
    ...buckets.newWarning,
    ...buckets.stillWarning,
    ...buckets.warningEnded,
    ...buckets.replacedByQuestion,
    ...buckets.replacedByPause,
    ...buckets.otherOutcome,
    ...buckets.noWarning,
    ...buckets.unavailable,
  ];
  const match = all.filter((entry) => entry.rowKey === rowKey);
  assert.equal(
    match.length,
    1,
    `expected exactly one warning entry for ${setting} ${rowKey}`,
  );
  return match[0];
}

function assertWarningDiffMatches(diff, warnings) {
  assert.equal(warnings.operation, diff.operation);
  assert.equal(warnings.scope, diff.scope);
  assert.equal(warnings.scopeId, diff.scopeId);
  assert.deepEqual(warnings.unresolved, diff.unresolved);
  for (const setting of SETTINGS) {
    for (const row of diff.rows) {
      const cell = row.settings[setting];
      const entry = findWarning(warnings, setting, row.rowKey);
      assert.equal(entry.beforeOutcome, cell.beforeOutcome);
      assert.equal(entry.afterOutcome, cell.afterOutcome);
      assert.equal(entry.beforeReason, cell.beforeReason);
      assert.equal(entry.afterReason, cell.afterReason);
      assert.equal(entry.beforeVersion, row.beforeVersion);
      assert.equal(entry.afterVersion, row.afterVersion);
      assert.equal(entry.membershipChange, row.membershipChange);
    }
  }
}

function baseMembers({
  targetKey,
  targetApproved,
  targetVersion,
  override = {},
}) {
  const skill = makeSkill(
    SKILL_PATH,
    targetKey === "skill" ? targetVersion : S_V2,
    targetKey === "skill" ? targetApproved : S_V1,
    targetKey === "skill" ? override : {},
  );
  const alpha = makeTool(
    SERVER_ALPHA,
    TOOL_NAME,
    targetKey === "alpha" ? targetVersion : FP2,
    targetKey === "alpha" ? targetApproved : FP1,
    targetKey === "alpha" ? override : {},
  );
  const beta = makeTool(
    SERVER_BETA,
    TOOL_NAME,
    targetKey === "beta" ? targetVersion : FP2,
    targetKey === "beta" ? targetApproved : FP1,
    targetKey === "beta" ? override : {},
  );
  return deepFreeze([skill, alpha, beta]);
}

function targetRowKey(targetKey) {
  if (targetKey === "skill") return `skill:${SKILL_REPO}\0${SKILL_PATH}`;
  if (targetKey === "alpha") return `tool:${SERVER_ALPHA}\0${TOOL_NAME}`;
  return `tool:${SERVER_BETA}\0${TOOL_NAME}`;
}

test("restores prior version record for download while load remains unresolved across skill and equally named tools", () => {
  const targets = [
    { targetKey: "skill", v1: S_V1, v2: S_V2 },
    { targetKey: "alpha", v1: FP1, v2: FP2 },
    { targetKey: "beta", v1: FP1, v2: FP2 },
  ];

  for (const { targetKey, v1, v2 } of targets) {
    const key = targetRowKey(targetKey);
    const otherKeys = targets
      .map((entry) => targetRowKey(entry.targetKey))
      .filter((candidate) => candidate !== key);

    // Revision 1: prior warning on all members (current v2 vs approved v1).
    const r1Members = baseMembers({
      targetKey,
      targetApproved: v1,
      targetVersion: v2,
    });
    // Revision 2: evidence unavailable for one member only.
    const r2Members = baseMembers({
      targetKey,
      targetApproved: undefined,
      targetVersion: v2,
    });
    // Revision 3: prior version record restored for download; load stays unresolved.
    const r3DownloadMembers = baseMembers({
      targetKey,
      targetApproved: v1,
      targetVersion: v2,
    });
    const r3LoadMembers = r2Members;

    const r1Download = buildGrid({ operation: "download", members: r1Members });
    const r2Download = buildGrid({ operation: "download", members: r2Members });
    const r3Download = buildGrid({
      operation: "download",
      members: r3DownloadMembers,
    });
    const r1Load = buildGrid({ operation: "load", members: r1Members });
    const r2Load = buildGrid({ operation: "load", members: r2Members });
    const r3Load = buildGrid({ operation: "load", members: r3LoadMembers });

    assertGridMatchesDecideApproval(r1Download, r1Members);
    assertGridMatchesDecideApproval(r2Download, r2Members);
    assertGridMatchesDecideApproval(r3Download, r3DownloadMembers);
    assertGridMatchesDecideApproval(r1Load, r1Members);
    assertGridMatchesDecideApproval(r2Load, r2Members);
    assertGridMatchesDecideApproval(r3Load, r3LoadMembers);

    // Gap (r1 -> r2): old warning cannot stand in for the unresolved decision.
    const gapLoadDiff = compareApprovalRevisionQuestions({
      before: r1Load,
      after: r2Load,
    });
    const gapLoadWarnings = compareApprovalRevisionWarningChanges(gapLoadDiff);
    assertWarningDiffMatches(gapLoadDiff, gapLoadWarnings);
    assert.equal(gapLoadDiff.unresolved.length, 0);

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const cell = findRow(gapLoadDiff, key).settings[setting];
      assert.equal(cell.beforeOutcome, "soft-warning");
      assert.equal(cell.afterOutcome, "unverified");
      assert.equal(cell.questionBefore, false);
      assert.equal(cell.questionAfter, true);
      assert.equal(cell.transition, "appeared");
      assert.equal(cell.cause, "evidence-changed");
      const warn = findWarning(gapLoadWarnings, setting, key);
      assert.equal(warn.kind, "other-outcome");
    }

    // Restoration (r2 -> r3) for download: returns to soft-warning / approval-required.
    const restoreDownloadDiff = compareApprovalRevisionQuestions({
      before: r2Download,
      after: r3Download,
    });
    const restoreDownloadWarnings =
      compareApprovalRevisionWarningChanges(restoreDownloadDiff);
    assertWarningDiffMatches(restoreDownloadDiff, restoreDownloadWarnings);
    assert.equal(restoreDownloadDiff.unresolved.length, 0);

    const downloadRow = findRow(restoreDownloadDiff, key);
    assert.equal(downloadRow.membershipChange, "version-unchanged");
    assert.equal(downloadRow.versionChanged, false);
    assert.equal(downloadRow.evidenceChanged, true);

    assert.equal(
      downloadRow.settings["one-time"].afterOutcome,
      "approval-required",
    );
    assert.equal(
      downloadRow.settings["one-time"].transition,
      "stayed-question",
    );
    assert.equal(
      findWarning(restoreDownloadWarnings, "one-time", key).kind,
      "no-warning",
    );

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const cell = downloadRow.settings[setting];
      assert.equal(cell.beforeOutcome, "unverified");
      assert.equal(cell.afterOutcome, "soft-warning");
      assert.equal(cell.transition, "disappeared");
      assert.equal(cell.cause, "evidence-changed");
      assert.equal(
        findWarning(restoreDownloadWarnings, setting, key).kind,
        "new-warning",
      );
    }

    // Restoration (r2 -> r3) for load: remains unresolved, old warning cannot substitute.
    const restoreLoadDiff = compareApprovalRevisionQuestions({
      before: r2Load,
      after: r3Load,
    });
    const restoreLoadWarnings =
      compareApprovalRevisionWarningChanges(restoreLoadDiff);
    assertWarningDiffMatches(restoreLoadDiff, restoreLoadWarnings);

    const loadRow = findRow(restoreLoadDiff, key);
    for (const setting of SETTINGS) {
      const cell = loadRow.settings[setting];
      assert.equal(cell.beforeOutcome, "unverified");
      assert.equal(cell.afterOutcome, "unverified");
      assert.equal(cell.questionAfter, true);
      assert.equal(cell.transition, "stayed-question");
      const warn = findWarning(restoreLoadWarnings, setting, key);
      assert.equal(warn.kind, "other-outcome");
    }

    // Unrelated members (including equally named tool on the other server) stay distinct.
    for (const otherKey of otherKeys) {
      const otherDownload = findRow(restoreDownloadDiff, otherKey);
      const otherLoad = findRow(restoreLoadDiff, otherKey);
      assert.equal(otherDownload.evidenceChanged, false);
      assert.equal(otherLoad.evidenceChanged, false);
      for (const setting of ["one-time-plus-updates", "never-ask"]) {
        assert.equal(
          findWarning(restoreDownloadWarnings, setting, otherKey).kind,
          "still-warning",
        );
        assert.equal(
          findWarning(restoreLoadWarnings, setting, otherKey).kind,
          "still-warning",
        );
      }
      assert.equal(
        otherDownload.settings["one-time"].afterOutcome,
        "approval-required",
      );
      assert.equal(
        otherLoad.settings["one-time"].afterOutcome,
        "approval-required",
      );
    }

    // Revision 1 snapshot remains intact and unchanged.
    assert.equal(
      r1Load.rows.find((row) => row.rowKey === key).cells["never-ask"].outcome,
      "soft-warning",
    );
  }
});

test("version changed during the gap stays distinct from restored evidence on download and load", () => {
  // Target is alpha/lookup: v1 approved, v2 in r1, v3 during gap (r2) and after restoration (r3).
  const key = targetRowKey("alpha");
  const siblingKey = targetRowKey("beta");

  const r1Members = baseMembers({
    targetKey: "alpha",
    targetApproved: FP1,
    targetVersion: FP2,
  });
  const r2Members = baseMembers({
    targetKey: "alpha",
    targetApproved: undefined,
    targetVersion: FP3,
  });
  const r3DownloadMembers = baseMembers({
    targetKey: "alpha",
    targetApproved: FP1,
    targetVersion: FP3,
  });
  const r3LoadMembers = r2Members;

  const r1Download = buildGrid({ operation: "download", members: r1Members });
  const r2Download = buildGrid({ operation: "download", members: r2Members });
  const r3Download = buildGrid({
    operation: "download",
    members: r3DownloadMembers,
  });
  const r1Load = buildGrid({ operation: "load", members: r1Members });
  const r2Load = buildGrid({ operation: "load", members: r2Members });
  const r3Load = buildGrid({ operation: "load", members: r3LoadMembers });

  assertGridMatchesDecideApproval(r1Download, r1Members);
  assertGridMatchesDecideApproval(r2Download, r2Members);
  assertGridMatchesDecideApproval(r3Download, r3DownloadMembers);
  assertGridMatchesDecideApproval(r1Load, r1Members);
  assertGridMatchesDecideApproval(r2Load, r2Members);
  assertGridMatchesDecideApproval(r3Load, r3LoadMembers);

  // Across r1 -> r3, version changed from FP2 to FP3 while download restored FP1.
  const endToEndDownload = compareApprovalRevisionQuestions({
    before: r1Download,
    after: r3Download,
  });
  const endToEndDownloadWarnings =
    compareApprovalRevisionWarningChanges(endToEndDownload);
  assertWarningDiffMatches(endToEndDownload, endToEndDownloadWarnings);

  const downloadRow = findRow(endToEndDownload, key);
  assert.equal(downloadRow.membershipChange, "version-changed");
  assert.equal(downloadRow.beforeVersion, FP2);
  assert.equal(downloadRow.afterVersion, FP3);
  assert.equal(downloadRow.versionChanged, true);
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    assert.equal(downloadRow.settings[setting].cause, "version-changed");
    assert.equal(downloadRow.settings[setting].afterOutcome, "soft-warning");
    assert.equal(
      findWarning(endToEndDownloadWarnings, setting, key).kind,
      "still-warning",
    );
  }
  assert.equal(
    downloadRow.settings["one-time"].afterOutcome,
    "approval-required",
  );

  // Across r1 -> r3 for load, version changed and evidence stayed unresolved:
  // the old soft-warning must NOT stand in for the unresolved decision.
  const endToEndLoad = compareApprovalRevisionQuestions({
    before: r1Load,
    after: r3Load,
  });
  const endToEndLoadWarnings =
    compareApprovalRevisionWarningChanges(endToEndLoad);
  assertWarningDiffMatches(endToEndLoad, endToEndLoadWarnings);

  const loadRow = findRow(endToEndLoad, key);
  assert.equal(loadRow.versionChanged, true);
  assert.equal(loadRow.beforeVersion, FP2);
  assert.equal(loadRow.afterVersion, FP3);
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const cell = loadRow.settings[setting];
    assert.equal(cell.beforeOutcome, "soft-warning");
    assert.equal(cell.afterOutcome, "unverified");
    assert.equal(cell.questionAfter, true);
    assert.equal(cell.transition, "appeared");
    assert.equal(cell.cause, "version-changed");
    assert.equal(
      findWarning(endToEndLoadWarnings, setting, key).kind,
      "other-outcome",
    );
  }

  // Equally named sibling on srv-beta is untouched.
  assert.equal(findRow(endToEndLoad, siblingKey).versionChanged, false);
  assert.equal(
    findWarning(endToEndLoadWarnings, "never-ask", siblingKey).kind,
    "still-warning",
  );
});

test("new member added alongside evidence restoration never receives a soft warning", () => {
  const newMember = makeSkill(NEW_SKILL_PATH, S_V1, undefined, { isNew: true });

  const r1Members = baseMembers({
    targetKey: "skill",
    targetApproved: S_V1,
    targetVersion: S_V2,
  });
  const r2Members = baseMembers({
    targetKey: "skill",
    targetApproved: undefined,
    targetVersion: S_V2,
  });
  const r3DownloadMembers = deepFreeze([...r1Members, newMember]);
  const r3LoadMembers = deepFreeze([...r2Members, newMember]);

  const r2Download = buildGrid({ operation: "download", members: r2Members });
  const r3Download = buildGrid({
    operation: "download",
    members: r3DownloadMembers,
  });
  const r2Load = buildGrid({ operation: "load", members: r2Members });
  const r3Load = buildGrid({ operation: "load", members: r3LoadMembers });

  assertGridMatchesDecideApproval(r2Download, r2Members);
  assertGridMatchesDecideApproval(r3Download, r3DownloadMembers);
  assertGridMatchesDecideApproval(r2Load, r2Members);
  assertGridMatchesDecideApproval(r3Load, r3LoadMembers);

  const downloadDiff = compareApprovalRevisionQuestions({
    before: r2Download,
    after: r3Download,
  });
  const downloadWarnings = compareApprovalRevisionWarningChanges(downloadDiff);
  assertWarningDiffMatches(downloadDiff, downloadWarnings);

  const addedDownload = findRow(downloadDiff, newMember.rowKey);
  assert.equal(addedDownload.membershipChange, "added");
  assert.equal(addedDownload.beforeVersion, null);
  assert.equal(addedDownload.afterVersion, S_V1);

  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const cell = addedDownload.settings[setting];
    assert.equal(cell.beforeOutcome, null);
    assert.equal(cell.afterOutcome, "approval-required");
    assert.equal(cell.transition, "appeared");
    assert.equal(cell.cause, "member-added");
    const warn = findWarning(downloadWarnings, setting, newMember.rowKey);
    assert.equal(warn.kind, "no-warning");
    assert.equal(warn.beforePresent, false);
    assert.equal(warn.afterPresent, true);
    assert.ok(
      downloadWarnings.bySetting[setting].membersAdded.some(
        (entry) => entry.rowKey === newMember.rowKey,
      ),
    );
  }
  const neverAskAdded = addedDownload.settings["never-ask"];
  assert.equal(neverAskAdded.afterOutcome, "allowed");
  assert.equal(neverAskAdded.transition, "stayed-clear");
  assert.equal(neverAskAdded.cause, "member-added");
  assert.equal(
    findWarning(downloadWarnings, "never-ask", newMember.rowKey).kind,
    "no-warning",
  );

  // On load, the restored skill remains unresolved and the new member still asks under the first two settings.
  const loadDiff = compareApprovalRevisionQuestions({
    before: r2Load,
    after: r3Load,
  });
  const loadWarnings = compareApprovalRevisionWarningChanges(loadDiff);
  assertWarningDiffMatches(loadDiff, loadWarnings);

  const targetKey = targetRowKey("skill");
  for (const setting of SETTINGS) {
    assert.equal(
      findRow(loadDiff, targetKey).settings[setting].afterOutcome,
      "unverified",
    );
    assert.equal(
      findWarning(loadWarnings, setting, targetKey).kind,
      "other-outcome",
    );
  }
  assert.equal(
    findRow(loadDiff, newMember.rowKey).settings["one-time-plus-updates"]
      .afterOutcome,
    "approval-required",
  );
  assert.equal(
    findRow(loadDiff, newMember.rowKey).settings["never-ask"].afterOutcome,
    "allowed",
  );
});

test("failed scan pauses the member under every setting even after evidence is restored", () => {
  const key = targetRowKey("beta");

  const r1Members = baseMembers({
    targetKey: "beta",
    targetApproved: FP1,
    targetVersion: FP2,
  });
  const r2Members = baseMembers({
    targetKey: "beta",
    targetApproved: undefined,
    targetVersion: FP2,
  });
  const r3DownloadMembers = baseMembers({
    targetKey: "beta",
    targetApproved: FP1,
    targetVersion: FP2,
    override: { scan: "failed" },
  });
  const r3LoadMembers = baseMembers({
    targetKey: "beta",
    targetApproved: undefined,
    targetVersion: FP2,
    override: { scan: "failed" },
  });

  const r1Download = buildGrid({ operation: "download", members: r1Members });
  const r2Download = buildGrid({ operation: "download", members: r2Members });
  const r3Download = buildGrid({
    operation: "download",
    members: r3DownloadMembers,
  });
  const r1Load = buildGrid({ operation: "load", members: r1Members });
  const r3Load = buildGrid({ operation: "load", members: r3LoadMembers });

  assertGridMatchesDecideApproval(r1Download, r1Members);
  assertGridMatchesDecideApproval(r2Download, r2Members);
  assertGridMatchesDecideApproval(r3Download, r3DownloadMembers);
  assertGridMatchesDecideApproval(r1Load, r1Members);
  assertGridMatchesDecideApproval(r3Load, r3LoadMembers);

  // Comparing r1 -> r3 for download: prior soft-warning is replaced by pause.
  const endToEndDownload = compareApprovalRevisionQuestions({
    before: r1Download,
    after: r3Download,
  });
  const endToEndDownloadWarnings =
    compareApprovalRevisionWarningChanges(endToEndDownload);
  assertWarningDiffMatches(endToEndDownload, endToEndDownloadWarnings);

  const downloadRow = findRow(endToEndDownload, key);
  for (const setting of SETTINGS) {
    assert.equal(downloadRow.settings[setting].afterOutcome, "paused");
    assert.equal(downloadRow.settings[setting].questionAfter, true);
  }
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    assert.equal(
      findWarning(endToEndDownloadWarnings, setting, key).kind,
      "replaced-by-pause",
    );
  }
  assert.equal(
    findWarning(endToEndDownloadWarnings, "one-time", key).kind,
    "no-warning",
  );

  // Comparing r2 -> r3 for download: unresolved -> paused stays a human question.
  const gapToPausedDownload = compareApprovalRevisionQuestions({
    before: r2Download,
    after: r3Download,
  });
  const gapToPausedWarnings =
    compareApprovalRevisionWarningChanges(gapToPausedDownload);
  assertWarningDiffMatches(gapToPausedDownload, gapToPausedWarnings);
  for (const setting of SETTINGS) {
    const cell = findRow(gapToPausedDownload, key).settings[setting];
    assert.equal(cell.beforeOutcome, "unverified");
    assert.equal(cell.afterOutcome, "paused");
    assert.equal(cell.transition, "stayed-question");
  }

  // On load, failed scan pauses even while evidence remains missing.
  const endToEndLoad = compareApprovalRevisionQuestions({
    before: r1Load,
    after: r3Load,
  });
  const endToEndLoadWarnings =
    compareApprovalRevisionWarningChanges(endToEndLoad);
  assertWarningDiffMatches(endToEndLoad, endToEndLoadWarnings);
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    assert.equal(
      findRow(endToEndLoad, key).settings[setting].afterOutcome,
      "paused",
    );
    assert.equal(
      findWarning(endToEndLoadWarnings, setting, key).kind,
      "replaced-by-pause",
    );
  }
});
