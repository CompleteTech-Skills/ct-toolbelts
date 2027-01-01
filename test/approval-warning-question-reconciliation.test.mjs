import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const SCOPE_ID = "belt:reconciliation-demo";

const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "1123456789abcdef0123456789abcdef01234567";
const FP1 = `sha256:${"a".repeat(64)}`;
const FP2 = `sha256:${"b".repeat(64)}`;

const BUCKET_MAP = Object.freeze({
  "new-warning": "newWarning",
  "still-warning": "stillWarning",
  "warning-ended": "warningEnded",
  "replaced-by-question": "replacedByQuestion",
  "replaced-by-pause": "replacedByPause",
  "other-outcome": "otherOutcome",
  "no-warning": "noWarning",
  unavailable: "unavailable",
});

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function makeSkill(path, version, approved, extra = {}) {
  const repo = extra.repo ?? "github.com/acme/skills";
  return deepFreeze({
    kind: "skill",
    repo,
    path,
    name: extra.name ?? path,
    id: `${repo}/${path}`,
    version,
    approved,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
    omitObserved: extra.omitObserved ?? false,
    omitEvidence: extra.omitEvidence ?? false,
  });
}

function makeTool(server, name, version, approved, extra = {}) {
  return deepFreeze({
    kind: "tool",
    server,
    name,
    id: `${server}/${name}`,
    version,
    approved,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
    omitObserved: extra.omitObserved ?? false,
    omitEvidence: extra.omitEvidence ?? false,
  });
}

function buildGrid({
  operation = "load",
  members,
  omitSettings = [],
  operationsBySetting = {},
  includeBeltItems,
}) {
  const columns = {};
  for (const setting of SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    const ops = operationsBySetting[setting] ?? ["download", "load"];
    const skillFacts = members
      .filter((member) => member.kind === "skill")
      .map((member) => {
        const fact = {
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem: member.isNew,
          scan: member.scan,
        };
        if (setting !== "never-ask" && !member.omitEvidence) {
          fact.evidence = {
            valid: true,
            scope: "belt",
            scopeId: SCOPE_ID,
            setting,
            operations: ops,
            itemId: member.id,
            ...(member.approved !== undefined
              ? { approvedVersion: member.approved }
              : {}),
          };
        }
        return fact;
      });
    const toolFacts = members
      .filter((member) => member.kind === "tool")
      .map((member) => {
        const fact = {
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem: member.isNew,
          scan: member.scan,
        };
        if (setting !== "never-ask" && !member.omitEvidence) {
          fact.evidence = {
            valid: true,
            scope: "belt",
            scopeId: SCOPE_ID,
            setting,
            operations: ops,
            itemId: member.id,
            ...(member.approved !== undefined
              ? { approvedVersion: member.approved }
              : {}),
          };
        }
        return fact;
      });

    columns[setting] = {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        operations: ops,
        ...(setting === "never-ask"
          ? {
              observedVersions: members
                .filter(
                  (member) =>
                    member.approved !== undefined && !member.omitObserved,
                )
                .map((member) => ({
                  itemId: member.id,
                  version: member.approved,
                })),
            }
          : {}),
      },
      skillFacts,
      toolFacts,
    };
  }

  const beltItems = (includeBeltItems ?? members).map((member) =>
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

  const input = deepFreeze({
    belt: { items: beltItems },
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    columns,
  });
  return compareApprovalVersionTransitions(input);
}

function indexUniqueRows(grid) {
  const counts = new Map();
  for (const row of grid.rows) {
    counts.set(row.rowKey, (counts.get(row.rowKey) ?? 0) + 1);
  }
  const map = new Map();
  for (const row of grid.rows) {
    if (counts.get(row.rowKey) === 1) {
      map.set(row.rowKey, row);
    }
  }
  return map;
}

function expectedKindFromCells(beforeCell, afterCell, membershipChange) {
  const beforeAvailable =
    membershipChange === "added" ? true : beforeCell?.present === true;
  const afterAvailable =
    membershipChange === "removed" ? true : afterCell?.present === true;
  if (!beforeAvailable || !afterAvailable) return "unavailable";

  const beforeOutcome =
    membershipChange === "added" ? null : (beforeCell?.outcome ?? null);
  const afterOutcome =
    membershipChange === "removed" ? null : (afterCell?.outcome ?? null);
  const beforeWarning = beforeOutcome === "soft-warning";
  const afterWarning = afterOutcome === "soft-warning";

  if (!beforeWarning && afterWarning) return "new-warning";
  if (beforeWarning && afterWarning) return "still-warning";
  if (beforeWarning && afterOutcome === "approval-required") {
    return "replaced-by-question";
  }
  if (beforeWarning && afterOutcome === "paused") return "replaced-by-pause";
  if (beforeWarning && afterOutcome === "allowed") return "warning-ended";
  if (beforeWarning) return "other-outcome";
  if (afterOutcome === "unverified") return "other-outcome";
  return "no-warning";
}

