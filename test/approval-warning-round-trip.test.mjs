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
const SCOPE = "belt";
const SCOPE_ID = "belt:warning-round-trip";
const OPERATIONS = Object.freeze(["download", "load"]);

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

function makeSkill(path, version, extra = {}) {
  const repo = extra.repo ?? "github.com/example-org/skills";
  return deepFreeze({
    kind: "skill",
    repo,
    path,
    name: extra.name ?? path,
    id: `${repo}/${path}`,
    version,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
  });
}

function makeTool(server, name, version, extra = {}) {
  return deepFreeze({
    kind: "tool",
    server,
    name,
    id: `${server}/${name}`,
    version,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
  });
}

/**
 * Fixed approval evidence shared verbatim across all three revision grids.
 * Entries omit items that deliberately have missing evidence rows.
 */
function buildFixedEvidence(approvedVersions) {
  const itemEvidenceBySetting = {};
  const beltEvidenceBySetting = {};

  for (const setting of SETTINGS) {
    beltEvidenceBySetting[setting] = deepFreeze({
      valid: true,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      operations: OPERATIONS,
      ...(setting === "never-ask"
        ? {
            observedVersions: Object.entries(approvedVersions).map(
              ([itemId, version]) => ({ itemId, version }),
            ),
          }
        : {}),
    });

    const perItem = {};
    if (setting !== "never-ask") {
      for (const [itemId, approvedVersion] of Object.entries(
        approvedVersions,
      )) {
        perItem[itemId] = deepFreeze({
          valid: true,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          operations: OPERATIONS,
          itemId,
          approvedVersion,
        });
      }
    }
    itemEvidenceBySetting[setting] = deepFreeze(perItem);
  }

  return deepFreeze({
    beltEvidenceBySetting,
    itemEvidenceBySetting,
  });
}

function evidenceForMember(fixedEvidence, setting, itemId) {
  if (setting === "never-ask") {
    return fixedEvidence.beltEvidenceBySetting[setting];
  }
  return fixedEvidence.itemEvidenceBySetting[setting][itemId];
}

function buildGrid({ operation, members, fixedEvidence, omitSettings = [] }) {
  const columns = {};
  for (const setting of SETTINGS) {
    if (omitSettings.includes(setting)) continue;
    const skillFacts = members
      .filter((member) => member.kind === "skill")
      .map((member) => {
        const evidence = evidenceForMember(fixedEvidence, setting, member.id);
        return {
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem: member.isNew,
          scan: member.scan,
          ...(evidence === undefined ? {} : { evidence }),
        };
      });
    const toolFacts = members
      .filter((member) => member.kind === "tool")
      .map((member) => {
        const evidence = evidenceForMember(fixedEvidence, setting, member.id);
        return {
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem: member.isNew,
          scan: member.scan,
          ...(evidence === undefined ? {} : { evidence }),
        };
      });

    columns[setting] = {
      evidence: fixedEvidence.beltEvidenceBySetting[setting],
      skillFacts,
      toolFacts,
    };
  }

  const beltItems = members.map((member) =>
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
      belt: { items: beltItems },
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      columns,
    }),
  );
}

function memberRowKey(member) {
  return member.kind === "skill"
    ? `skill:${member.repo}\0${member.path}`
    : `tool:${member.server}\0${member.name}`;
}

/**
 * Independently verify every applicable setting cell in a grid against
 * `decideApproval` for the matching operation and fixed evidence.
 */
function assertMatchesDecideApproval(
  grid,
  operation,
  members,
  fixedEvidence,
  omitSettings = [],
) {
  assert.equal(grid.operation, operation);
  assert.equal(grid.scope, SCOPE);
  assert.equal(grid.scopeId, SCOPE_ID);
  assert.deepEqual(grid.missingSettings, omitSettings);
  assert.equal(grid.rows.length, members.length);

  for (const member of members) {
    const row = grid.rows.find((item) => item.rowKey === memberRowKey(member));
    assert.ok(row, `Missing grid row for ${member.id}`);

    for (const setting of SETTINGS) {
      const cell = row.cells[setting];
      if (omitSettings.includes(setting)) {
        assert.equal(cell.present, false);
        assert.equal(cell.outcome, "unverified");
        assert.equal(cell.requiresHumanApproval, true);
        continue;
      }

      const evidence = evidenceForMember(fixedEvidence, setting, member.id);
      const expected = decideApproval({
        operation,
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting,
        itemId: member.id,
        currentVersion: member.version,
        isNewItem: member.isNew,
        scan: member.scan,
        ...(evidence === undefined ? {} : { evidence }),
      });

      assert.equal(cell.present, true);
      assert.equal(cell.outcome, expected.outcome);
      assert.equal(cell.requiresHumanApproval, expected.requiresHumanApproval);
      assert.equal(cell.reason, expected.reason);
      assert.equal(row.outcomes[setting], expected.outcome);
      assert.equal(
        row.requiresHumanApproval[setting],
        expected.requiresHumanApproval,
      );
    }
  }
}

