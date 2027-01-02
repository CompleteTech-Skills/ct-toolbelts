import test from "node:test";
import assert from "node:assert/strict";
import { compareApprovalVersionTransitions } from "../packages/core/src/approval-version-transition-grid.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import { compareApprovalOperationQuestionChanges } from "../packages/core/src/approval-operation-question-changes.ts";
import { compareApprovalRevisionWarningChanges } from "../packages/core/src/approval-revision-warning-changes.ts";

const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);
const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);

const BELT_SCOPE_ID = "belt:agreement-demo";
const SKILL_REPO = "github.com/acme/skills";

const V1 = "0123456789abcdef0123456789abcdef01234567";
const V2 = "1123456789abcdef0123456789abcdef01234567";
const FP1 = `sha256:${"a".repeat(64)}`;
const FP2 = `sha256:${"b".repeat(64)}`;

const WARNING_BUCKETS = Object.freeze([
  ["new-warning", "newWarning"],
  ["still-warning", "stillWarning"],
  ["warning-ended", "warningEnded"],
  ["replaced-by-question", "replacedByQuestion"],
  ["replaced-by-pause", "replacedByPause"],
  ["other-outcome", "otherOutcome"],
  ["no-warning", "noWarning"],
  ["unavailable", "unavailable"],
]);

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
    name: extra.name ?? path,
    id: `${repo}/${path}`,
    version,
    approved,
    isNew: extra.isNew ?? false,
    scan: extra.scan ?? "passed",
    omitEvidence: extra.omitEvidence ?? false,
    omitObserved: extra.omitObserved ?? false,
    operations: extra.operations,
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
    omitEvidence: extra.omitEvidence ?? false,
    omitObserved: extra.omitObserved ?? false,
    operations: extra.operations,
  });
}