function reconcileAndAssert(before, after) {
  const questionDiff = compareApprovalRevisionQuestions({ before, after });
  const warningChanges = compareApprovalRevisionWarningChanges(questionDiff);

  assert.equal(Object.isFrozen(questionDiff), true);
  assert.equal(Object.isFrozen(warningChanges), true);
  assert.equal(warningChanges.operation, questionDiff.operation);
  assert.equal(warningChanges.operation, before.operation);
  assert.equal(warningChanges.scope, questionDiff.scope);
  assert.equal(warningChanges.scopeId, questionDiff.scopeId);
  assert.deepEqual(warningChanges.settings, questionDiff.settings);
  assert.deepEqual(warningChanges.unresolved, questionDiff.unresolved);

  const beforeRows = indexUniqueRows(before);
  const afterRows = indexUniqueRows(after);
  const questionRowByKey = new Map(
    questionDiff.rows.map((row) => [row.rowKey, row]),
  );

  for (const setting of SETTINGS) {
    const qSummary = questionDiff.bySetting[setting];
    const wSummary = warningChanges.bySetting[setting];
    const expectedCounts = {
      "new-warning": 0,
      "still-warning": 0,
      "warning-ended": 0,
      "replaced-by-question": 0,
      "replaced-by-pause": 0,
      "other-outcome": 0,
      "no-warning": 0,
      unavailable: 0,
    };

    const seenKeys = new Set();
    let bucketTotal = 0;

    for (const [kind, prop] of Object.entries(BUCKET_MAP)) {
      const bucket = wSummary[prop];
      assert.equal(Object.isFrozen(bucket), true);
      assert.equal(wSummary.counts[kind], bucket.length);
      bucketTotal += bucket.length;

      for (const entry of bucket) {
        assert.equal(seenKeys.has(entry.rowKey), false);
        seenKeys.add(entry.rowKey);

        const qRow = questionRowByKey.get(entry.rowKey);
        assert.ok(qRow, `Missing question row for ${entry.rowKey}`);
        const qCell = qRow.settings[setting];
        assert.equal(entry.kind, kind);
        assert.equal(entry.operation, before.operation);
        assert.equal(entry.scope, before.scope);
        assert.equal(entry.scopeId, before.scopeId);
        assert.equal(entry.setting, setting);
        assert.equal(entry.kindOfMember, qRow.kind);
        assert.equal(entry.itemId, qRow.itemId);
        assert.equal(entry.name, qRow.name);
        assert.equal(entry.repo, qRow.repo);
        assert.equal(entry.path, qRow.path);
        assert.equal(entry.server, qRow.server);
        assert.equal(entry.membershipChange, qRow.membershipChange);
        assert.equal(entry.beforePresent, qRow.membershipChange !== "added");
        assert.equal(entry.afterPresent, qRow.membershipChange !== "removed");
        assert.equal(entry.beforeVersion, qRow.beforeVersion);
        assert.equal(entry.afterVersion, qRow.afterVersion);
        assert.equal(entry.beforeOutcome, qCell.beforeOutcome);
        assert.equal(entry.afterOutcome, qCell.afterOutcome);
        assert.equal(entry.beforeReason, qCell.beforeReason);
        assert.equal(entry.afterReason, qCell.afterReason);

        if (kind === "replaced-by-question" || kind === "replaced-by-pause") {
          const expectedOutcome =
            kind === "replaced-by-question" ? "approval-required" : "paused";
          assert.equal(entry.beforeOutcome, "soft-warning");
          assert.equal(entry.afterOutcome, expectedOutcome);
          assert.equal(qCell.transition, "appeared");
          assert.equal(qCell.questionBefore, false);
          assert.equal(qCell.questionAfter, true);
          assert.equal(qSummary.appeared.includes(entry.rowKey), true);
        }
        if (kind === "unavailable") {
          assert.equal(qCell.transition, "unavailable");
          assert.equal(qSummary.unavailable.includes(entry.rowKey), true);
        }
      }
    }

    assert.equal(bucketTotal, questionDiff.rows.length);

    for (const qRow of questionDiff.rows) {
      const beforeCell = beforeRows.get(qRow.rowKey)?.cells[setting];
      const afterCell = afterRows.get(qRow.rowKey)?.cells[setting];
      const kind = expectedKindFromCells(
        beforeCell,
        afterCell,
        qRow.membershipChange,
      );
      expectedCounts[kind] += 1;

      if (qRow.membershipChange !== "added" && beforeCell?.present) {
        assert.equal(qRow.settings[setting].beforeOutcome, beforeCell.outcome);
        assert.equal(
          qRow.settings[setting].questionBefore,
          beforeCell.requiresHumanApproval,
        );
      }
      if (qRow.membershipChange !== "removed" && afterCell?.present) {
        assert.equal(qRow.settings[setting].afterOutcome, afterCell.outcome);
        assert.equal(
          qRow.settings[setting].questionAfter,
          afterCell.requiresHumanApproval,
        );
      }
    }

    assert.deepEqual(wSummary.counts, expectedCounts);
    assert.deepEqual(
      wSummary.membersAdded.map((item) => item.rowKey),
      questionDiff.added.map((row) => row.rowKey),
    );
    assert.deepEqual(
      wSummary.membersRemoved.map((item) => item.rowKey),
      questionDiff.removed.map((row) => row.rowKey),
    );
  }

  return { questionDiff, warningChanges };
}