function indexWarningChangesByKey(settingSummary) {
  const map = new Map();
  for (const [kind, prop] of Object.entries(BUCKET_MAP)) {
    const bucket = settingSummary[prop];
    assert.equal(Object.isFrozen(bucket), true);
    assert.equal(settingSummary.counts[kind], bucket.length);
    for (const entry of bucket) {
      assert.equal(map.has(entry.rowKey), false);
      assert.equal(entry.kind, kind);
      map.set(entry.rowKey, entry);
    }
  }
  return map;
}

function expectedReverseTransition(transition) {
  if (transition === "appeared") return "disappeared";
  if (transition === "disappeared") return "appeared";
  return transition;
}

function expectedReverseWarningKind(entry) {
  if (entry.kind === "unavailable") return "unavailable";
  if (entry.kind === "still-warning") return "still-warning";
  if (entry.kind === "new-warning") {
    if (entry.beforeOutcome === "allowed") return "warning-ended";
    if (entry.beforeOutcome === "approval-required") {
      return "replaced-by-question";
    }
    if (entry.beforeOutcome === "paused") return "replaced-by-pause";
    return "other-outcome";
  }
  if (
    entry.kind === "warning-ended" ||
    entry.kind === "replaced-by-question" ||
    entry.kind === "replaced-by-pause"
  ) {
    return "new-warning";
  }
  if (entry.kind === "other-outcome") {
    if (entry.beforeOutcome === "soft-warning") return "new-warning";
    if (entry.beforeOutcome === "unverified") return "other-outcome";
    return "no-warning";
  }
  if (entry.beforeOutcome === "unverified") return "other-outcome";
  return "no-warning";
}

/**
 * Compare forward (before -> after) and reverse (after -> before) question
 * diffs and derived soft warning changes, verifying exact symmetry.
 */