function buildGrid({
  operation,
  scope = "belt",
  scopeId = BELT_SCOPE_ID,
  members,
  omitSettings = [],
  defaultOperations = ["search", "download", "load", "unload"],
}) {
  const columns = {};
  for (const setting of SETTINGS) {
    if (omitSettings.includes(setting)) continue;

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
            scope,
            scopeId,
            setting,
            operations: [...(member.operations ?? defaultOperations)],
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
            scope,
            scopeId,
            setting,
            operations: [...(member.operations ?? defaultOperations)],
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
        scope,
        scopeId,
        setting,
        operations: [...defaultOperations],
        ...(setting === "never-ask"
          ? {
              observedVersions: members
                .filter(
                  (member) =>
                    member.approved !== undefined &&
                    !member.omitObserved &&
                    !member.omitEvidence,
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
      scope,
      scopeId,
      columns,
    }),
  );
}

function expectedMovement(questionBefore, questionAfter) {
  if (questionBefore === false && questionAfter === true) return "arose";
  if (questionBefore === true && questionAfter === false) return "cleared";
  if (questionBefore === true && questionAfter === true) {
    return "remained-question";
  }
  if (questionBefore === false && questionAfter === false) {
    return "remained-clear";
  }
  if (questionBefore === null && questionAfter === true) return "arose";
  if (questionBefore === null && questionAfter === false) {
    return "remained-clear";
  }
  if (questionBefore === true && questionAfter === null) return "cleared";
  if (questionBefore === false && questionAfter === null) {
    return "remained-clear";
  }
  return "unknown";
}

function assertWarningBucketMatchesMovement(bucketKind, cell, entry) {
  const movement = cell.movement;
  if (bucketKind === "unavailable") {
    assert.equal(movement, "unknown");
    return;
  }
  assert.equal(
    movement,
    expectedMovement(cell.questionBefore, cell.questionAfter),
    `Movement mismatch for ${entry.operation} ${entry.rowKey} ${entry.setting}`,
  );

  switch (bucketKind) {
    case "new-warning":
      assert.notEqual(entry.beforeOutcome, "soft-warning");
      assert.equal(entry.afterOutcome, "soft-warning");
      assert.equal(cell.questionAfter, false);
      assert.ok(
        movement === "remained-clear" || movement === "cleared",
        `Expected new-warning to clear or remain clear, got ${movement}`,
      );
      break;
    case "still-warning":
      assert.equal(entry.beforeOutcome, "soft-warning");
      assert.equal(entry.afterOutcome, "soft-warning");
      assert.equal(cell.questionBefore, false);
      assert.equal(cell.questionAfter, false);
      assert.equal(movement, "remained-clear");
      break;
    case "warning-ended":
      assert.equal(entry.beforeOutcome, "soft-warning");
      assert.equal(entry.afterOutcome, "allowed");
      assert.equal(cell.questionBefore, false);
      assert.equal(cell.questionAfter, false);
      assert.equal(movement, "remained-clear");
      break;
    case "replaced-by-question":
      assert.equal(entry.beforeOutcome, "soft-warning");
      assert.equal(entry.afterOutcome, "approval-required");
      assert.equal(cell.questionBefore, false);
      assert.equal(cell.questionAfter, true);
      assert.equal(movement, "arose");
      break;
    case "replaced-by-pause":
      assert.equal(entry.beforeOutcome, "soft-warning");
      assert.equal(entry.afterOutcome, "paused");
      assert.equal(cell.questionBefore, false);
      assert.equal(cell.questionAfter, true);
      assert.equal(movement, "arose");
      break;
    case "other-outcome":
      assert.ok(
        entry.beforeOutcome === "soft-warning" ||
          entry.afterOutcome === "unverified",
        `Unexpected other-outcome pair: ${entry.beforeOutcome} -> ${entry.afterOutcome}`,
      );
      if (entry.afterOutcome === "unverified") {
        assert.equal(cell.questionAfter, true);
      }
      if (entry.afterOutcome === null) {
        assert.equal(entry.membershipChange, "removed");
        assert.equal(entry.beforeOutcome, "soft-warning");
        assert.equal(cell.questionAfter, null);
      }
      break;
    case "no-warning":
      assert.notEqual(entry.beforeOutcome, "soft-warning");
      assert.notEqual(entry.afterOutcome, "soft-warning");
      assert.notEqual(entry.afterOutcome, "unverified");
      break;
    default:
      assert.fail(`Unknown warning bucket kind: ${bucketKind}`);
  }
}

function joinAndVerify(comparisons) {
  const opChanges = compareApprovalOperationQuestionChanges({ comparisons });
  assert.equal(Object.isFrozen(opChanges), true);
  assert.equal(Object.isFrozen(opChanges.operations), true);

  const warningsByOp = new Map();
  const joined = new Map();

  for (const opEntry of opChanges.operations) {
    const operation = opEntry.operation;
    const directDiff = compareApprovalRevisionQuestions(comparisons[operation]);
    assert.deepEqual(opEntry.comparison, directDiff);

    const warningChanges = compareApprovalRevisionWarningChanges(
      opEntry.comparison,
    );
    assert.equal(Object.isFrozen(warningChanges), true);
    assert.equal(warningChanges.operation, operation);
    assert.equal(warningChanges.scope, opEntry.scope);
    assert.equal(warningChanges.scopeId, opEntry.scopeId);
    assert.deepEqual(warningChanges.settings, opEntry.comparison.settings);
    assert.deepEqual(warningChanges.unresolved, opEntry.unresolved);

    warningsByOp.set(operation, warningChanges);

    const memberByKey = new Map(
      opEntry.members.map((member) => [member.rowKey, member]),
    );
    const opJoin = new Map();
    joined.set(operation, opJoin);

    for (const setting of SETTINGS) {
      const wSummary = warningChanges.bySetting[setting];
      const seenKeys = new Set();
      let bucketTotal = 0;

      for (const [bucketKind, prop] of WARNING_BUCKETS) {
        const bucket = wSummary[prop];
        assert.equal(Object.isFrozen(bucket), true);
        assert.equal(wSummary.counts[bucketKind], bucket.length);
        bucketTotal += bucket.length;

        for (const entry of bucket) {
          assert.equal(
            seenKeys.has(entry.rowKey),
            false,
            `Duplicate rowKey ${entry.rowKey} in ${operation}/${setting}`,
          );
          seenKeys.add(entry.rowKey);

          const member = memberByKey.get(entry.rowKey);
          assert.ok(
            member,
            `Missing operation member for ${operation}/${setting}/${entry.rowKey}`,
          );
          const cell = member.bySetting[setting];

          assert.equal(entry.kind, bucketKind);
          assert.equal(entry.operation, operation);
          assert.equal(entry.scope, opEntry.scope);
          assert.equal(entry.scopeId, opEntry.scopeId);
          assert.equal(entry.setting, setting);
          assert.equal(entry.kindOfMember, member.kind);
          assert.equal(entry.itemId, member.itemId);
          assert.equal(entry.name, member.name);
          assert.equal(entry.repo, member.repo);
          assert.equal(entry.path, member.path);
          assert.equal(entry.server, member.server);
          assert.equal(entry.membershipChange, member.membershipChange);
          assert.equal(entry.beforeVersion, member.beforeVersion);
          assert.equal(entry.afterVersion, member.afterVersion);
          assert.equal(entry.beforeOutcome, cell.beforeOutcome);
          assert.equal(entry.afterOutcome, cell.afterOutcome);

          assertWarningBucketMatchesMovement(bucketKind, cell, entry);

          const rowJoin = opJoin.get(entry.rowKey) ?? new Map();
          rowJoin.set(setting, { member, cell, warning: entry, bucketKind });
          opJoin.set(entry.rowKey, rowJoin);
        }
      }

      assert.equal(bucketTotal, opEntry.members.length);
      assert.deepEqual(
        wSummary.membersAdded.map((item) => item.rowKey),
        opEntry.members
          .filter((member) => member.membershipChange === "added")
          .map((member) => member.rowKey),
      );
      assert.deepEqual(
        wSummary.membersRemoved.map((item) => item.rowKey),
        opEntry.members
          .filter((member) => member.membershipChange === "removed")
          .map((member) => member.rowKey),
      );
    }
  }

  return { opChanges, warningsByOp, joined };
}

test("follows a covered skill and two namesake tools through version change, added member, and failed scan", () => {
  const skillKey = `skill:${SKILL_REPO}\0deploy-guide`;
  const addedKey = `skill:${SKILL_REPO}\0new-helper`;
  const alphaKey = "tool:srv-alpha\0lookup";
  const betaKey = "tool:srv-beta\0lookup";

  const rev0Members = deepFreeze([
    makeSkill("deploy-guide", V1, V1),
    makeTool("srv-alpha", "lookup", FP1, FP1),
    makeTool("srv-beta", "lookup", FP1, FP1),
  ]);
  const rev1Members = deepFreeze([
    makeSkill("deploy-guide", V2, V1),
    makeTool("srv-alpha", "lookup", FP2, FP1),
    makeTool("srv-beta", "lookup", FP1, FP1),
    makeSkill("new-helper", V1, undefined, { isNew: true, omitEvidence: true }),
  ]);
  const rev2Members = deepFreeze([
    makeSkill("deploy-guide", V2, V1, { scan: "failed" }),
    makeTool("srv-alpha", "lookup", FP2, FP1, { scan: "failed" }),
    makeTool("srv-beta", "lookup", FP1, FP1),
    makeSkill("new-helper", V1, undefined, { isNew: true, omitEvidence: true }),
  ]);

  const load0 = buildGrid({ operation: "load", members: rev0Members });
  const load1 = buildGrid({ operation: "load", members: rev1Members });
  const load2 = buildGrid({ operation: "load", members: rev2Members });

  // Step 1: version change + added member.
  const step1 = joinAndVerify({ load: { before: load0, after: load1 } });
  const step1Snapshot = JSON.stringify(step1.opChanges);
  const step1WarningsSnapshot = JSON.stringify(step1.warningsByOp.get("load"));
  const j1 = step1.joined.get("load");

  // decisions.md: under one-time, updated skill and tool ask again (no warning);
  // new member also asks. Unchanged namesake tool on srv-beta stays allowed.
  assert.equal(
    j1.get(skillKey).get("one-time").warning.afterOutcome,
    "approval-required",
  );
  assert.equal(j1.get(skillKey).get("one-time").bucketKind, "no-warning");
  assert.equal(j1.get(skillKey).get("one-time").cell.movement, "arose");
  assert.equal(
    j1.get(alphaKey).get("one-time").warning.afterOutcome,
    "approval-required",
  );
  assert.equal(j1.get(alphaKey).get("one-time").bucketKind, "no-warning");
  assert.equal(j1.get(betaKey).get("one-time").warning.afterOutcome, "allowed");
  assert.equal(j1.get(betaKey).get("one-time").cell.movement, "remained-clear");
  assert.equal(
    j1.get(addedKey).get("one-time").warning.afterOutcome,
    "approval-required",
  );
  assert.equal(j1.get(addedKey).get("one-time").cell.movement, "arose");

  // decisions.md: under one-time-plus-updates, updates show soft-warning;
  // new member asks first.
  for (const key of [skillKey, alphaKey]) {
    const rec = j1.get(key).get("one-time-plus-updates");
    assert.equal(rec.warning.afterOutcome, "soft-warning");
    assert.equal(rec.bucketKind, "new-warning");
    assert.equal(rec.cell.movement, "remained-clear");
    assert.equal(rec.cell.questionAfter, false);
  }
  assert.equal(
    j1.get(betaKey).get("one-time-plus-updates").warning.afterOutcome,
    "allowed",
  );
  assert.equal(
    j1.get(addedKey).get("one-time-plus-updates").warning.afterOutcome,
    "approval-required",
  );
  assert.equal(
    j1.get(addedKey).get("one-time-plus-updates").bucketKind,
    "no-warning",
  );
  assert.equal(
    j1.get(addedKey).get("one-time-plus-updates").cell.movement,
    "arose",
  );

  // decisions.md: under never-ask, updates show soft-warning and new member is covered.
  for (const key of [skillKey, alphaKey]) {
    const rec = j1.get(key).get("never-ask");
    assert.equal(rec.warning.afterOutcome, "soft-warning");
    assert.equal(rec.bucketKind, "new-warning");
    assert.equal(rec.cell.movement, "remained-clear");
  }
  assert.equal(
    j1.get(addedKey).get("never-ask").warning.afterOutcome,
    "allowed",
  );
  assert.equal(j1.get(addedKey).get("never-ask").bucketKind, "no-warning");
  assert.equal(
    j1.get(addedKey).get("never-ask").cell.movement,
    "remained-clear",
  );
  assert.equal(
    j1.get(betaKey).get("never-ask").warning.afterOutcome,
    "allowed",
  );

  // Step 2: failed scan pauses updated skill and srv-alpha/lookup under every setting.
  const step2 = joinAndVerify({ load: { before: load1, after: load2 } });
  const j2 = step2.joined.get("load");

  for (const key of [skillKey, alphaKey]) {
    assert.equal(j2.get(key).get("one-time").warning.afterOutcome, "paused");
    assert.equal(
      j2.get(key).get("one-time").cell.movement,
      "remained-question",
    );
    assert.equal(j2.get(key).get("one-time").bucketKind, "no-warning");

    for (const setting of ["one-time-plus-updates", "never-ask"]) {
      const rec = j2.get(key).get(setting);
      assert.equal(rec.warning.beforeOutcome, "soft-warning");
      assert.equal(rec.warning.afterOutcome, "paused");
      assert.equal(rec.bucketKind, "replaced-by-pause");
      assert.equal(rec.cell.movement, "arose");
      assert.equal(rec.cell.questionAfter, true);
    }
  }

  // Namesake tool on srv-beta remains unaffected by srv-alpha's update and pause.
  for (const setting of SETTINGS) {
    assert.equal(j2.get(betaKey).get(setting).warning.afterOutcome, "allowed");
    assert.equal(j2.get(betaKey).get(setting).cell.movement, "remained-clear");
    assert.equal(j2.get(betaKey).get(setting).bucketKind, "no-warning");
  }

  // Earlier results remain unchanged after step 2 runs.
  assert.equal(JSON.stringify(step1.opChanges), step1Snapshot);
  assert.equal(
    JSON.stringify(step1.warningsByOp.get("load")),
    step1WarningsSnapshot,
  );
});

test("rotates evidence across search, download, load, and unload with fixed question count while warnings migrate", () => {
  const skillKey = `skill:${SKILL_REPO}\0deploy-guide`;
  const alphaKey = "tool:srv-alpha\0lookup";
  const betaKey = "tool:srv-beta\0lookup";

  const opsAll = ["search", "download", "load", "unload"];
  const noSearch = ["download", "load", "unload"];
  const noUnload = ["search", "download", "load"];

  const comparisons = {
    search: {
      before: buildGrid({
        operation: "search",
        members: [
          makeSkill("deploy-guide", V1, V1, { operations: opsAll }),
          makeTool("srv-alpha", "lookup", FP1, FP1, { operations: noSearch }),
          makeTool("srv-beta", "lookup", FP1, FP1, { operations: opsAll }),
        ],
      }),
      after: buildGrid({
        operation: "search",
        members: [
          makeSkill("deploy-guide", V1, V1, { operations: opsAll }),
          makeTool("srv-alpha", "lookup", FP1, FP1, { operations: opsAll }),
          makeTool("srv-beta", "lookup", FP1, FP1, { operations: noSearch }),
        ],
      }),
    },
    download: {
      before: buildGrid({
        operation: "download",
        members: [
          makeSkill("deploy-guide", V2, V1),
          makeTool("srv-alpha", "lookup", FP1, FP1),
          makeTool("srv-beta", "lookup", FP1, FP1),
        ],
      }),
      after: buildGrid({
        operation: "download",
        members: [
          makeSkill("deploy-guide", V1, V1),
          makeTool("srv-alpha", "lookup", FP1, FP1),
          makeTool("srv-beta", "lookup", FP1, FP1),
        ],
      }),
    },
    load: {
      before: buildGrid({
        operation: "load",
        members: [
          makeSkill("deploy-guide", V1, V1),
          makeTool("srv-alpha", "lookup", FP1, FP1),
          makeTool("srv-beta", "lookup", FP1, FP1),
        ],
      }),
      after: buildGrid({
        operation: "load",
        members: [
          makeSkill("deploy-guide", V2, V1),
          makeTool("srv-alpha", "lookup", FP1, FP1),
          makeTool("srv-beta", "lookup", FP1, FP1),
        ],
      }),
    },
    unload: {
      before: buildGrid({
        operation: "unload",
        members: [
          makeSkill("deploy-guide", V1, V1, { operations: noUnload }),
          makeTool("srv-alpha", "lookup", FP1, FP1, { operations: opsAll }),
          makeTool("srv-beta", "lookup", FP1, FP1, { operations: opsAll }),
        ],
      }),
      after: buildGrid({
        operation: "unload",
        members: [
          makeSkill("deploy-guide", V1, V1, { operations: opsAll }),
          makeTool("srv-alpha", "lookup", FP1, FP1, { operations: opsAll }),
          makeTool("srv-beta", "lookup", FP1, FP1, { operations: noUnload }),
        ],
      }),
    },
  };

  const { opChanges, warningsByOp, joined } = joinAndVerify(comparisons);
  assert.deepEqual(
    opChanges.operations.map((entry) => entry.operation),
    OPERATIONS,
  );

  // Total question count stays fixed across all four operations for every setting.
  for (const setting of SETTINGS) {
    let totalBefore = 0;
    let totalAfter = 0;
    for (const opEntry of opChanges.operations) {
      totalBefore += opEntry.comparison.bySetting[setting].questionsBefore;
      totalAfter += opEntry.comparison.bySetting[setting].questionsAfter;
    }
    assert.equal(
      totalAfter,
      totalBefore,
      `Total questions shifted for ${setting}: ${totalBefore} -> ${totalAfter}`,
    );
  }

  // On one-time, questions migrated from download -> load as the version change moved.
  assert.equal(
    joined.get("download").get(skillKey).get("one-time").cell.movement,
    "cleared",
  );
  assert.equal(
    joined.get("load").get(skillKey).get("one-time").cell.movement,
    "arose",
  );

  // On one-time-plus-updates, the soft warning migrated from download -> load
  // while total warnings across operations remained 1 -> 1.
  const dlUpdates =
    warningsByOp.get("download").bySetting["one-time-plus-updates"];
  const ldUpdates = warningsByOp.get("load").bySetting["one-time-plus-updates"];
  assert.equal(dlUpdates.counts["warning-ended"], 1);
  assert.equal(dlUpdates.counts["new-warning"], 0);
  assert.equal(dlUpdates.warningEnded[0].rowKey, skillKey);

  assert.equal(ldUpdates.counts["new-warning"], 1);
  assert.equal(ldUpdates.counts["warning-ended"], 0);
  assert.equal(ldUpdates.newWarning[0].rowKey, skillKey);

  // Non-versioned operations never carry soft warnings.
  for (const op of ["search", "unload"]) {
    const w = warningsByOp.get(op).bySetting["one-time-plus-updates"];
    assert.equal(w.counts["new-warning"], 0);
    assert.equal(w.counts["still-warning"], 0);
    assert.equal(w.counts["warning-ended"], 0);
    assert.equal(w.counts["replaced-by-question"], 0);
    assert.equal(w.counts["replaced-by-pause"], 0);
  }

  // Verify the rotated non-versioned movements landed on the expected row keys.
  assert.equal(
    joined.get("search").get(alphaKey).get("one-time").cell.movement,
    "cleared",
  );
  assert.equal(
    joined.get("search").get(betaKey).get("one-time").cell.movement,
    "arose",
  );
  assert.equal(
    joined.get("unload").get(skillKey).get("one-time").cell.movement,
    "cleared",
  );
  assert.equal(
    joined.get("unload").get(betaKey).get("one-time").cell.movement,
    "arose",
  );
});

test("distinguishes an update warning from a new question and a pause from both", () => {
  const stillWarnKey = `skill:${SKILL_REPO}\0keep-warn`;
  const newWarnKey = `skill:${SKILL_REPO}\0fresh-warn`;
  const questionKey = "tool:srv-alpha\0ask-me";
  const pauseKey = "tool:srv-beta\0stop-me";

  const before = buildGrid({
    operation: "load",
    members: [
      makeSkill("keep-warn", V2, V1),
      makeSkill("fresh-warn", V1, V1),
      makeTool("srv-alpha", "ask-me", FP2, FP1),
      makeTool("srv-beta", "stop-me", FP2, FP1),
    ],
  });
  const after = buildGrid({
    operation: "load",
    members: [
      makeSkill("keep-warn", V2, V1),
      makeSkill("fresh-warn", V2, V1),
      makeTool("srv-alpha", "ask-me", FP2, FP1, { scan: "disabled" }),
      makeTool("srv-beta", "stop-me", FP2, FP1, { scan: "failed" }),
    ],
  });

  const { warningsByOp, joined } = joinAndVerify({ load: { before, after } });
  const loadJoin = joined.get("load");

  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    const w = warningsByOp.get("load").bySetting[setting];
    assert.deepEqual(
      w.stillWarning.map((item) => item.rowKey),
      [stillWarnKey],
    );
    assert.deepEqual(
      w.newWarning.map((item) => item.rowKey),
      [newWarnKey],
    );
    assert.deepEqual(
      w.replacedByQuestion.map((item) => item.rowKey),
      [questionKey],
    );
    assert.deepEqual(
      w.replacedByPause.map((item) => item.rowKey),
      [pauseKey],
    );

    assert.equal(
      loadJoin.get(newWarnKey).get(setting).cell.questionAfter,
      false,
    );
    assert.equal(
      loadJoin.get(questionKey).get(setting).warning.afterOutcome,
      "approval-required",
    );
    assert.equal(
      loadJoin.get(questionKey).get(setting).cell.questionAfter,
      true,
    );
    assert.equal(
      loadJoin.get(pauseKey).get(setting).warning.afterOutcome,
      "paused",
    );
    assert.equal(loadJoin.get(pauseKey).get(setting).cell.questionAfter, true);
  }
});