test("reconciles two consecutive mixed-belt transitions with additions, withdrawals, distinct servers, and return to original version", () => {
  const rev0Members = deepFreeze([
    makeSkill("warn-to-question", V1, V1),
    makeSkill("return-home", V1, V1),
    makeSkill("keep-warning", V1, V1),
    makeSkill("withdrawn-at-1", V1, V1),
    makeTool("srv-alpha", "shared_tool", FP1, FP1),
    makeTool("srv-beta", "shared_tool", FP1, FP1),
    makeTool("srv-beta", "withdrawn_tool", FP1, FP1),
  ]);

  const rev1Members = deepFreeze([
    makeSkill("warn-to-question", V2, V1),
    makeSkill("return-home", V2, V1),
    makeSkill("keep-warning", V2, V1),
    makeSkill("added-at-1", V1, V1, { isNew: true }),
    makeTool("srv-alpha", "shared_tool", FP2, FP1),
    makeTool("srv-beta", "shared_tool", FP1, FP1),
    makeTool("srv-alpha", "added_tool", FP1, FP1, { isNew: true }),
  ]);

  const rev2Members = deepFreeze([
    makeSkill("warn-to-question", V2, V1, { scan: "disabled" }),
    makeSkill("return-home", V1, V1),
    makeSkill("keep-warning", V2, V1),
    makeSkill("added-at-1", V1, V1, { isNew: true }),
    makeSkill("added-at-2", V2, V1, { isNew: true }),
    makeTool("srv-alpha", "shared_tool", FP2, FP1, { scan: "failed" }),
    makeTool("srv-beta", "shared_tool", FP1, FP1),
  ]);

  for (const operation of ["download", "load"]) {
    const rev0 = buildGrid({ operation, members: rev0Members });
    const rev1 = buildGrid({ operation, members: rev1Members });
    const rev2 = buildGrid({ operation, members: rev2Members });

    const step1 = reconcileAndAssert(rev0, rev1);
    const step2 = reconcileAndAssert(rev1, rev2);

    // Step 1: updates trigger new warnings under updates and never-ask;
    // distinct servers with the same tool name diverge independently.
    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const w1 = step1.warningChanges.bySetting[setting];
      assert.deepEqual(w1.newWarning.map((item) => item.itemId).sort(), [
        "github.com/acme/skills/keep-warning",
        "github.com/acme/skills/return-home",
        "github.com/acme/skills/warn-to-question",
        "srv-alpha/shared_tool",
      ]);
      assert.equal(
        w1.noWarning.some((item) => item.itemId === "srv-beta/shared_tool"),
        true,
      );
      assert.equal(w1.membersAdded.length, 2);
      assert.equal(w1.membersRemoved.length, 2);
      assert.equal(w1.replacedByQuestion.length, 0);
      assert.equal(w1.replacedByPause.length, 0);

      // Step 2: warned items transition to question, pause, ended, and still-warning.
      const w2 = step2.warningChanges.bySetting[setting];
      const q2 = step2.questionDiff.bySetting[setting];
      assert.deepEqual(
        w2.replacedByQuestion.map((item) => item.itemId),
        ["github.com/acme/skills/warn-to-question"],
      );
      assert.deepEqual(
        w2.replacedByPause.map((item) => item.itemId),
        ["srv-alpha/shared_tool"],
      );
      assert.deepEqual(
        w2.warningEnded.map((item) => item.itemId),
        ["github.com/acme/skills/return-home"],
      );
      assert.deepEqual(
        w2.stillWarning.map((item) => item.itemId),
        ["github.com/acme/skills/keep-warning"],
      );
      assert.equal(w2.membersAdded.length, 1);
      assert.equal(w2.membersRemoved.length, 1);
      assert.equal(
        q2.appeared.includes("skill:github.com/acme/skills\0warn-to-question"),
        true,
      );
      assert.equal(q2.appeared.includes("tool:srv-alpha\0shared_tool"), true);
    }

    // Under one-time, updates ask immediately instead of soft-warning.
    const oneTime1 = step1.warningChanges.bySetting["one-time"];
    assert.equal(oneTime1.newWarning.length, 0);
    assert.equal(oneTime1.replacedByQuestion.length, 0);
    assert.equal(
      step1.questionDiff.bySetting["one-time"].appeared.length >= 4,
      true,
    );

    // Return to original rev0 from rev1 reverses warnings symmetrically.
    const returned = reconcileAndAssert(rev1, rev0);
    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const wBack = returned.warningChanges.bySetting[setting];
      assert.equal(wBack.newWarning.length, 0);
      assert.equal(wBack.warningEnded.length, 4);
      assert.equal(wBack.counts["warning-ended"], 4);
      assert.equal(wBack.counts.unavailable, 0);
    }
  }
});