function assertForwardReverseSymmetry(before, after, label) {
  const beforeSnapshot = JSON.stringify(before);
  const afterSnapshot = JSON.stringify(after);

  const forwardQ = compareApprovalRevisionQuestions({ before, after });
  const reverseQ = compareApprovalRevisionQuestions({
    before: after,
    after: before,
  });
  const forwardW = compareApprovalRevisionWarningChanges(forwardQ);
  const reverseW = compareApprovalRevisionWarningChanges(reverseQ);

  assert.equal(Object.isFrozen(forwardQ), true, `${label} forwardQ frozen`);
  assert.equal(Object.isFrozen(reverseQ), true, `${label} reverseQ frozen`);
  assert.equal(Object.isFrozen(forwardW), true, `${label} forwardW frozen`);
  assert.equal(Object.isFrozen(reverseW), true, `${label} reverseW frozen`);

  assert.equal(forwardQ.operation, before.operation);
  assert.equal(reverseQ.operation, before.operation);
  assert.equal(forwardW.operation, forwardQ.operation);
  assert.equal(reverseW.operation, reverseQ.operation);
  assert.deepEqual(forwardQ.unresolved, reverseQ.unresolved);
  assert.deepEqual(forwardW.unresolved, forwardQ.unresolved);
  assert.deepEqual(reverseW.unresolved, reverseQ.unresolved);

  assert.deepEqual(
    forwardQ.added.map((row) => row.rowKey),
    reverseQ.removed.map((row) => row.rowKey),
  );
  assert.deepEqual(
    forwardQ.removed.map((row) => row.rowKey),
    reverseQ.added.map((row) => row.rowKey),
  );

  const reverseQByKey = new Map(reverseQ.rows.map((row) => [row.rowKey, row]));
  assert.equal(forwardQ.rows.length, reverseQ.rows.length);

  for (const fRow of forwardQ.rows) {
    const rRow = reverseQByKey.get(fRow.rowKey);
    assert.ok(rRow, `${label}: missing reverse row for ${fRow.rowKey}`);
    assert.equal(fRow.beforeVersion, rRow.afterVersion);
    assert.equal(fRow.afterVersion, rRow.beforeVersion);
    if (fRow.membershipChange === "added") {
      assert.equal(rRow.membershipChange, "removed");
    } else if (fRow.membershipChange === "removed") {
      assert.equal(rRow.membershipChange, "added");
    } else {
      assert.equal(rRow.membershipChange, fRow.membershipChange);
    }

    for (const setting of SETTINGS) {
      const fCell = fRow.settings[setting];
      const rCell = rRow.settings[setting];
      assert.equal(
        rCell.transition,
        expectedReverseTransition(fCell.transition),
        `${label} ${setting} transition for ${fRow.rowKey}`,
      );
      assert.equal(rCell.beforeAvailable, fCell.afterAvailable);
      assert.equal(rCell.afterAvailable, fCell.beforeAvailable);
      assert.equal(rCell.questionBefore, fCell.questionAfter);
      assert.equal(rCell.questionAfter, fCell.questionBefore);
      assert.equal(rCell.beforeOutcome, fCell.afterOutcome);
      assert.equal(rCell.afterOutcome, fCell.beforeOutcome);
      assert.equal(rCell.beforeReason, fCell.afterReason);
      assert.equal(rCell.afterReason, fCell.beforeReason);
    }
  }

  for (const setting of SETTINGS) {
    const fqSummary = forwardQ.bySetting[setting];
    const rqSummary = reverseQ.bySetting[setting];
    assert.deepEqual(fqSummary.appeared, rqSummary.disappeared);
    assert.deepEqual(fqSummary.disappeared, rqSummary.appeared);
    assert.deepEqual(fqSummary.stayedQuestion, rqSummary.stayedQuestion);
    assert.deepEqual(fqSummary.stayedClear, rqSummary.stayedClear);
    assert.deepEqual(fqSummary.unavailable, rqSummary.unavailable);
    if (fqSummary.netQuestionChange === null) {
      assert.equal(rqSummary.netQuestionChange, null);
    } else {
      assert.equal(
        rqSummary.netQuestionChange,
        fqSummary.netQuestionChange === 0 ? 0 : -fqSummary.netQuestionChange,
      );
    }

    const fwSummary = forwardW.bySetting[setting];
    const rwSummary = reverseW.bySetting[setting];
    assert.deepEqual(
      fwSummary.membersAdded.map((item) => item.rowKey),
      rwSummary.membersRemoved.map((item) => item.rowKey),
    );
    assert.deepEqual(
      fwSummary.membersRemoved.map((item) => item.rowKey),
      rwSummary.membersAdded.map((item) => item.rowKey),
    );

    const fwByKey = indexWarningChangesByKey(fwSummary);
    const rwByKey = indexWarningChangesByKey(rwSummary);
    assert.equal(fwByKey.size, forwardQ.rows.length);
    assert.equal(rwByKey.size, reverseQ.rows.length);

    for (const [rowKey, fEntry] of fwByKey.entries()) {
      const rEntry = rwByKey.get(rowKey);
      assert.ok(rEntry, `${label} ${setting}: missing reverse warning entry`);
      assert.equal(
        rEntry.kind,
        expectedReverseWarningKind(fEntry),
        `${label} ${setting} reverse warning kind for ${rowKey}`,
      );
      assert.equal(rEntry.beforePresent, fEntry.afterPresent);
      assert.equal(rEntry.afterPresent, fEntry.beforePresent);
      assert.equal(rEntry.beforeVersion, fEntry.afterVersion);
      assert.equal(rEntry.afterVersion, fEntry.beforeVersion);
      assert.equal(rEntry.beforeOutcome, fEntry.afterOutcome);
      assert.equal(rEntry.afterOutcome, fEntry.beforeOutcome);
      assert.equal(rEntry.beforeReason, fEntry.afterReason);
      assert.equal(rEntry.afterReason, fEntry.beforeReason);
    }
  }

  assert.equal(JSON.stringify(before), beforeSnapshot);
  assert.equal(JSON.stringify(after), afterSnapshot);

  return { forwardQ, reverseQ, forwardW, reverseW };
}