test("enforces single-skill scope expectations from decisions.md", () => {
  const scopeId = `${SKILL_REPO}/solo-skill`;
  const skillKey = `skill:${SKILL_REPO}\0solo-skill`;

  const before = buildGrid({
    operation: "load",
    scope: "skill",
    scopeId,
    members: [makeSkill("solo-skill", V1, V1)],
  });
  const after = buildGrid({
    operation: "load",
    scope: "skill",
    scopeId,
    members: [makeSkill("solo-skill", V2, V1)],
  });

  const { joined } = joinAndVerify({ load: { before, after } });
  const row = joined.get("load").get(skillKey);

  // Single skill exposes one-time (asks on update) and one-time-plus-updates (soft warning).
  assert.equal(row.get("one-time").warning.afterOutcome, "approval-required");
  assert.equal(row.get("one-time").cell.movement, "arose");
  assert.equal(
    row.get("one-time-plus-updates").warning.afterOutcome,
    "soft-warning",
  );
  assert.equal(row.get("one-time-plus-updates").bucketKind, "new-warning");
  assert.equal(
    row.get("one-time-plus-updates").cell.movement,
    "remained-clear",
  );

  // never-ask is not an available setting for an individual skill per decisions.md.
  assert.equal(row.get("never-ask").warning.afterOutcome, "unverified");
  assert.equal(row.get("never-ask").bucketKind, "other-outcome");
  assert.equal(row.get("never-ask").cell.questionAfter, true);
});