test("keeps unavailable columns and missing decisions separate from explicit outcomes", () => {
  const beforeMembers = deepFreeze([
    makeSkill("alpha", V1, V1),
    makeTool("srv-alpha", "ping", FP1, FP1),
  ]);
  const afterMembers = deepFreeze([
    makeSkill("alpha", V2, V1),
    makeTool("srv-alpha", "ping", FP2, FP1),
  ]);

  const beforeMissingColumn = buildGrid({
    operation: "load",
    members: beforeMembers,
    omitSettings: ["one-time-plus-updates"],
  });
  const afterComplete = buildGrid({
    operation: "load",
    members: afterMembers,
  });

  const { questionDiff, warningChanges } = reconcileAndAssert(
    beforeMissingColumn,
    afterComplete,
  );
  const updatesW = warningChanges.bySetting["one-time-plus-updates"];
  const updatesQ = questionDiff.bySetting["one-time-plus-updates"];
  assert.equal(updatesW.unavailable.length, 2);
  assert.equal(updatesW.counts.unavailable, 2);
  assert.equal(updatesQ.unavailable.length, 2);
  assert.equal(updatesW.newWarning.length, 0);
  assert.equal(updatesW.noWarning.length, 0);
  assert.equal(questionDiff.summary.anyUnavailable, true);

  // Never-ask column remained available and reported both new warnings.
  assert.equal(warningChanges.bySetting["never-ask"].newWarning.length, 2);
  assert.equal(warningChanges.bySetting["never-ask"].unavailable.length, 0);
});