test("round trip across three mixed belt revision grids with fixed evidence matches decideApproval and preserves forward/reverse symmetry", () => {
  const fixedEvidence = buildFixedEvidence({
    "github.com/example-org/skills/return-home": V1,
    "github.com/example-org/skills/warn-to-question": V1,
    "github.com/example-org/skills/removed-and-returned": V1,
    "srv-alpha/shared_tool": FP1,
    "srv-beta/shared_tool": FP1,
    "srv-beta/pause_tool": FP1,
  });
  const fixedEvidenceSnapshot = JSON.stringify(fixedEvidence);

  // rev0: original baseline where every approved item matches its fixed evidence.
  // missing-evidence has no evidence row in any setting.
  const rev0Members = deepFreeze([
    makeSkill("return-home", V1),
    makeSkill("warn-to-question", V1),
    makeSkill("removed-and-returned", V1),
    makeSkill("missing-evidence", V1),
    makeTool("srv-alpha", "shared_tool", FP1),
    makeTool("srv-beta", "shared_tool", FP1),
    makeTool("srv-beta", "pause_tool", FP1),
  ]);

  // rev1: updates diverge; removed-and-returned leaves; srv-alpha/shared_tool
  // updates while identically named srv-beta/shared_tool stays on FP1.
  const rev1Members = deepFreeze([
    makeSkill("return-home", V2),
    makeSkill("warn-to-question", V2),
    makeSkill("missing-evidence", V2),
    makeTool("srv-alpha", "shared_tool", FP2),
    makeTool("srv-beta", "shared_tool", FP1),
    makeTool("srv-beta", "pause_tool", FP2),
  ]);

  // rev2: return-home, srv-alpha/shared_tool, and removed-and-returned return
  // to their original versions; warn-to-question becomes unscanned (question);
  // srv-beta/pause_tool fails scan (paused).
  const rev2Members = deepFreeze([
    makeSkill("return-home", V1),
    makeSkill("warn-to-question", V2, { scan: "disabled" }),
    makeSkill("removed-and-returned", V1),
    makeSkill("missing-evidence", V1),
    makeTool("srv-alpha", "shared_tool", FP1),
    makeTool("srv-beta", "shared_tool", FP1),
    makeTool("srv-beta", "pause_tool", FP2, { scan: "failed" }),
  ]);

  for (const operation of OPERATIONS) {
    const rev0 = buildGrid({ operation, members: rev0Members, fixedEvidence });
    const rev1 = buildGrid({ operation, members: rev1Members, fixedEvidence });
    const rev2 = buildGrid({ operation, members: rev2Members, fixedEvidence });

    assertMatchesDecideApproval(rev0, operation, rev0Members, fixedEvidence);
    assertMatchesDecideApproval(rev1, operation, rev1Members, fixedEvidence);
    assertMatchesDecideApproval(rev2, operation, rev2Members, fixedEvidence);

    const leg01 = assertForwardReverseSymmetry(
      rev0,
      rev1,
      `${operation} rev0->rev1`,
    );
    const leg12 = assertForwardReverseSymmetry(
      rev1,
      rev2,
      `${operation} rev1->rev2`,
    );
    const net02 = assertForwardReverseSymmetry(
      rev0,
      rev2,
      `${operation} rev0->rev2`,
    );

    // Step 1 (rev0 -> rev1): soft warnings begin under updates and never-ask;
    // srv-alpha/shared_tool diverges from srv-beta/shared_tool.
    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const w01 = leg01.forwardW.bySetting[setting];
      const rw01 = leg01.reverseW.bySetting[setting];
      assert.deepEqual(w01.newWarning.map((item) => item.itemId).sort(), [
        "github.com/example-org/skills/return-home",
        "github.com/example-org/skills/warn-to-question",
        "srv-alpha/shared_tool",
        "srv-beta/pause_tool",
      ]);
      assert.deepEqual(rw01.warningEnded.map((item) => item.itemId).sort(), [
        "github.com/example-org/skills/return-home",
        "github.com/example-org/skills/warn-to-question",
        "srv-alpha/shared_tool",
        "srv-beta/pause_tool",
      ]);
      assert.equal(
        w01.noWarning.some((item) => item.itemId === "srv-beta/shared_tool"),
        true,
      );
      assert.deepEqual(
        w01.membersRemoved.map((item) => item.itemId),
        ["github.com/example-org/skills/removed-and-returned"],
      );
      assert.equal(w01.membersRemoved[0].beforeOutcome, "allowed");
      assert.equal(w01.membersRemoved[0].afterOutcome, null);

      // Step 2 (rev1 -> rev2): distinguish warnings that end from those
      // replaced by questions or pauses, and verify the removed skill returns
      // allowed at its original commit.
      const w12 = leg12.forwardW.bySetting[setting];
      const rw12 = leg12.reverseW.bySetting[setting];
      const q12 = leg12.forwardQ.bySetting[setting];

      assert.deepEqual(w12.warningEnded.map((item) => item.itemId).sort(), [
        "github.com/example-org/skills/return-home",
        "srv-alpha/shared_tool",
      ]);
      for (const ended of w12.warningEnded) {
        assert.equal(ended.beforeOutcome, "soft-warning");
        assert.equal(ended.afterOutcome, "allowed");
        assert.equal(q12.stayedClear.includes(ended.rowKey), true);
      }

      assert.deepEqual(
        w12.replacedByQuestion.map((item) => item.itemId),
        ["github.com/example-org/skills/warn-to-question"],
      );
      assert.equal(w12.replacedByQuestion[0].beforeOutcome, "soft-warning");
      assert.equal(w12.replacedByQuestion[0].afterOutcome, "approval-required");
      assert.equal(
        q12.appeared.includes(w12.replacedByQuestion[0].rowKey),
        true,
      );

      assert.deepEqual(
        w12.replacedByPause.map((item) => item.itemId),
        ["srv-beta/pause_tool"],
      );
      assert.equal(w12.replacedByPause[0].afterOutcome, "paused");
      assert.equal(q12.appeared.includes(w12.replacedByPause[0].rowKey), true);

      // Reverse (rev2 -> rev1): ended, replaced-by-question, and
      // replaced-by-pause all appear as new warnings with distinct before outcomes.
      const rw12NewById = new Map(
        rw12.newWarning.map((item) => [item.itemId, item]),
      );
      assert.equal(rw12NewById.size, 4);
      assert.equal(
        rw12NewById.get("github.com/example-org/skills/return-home")
          .beforeOutcome,
        "allowed",
      );
      assert.equal(
        rw12NewById.get("srv-alpha/shared_tool").beforeOutcome,
        "allowed",
      );
      assert.equal(
        rw12NewById.get("github.com/example-org/skills/warn-to-question")
          .beforeOutcome,
        "approval-required",
      );
      assert.equal(
        rw12NewById.get("srv-beta/pause_tool").beforeOutcome,
        "paused",
      );

      assert.deepEqual(
        w12.membersAdded.map((item) => item.itemId),
        ["github.com/example-org/skills/removed-and-returned"],
      );
      assert.equal(w12.membersAdded[0].beforeOutcome, null);
      assert.equal(w12.membersAdded[0].afterOutcome, "allowed");

      // Net round trip (rev0 -> rev2): returning items are version-unchanged
      // and clear; only warn-to-question and pause_tool carry new questions.
      const q02 = net02.forwardQ.bySetting[setting];
      assert.deepEqual(
        q02.appeared
          .map(
            (key) =>
              net02.forwardQ.rows.find((row) => row.rowKey === key).itemId,
          )
          .sort(),
        [
          "github.com/example-org/skills/warn-to-question",
          "srv-beta/pause_tool",
        ],
      );
      assert.equal(q02.disappeared.length, 0);
      for (const returnedId of [
        "github.com/example-org/skills/return-home",
        "github.com/example-org/skills/removed-and-returned",
        "srv-alpha/shared_tool",
        "srv-beta/shared_tool",
      ]) {
        const row = net02.forwardQ.rows.find(
          (item) => item.itemId === returnedId,
        );
        assert.ok(row);
        assert.equal(row.membershipChange, "version-unchanged");
        assert.equal(row.settings[setting].beforeOutcome, "allowed");
        assert.equal(row.settings[setting].afterOutcome, "allowed");
        assert.equal(row.settings[setting].transition, "stayed-clear");
      }
    }

    // Missing evidence row stays distinct across settings:
    // approval-required under one-time/updates, unverified under never-ask.
    const missingRow01 = leg01.forwardQ.rows.find(
      (row) => row.itemId === "github.com/example-org/skills/missing-evidence",
    );
    assert.equal(
      missingRow01.settings["one-time"].beforeOutcome,
      "approval-required",
    );
    assert.equal(
      missingRow01.settings["one-time"].afterOutcome,
      "approval-required",
    );
    assert.equal(
      missingRow01.settings["one-time-plus-updates"].beforeOutcome,
      "approval-required",
    );
    assert.equal(
      missingRow01.settings["one-time-plus-updates"].afterOutcome,
      "approval-required",
    );
    assert.equal(
      missingRow01.settings["never-ask"].beforeOutcome,
      "unverified",
    );
    assert.equal(missingRow01.settings["never-ask"].afterOutcome, "unverified");
    assert.equal(
      leg01.forwardW.bySetting["never-ask"].otherOutcome.some(
        (item) =>
          item.itemId === "github.com/example-org/skills/missing-evidence",
      ),
      true,
    );

    // Under one-time, updates ask immediately rather than soft-warning.
    const oneTime01 = leg01.forwardW.bySetting["one-time"];
    const oneTime12 = leg12.forwardW.bySetting["one-time"];
    assert.equal(oneTime01.newWarning.length, 0);
    assert.equal(oneTime12.warningEnded.length, 0);
    assert.equal(oneTime12.replacedByQuestion.length, 0);
    assert.deepEqual(
      leg01.forwardQ.bySetting["one-time"].appeared
        .map(
          (key) => leg01.forwardQ.rows.find((row) => row.rowKey === key).itemId,
        )
        .sort(),
      [
        "github.com/example-org/skills/return-home",
        "github.com/example-org/skills/warn-to-question",
        "srv-alpha/shared_tool",
        "srv-beta/pause_tool",
      ],
    );
  }

  assert.equal(JSON.stringify(fixedEvidence), fixedEvidenceSnapshot);
});