test("keeps incomplete evidence, missing columns, and ambiguous identities unverified without mutating earlier results", () => {
  const baselineBefore = buildGrid({
    operation: "load",
    members: [makeSkill("steady", V1, V1)],
  });
  const baselineAfter = buildGrid({
    operation: "load",
    members: [makeSkill("steady", V2, V1)],
  });
  const baseline = joinAndVerify({
    load: { before: baselineBefore, after: baselineAfter },
  });
  const baselineSnapshot = JSON.stringify(baseline.opChanges);
  const baselineWarningsSnapshot = JSON.stringify(
    baseline.warningsByOp.get("load"),
  );

  const missingColKey = `skill:${SKILL_REPO}\0no-column`;
  const ambiguousScanKey = `skill:${SKILL_REPO}\0bad-scan`;
  const noObservedKey = "tool:srv-alpha\0missing-observed";

  const incompleteBefore = buildGrid({
    operation: "load",
    members: [
      makeSkill("no-column", V1, V1),
      makeSkill("bad-scan", V1, V1),
      makeTool("srv-alpha", "missing-observed", FP1, FP1, {
        omitObserved: true,
      }),
      makeTool("srv-dup", "lookup", FP1, FP1),
      makeTool("srv-dup", "lookup", FP2, FP1),
    ],
    omitSettings: ["one-time-plus-updates"],
  });
  const incompleteAfter = buildGrid({
    operation: "load",
    members: [
      makeSkill("no-column", V2, V1),
      makeSkill("bad-scan", V2, V1, { scan: "ambiguous" }),
      makeTool("srv-alpha", "missing-observed", FP2, FP1, {
        omitObserved: true,
      }),
      makeTool("srv-dup", "lookup", FP2, FP1),
    ],
  });

  const result = joinAndVerify({
    load: { before: incompleteBefore, after: incompleteAfter },
  });
  const loadJoin = result.joined.get("load");

  // Missing column stays unavailable / unknown, never clear.
  assert.equal(
    loadJoin.get(missingColKey).get("one-time-plus-updates").bucketKind,
    "unavailable",
  );
  assert.equal(
    loadJoin.get(missingColKey).get("one-time-plus-updates").cell.movement,
    "unknown",
  );

  // Ambiguous scan stays unverified in other-outcome, never allowed or warning.
  assert.equal(
    loadJoin.get(ambiguousScanKey).get("one-time").warning.afterOutcome,
    "unverified",
  );
  assert.equal(
    loadJoin.get(ambiguousScanKey).get("one-time").bucketKind,
    "other-outcome",
  );
  assert.equal(
    loadJoin.get(ambiguousScanKey).get("one-time").cell.questionAfter,
    true,
  );

  // Missing observed version under never-ask stays unverified, never clear.
  assert.equal(
    loadJoin.get(noObservedKey).get("never-ask").warning.afterOutcome,
    "unverified",
  );
  assert.equal(
    loadJoin.get(noObservedKey).get("never-ask").bucketKind,
    "other-outcome",
  );
  assert.equal(
    loadJoin.get(noObservedKey).get("never-ask").cell.questionAfter,
    true,
  );

  // Duplicate tool identity stays unresolved in both outputs.
  const opEntry = result.opChanges.operations[0];
  assert.equal(opEntry.unresolved.length, 1);
  assert.equal(opEntry.unresolved[0].reason, "ambiguous-identity");
  assert.equal(opEntry.unresolved[0].itemId, "srv-dup/lookup");
  assert.equal(result.warningsByOp.get("load").unresolved.length, 1);

  // Earlier results remain completely unchanged.
  assert.equal(JSON.stringify(baseline.opChanges), baselineSnapshot);
  assert.equal(
    JSON.stringify(baseline.warningsByOp.get("load")),
    baselineWarningsSnapshot,
  );
});