test("keeps incomplete evidence unverified and duplicate identities unresolved", () => {
  const beforeMembers = deepFreeze([
    makeSkill("missing-approved", V1, undefined),
    makeTool("srv-alpha", "no-observed", FP1, FP1, { omitObserved: true }),
    makeSkill("ambiguous-scan", V1, V1),
    makeTool("srv-dup", "dup_tool", FP1, FP1),
    makeTool("srv-dup", "dup_tool", FP2, FP1),
  ]);
  const afterMembers = deepFreeze([
    makeSkill("missing-approved", V2, undefined),
    makeTool("srv-alpha", "no-observed", FP2, FP1, { omitObserved: true }),
    makeSkill("ambiguous-scan", V2, V1, { scan: "ambiguous" }),
    makeTool("srv-dup", "dup_tool", FP2, FP1),
  ]);

  const before = buildGrid({ operation: "load", members: beforeMembers });
  const after = buildGrid({ operation: "load", members: afterMembers });
  const { questionDiff, warningChanges } = reconcileAndAssert(before, after);

  // Duplicate tool identity stays unresolved in both summaries.
  assert.equal(questionDiff.unresolved.length, 1);
  assert.equal(warningChanges.unresolved.length, 1);
  assert.equal(warningChanges.unresolved[0].reason, "ambiguous-identity");
  assert.equal(warningChanges.unresolved[0].itemId, "srv-dup/dup_tool");

  // Incomplete evidence stays unverified under other-outcome, never allowed or warning.
  // srv-alpha/no-observed only omitted never-ask observedVersions, so updates still sees its fact evidence.
  const updates = warningChanges.bySetting["one-time-plus-updates"];
  assert.deepEqual(
    updates.newWarning.map((item) => item.itemId),
    ["srv-alpha/no-observed"],
  );
  assert.deepEqual(updates.otherOutcome.map((item) => item.itemId).sort(), [
    "github.com/acme/skills/ambiguous-scan",
    "github.com/acme/skills/missing-approved",
  ]);
  for (const item of updates.otherOutcome) {
    assert.equal(item.afterOutcome, "unverified");
  }

  const neverAsk = warningChanges.bySetting["never-ask"];
  assert.equal(neverAsk.newWarning.length, 0);
  assert.equal(
    neverAsk.otherOutcome.some(
      (item) =>
        item.itemId === "srv-alpha/no-observed" &&
        item.afterOutcome === "unverified",
    ),
    true,
  );
});

test("exercises download and load independently and refuses cross-operation comparisons", () => {
  const rev0 = deepFreeze([
    makeSkill("staged", V1, V1),
    makeTool("srv-alpha", "runner", FP1, FP1),
  ]);
  const rev1 = deepFreeze([
    makeSkill("staged", V2, V1),
    makeTool("srv-alpha", "runner", FP2, FP1),
  ]);
  const rev2Download = deepFreeze([
    makeSkill("staged", V2, V1, { scan: "missing" }),
    makeTool("srv-alpha", "runner", FP2, FP1),
  ]);
  const rev2Load = deepFreeze([
    makeSkill("staged", V2, V1, { scan: "failed" }),
    makeTool("srv-alpha", "runner", FP2, FP1),
  ]);

  const d0 = buildGrid({ operation: "download", members: rev0 });
  const d1 = buildGrid({ operation: "download", members: rev1 });
  const d2 = buildGrid({ operation: "download", members: rev2Download });

  const l0 = buildGrid({ operation: "load", members: rev0 });
  const l1 = buildGrid({ operation: "load", members: rev1 });
  const l2 = buildGrid({ operation: "load", members: rev2Load });

  // Snapshot to verify no mutation occurs during comparison.
  const d1Snapshot = JSON.stringify(d1);
  const l1Snapshot = JSON.stringify(l1);

  const downloadStep1 = reconcileAndAssert(d0, d1);
  const downloadStep2 = reconcileAndAssert(d1, d2);
  const loadStep1 = reconcileAndAssert(l0, l1);
  const loadStep2 = reconcileAndAssert(l1, l2);

  assert.equal(downloadStep1.warningChanges.operation, "download");
  assert.equal(downloadStep2.warningChanges.operation, "download");
  assert.equal(loadStep1.warningChanges.operation, "load");
  assert.equal(loadStep2.warningChanges.operation, "load");

  // On download, missing scan before retrieval remains soft-warning.
  assert.equal(
    downloadStep2.warningChanges.bySetting["one-time-plus-updates"].stillWarning
      .length,
    2,
  );
  assert.equal(
    downloadStep2.warningChanges.bySetting["one-time-plus-updates"]
      .replacedByPause.length,
    0,
  );

  // On load, failed scan pauses the warned skill and appears in question report.
  const loadUpdates2 =
    loadStep2.warningChanges.bySetting["one-time-plus-updates"];
  assert.deepEqual(
    loadUpdates2.replacedByPause.map((item) => item.itemId),
    ["github.com/acme/skills/staged"],
  );
  assert.deepEqual(
    loadUpdates2.stillWarning.map((item) => item.itemId),
    ["srv-alpha/runner"],
  );

  assert.equal(JSON.stringify(d1), d1Snapshot);
  assert.equal(JSON.stringify(l1), l1Snapshot);

  // Cross-operation diff is refused with RangeError.
  assert.throws(
    () => compareApprovalRevisionQuestions({ before: d1, after: l2 }),
    RangeError,
  );
});