test("keeps omitted setting columns unavailable during a round trip and refuses cross-operation comparison", () => {
  const fixedEvidence = buildFixedEvidence({
    "github.com/example-org/skills/return-home": V1,
    "srv-alpha/shared_tool": FP1,
    "srv-beta/shared_tool": FP1,
  });

  const rev0Members = deepFreeze([
    makeSkill("return-home", V1),
    makeTool("srv-alpha", "shared_tool", FP1),
    makeTool("srv-beta", "shared_tool", FP1),
  ]);
  const rev1Members = deepFreeze([
    makeSkill("return-home", V2),
    makeTool("srv-alpha", "shared_tool", FP2),
    makeTool("srv-beta", "shared_tool", FP1),
  ]);

  const omit = ["one-time-plus-updates"];
  const loadRev0Missing = buildGrid({
    operation: "load",
    members: rev0Members,
    fixedEvidence,
    omitSettings: omit,
  });
  const loadRev1Complete = buildGrid({
    operation: "load",
    members: rev1Members,
    fixedEvidence,
  });
  const downloadRev1Complete = buildGrid({
    operation: "download",
    members: rev1Members,
    fixedEvidence,
  });

  assertMatchesDecideApproval(
    loadRev0Missing,
    "load",
    rev0Members,
    fixedEvidence,
    omit,
  );
  assertMatchesDecideApproval(
    loadRev1Complete,
    "load",
    rev1Members,
    fixedEvidence,
  );

  const { forwardQ, forwardW } = assertForwardReverseSymmetry(
    loadRev0Missing,
    loadRev1Complete,
    "load omitted-column",
  );
  assert.equal(forwardQ.summary.anyUnavailable, true);
  assert.equal(
    forwardW.bySetting["one-time-plus-updates"].unavailable.length,
    3,
  );
  assert.equal(
    forwardW.bySetting["one-time-plus-updates"].newWarning.length,
    0,
  );
  assert.equal(forwardW.bySetting["never-ask"].newWarning.length, 2);

  assert.throws(
    () =>
      compareApprovalRevisionQuestions({
        before: loadRev1Complete,
        after: downloadRev1Complete,
      }),
    RangeError,
  );
});
