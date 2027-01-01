import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { compareApprovalRevisionQuestions } from "../packages/core/src/approval-revision-question-diff.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";

const SETTINGS = APPROVAL_TRANSITION_SETTINGS;
const STAGE_OPS = Object.freeze(["download", "load"]);
const SCOPE_ID = "belt:stage-revision-reconcile";

const V1 = "1111111111111111111111111111111111111111";
const V2 = "2222222222222222222222222222222222222222";
const FP1 = `sha256:${"a".repeat(64)}`;
const FP2 = `sha256:${"b".repeat(64)}`;
const FP_NEW = `sha256:${"c".repeat(64)}`;
const FP_REM = `sha256:${"d".repeat(64)}`;

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function memberItemId(member) {
  return member.kind === "skill"
    ? `${member.repo}/${member.path}`
    : `${member.server}/${member.name}`;
}

function memberRowKey(member) {
  return member.kind === "skill"
    ? `skill:${member.repo}\0${member.path}`
    : `tool:${member.server}\0${member.name}`;
}

/**
 * Build per-setting evidence for a member at a specific operation from one
 * synthetic fact record. Never copies evidence between operations or settings.
 */
function buildEvidenceForOperation(member, setting, operation) {
  const opSpec = member.ops?.[operation];
  if (opSpec?.omitEvidence) return undefined;
  const spec =
    opSpec?.evidenceBySetting?.[setting] ?? member.evidenceBySetting?.[setting];
  if (spec === null) return undefined;
  const operations = opSpec?.operationsBySetting?.[setting] ??
    spec?.operations ?? ["download", "load"];
  const itemId = memberItemId(member);
  const approvedVersion =
    spec && Object.hasOwn(spec, "approvedVersion")
      ? spec.approvedVersion
      : member.approvedVersion;
  const valid = spec?.valid ?? true;

  if (setting === "never-ask") {
    const includeObserved =
      approvedVersion !== undefined && !member.omitObserved;
    return deepFreeze({
      valid,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      operations: [...operations],
      ...(includeObserved
        ? { observedVersions: [{ itemId, version: approvedVersion }] }
        : {}),
    });
  }

  return deepFreeze({
    valid,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [...operations],
    itemId,
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
  });
}

function buildStageItem(member, setting, operation) {
  const opSpec = member.ops?.[operation];
  if (opSpec?.absent) return null;
  const itemId = memberItemId(member);
  const version = member.version;
  const scan =
    opSpec && Object.hasOwn(opSpec, "scan")
      ? opSpec.scan
      : operation === "download"
        ? "missing"
        : "passed";
  const isNewItem = member.isNewItem ?? false;
  const evidence = buildEvidenceForOperation(member, setting, operation);

  const facts = deepFreeze({
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operation,
    itemId,
    currentVersion: version,
    isNewItem,
    ...(scan === undefined ? {} : { scan }),
    ...(evidence === undefined ? {} : { evidence }),
  });
  return deepFreeze({
    kind: member.kind,
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  });
}

/**
 * Derive compareApprovalDownloadLoadStages lists for one revision and setting
 * directly from the shared synthetic fact table.
 */
function deriveStageLists(members, setting) {
  const download = [];
  const load = [];
  for (const member of members) {
    const downloadItem = buildStageItem(member, setting, "download");
    const loadItem = buildStageItem(member, setting, "load");
    if (downloadItem !== null) download.push(downloadItem);
    if (loadItem !== null) load.push(loadItem);
  }
  return deepFreeze({ download, load });
}

/**
 * Derive a compareApprovalVersionTransitions grid for one revision and operation
 * directly from the shared synthetic fact table.
 */
function deriveVersionGrid(members, operation, options = {}) {
  const omitSettings = new Set(options.omitSettings ?? []);
  const columns = {};
  for (const setting of SETTINGS) {
    if (omitSettings.has(setting)) continue;
    const skillFacts = [];
    const toolFacts = [];
    const observedVersions = [];

    for (const member of members) {
      const opSpec = member.ops?.[operation];
      if (opSpec?.omitFact) continue;
      const scan =
        opSpec && Object.hasOwn(opSpec, "scan")
          ? opSpec.scan
          : operation === "download"
            ? "missing"
            : "passed";
      const isNewItem = member.isNewItem ?? false;
      const evidence = buildEvidenceForOperation(member, setting, operation);
      const itemId = memberItemId(member);

      if (
        setting === "never-ask" &&
        member.approvedVersion !== undefined &&
        !member.omitObserved
      ) {
        observedVersions.push({ itemId, version: member.approvedVersion });
      }

      if (member.kind === "skill") {
        skillFacts.push({
          repo: member.repo,
          path: member.path,
          commit: member.version,
          isNewItem,
          ...(scan === undefined ? {} : { scan }),
          ...(opSpec?.omitEvidence
            ? { evidence: undefined }
            : evidence === undefined
              ? {}
              : { evidence }),
        });
      } else {
        toolFacts.push({
          server: member.server,
          name: member.name,
          fingerprint: member.version,
          isNewItem,
          ...(scan === undefined ? {} : { scan }),
          ...(opSpec?.omitEvidence
            ? { evidence: undefined }
            : evidence === undefined
              ? {}
              : { evidence }),
        });
      }
    }

    const colOps = options.columnOperationsBySetting?.[setting] ?? [
      "download",
      "load",
    ];
    columns[setting] = {
      evidence: {
        valid: true,
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        operations: [...colOps],
        ...(setting === "never-ask" ? { observedVersions } : {}),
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
      scope: "belt",
      scopeId: SCOPE_ID,
      columns,
    }),
  );
}

function classifyQuestionScope(downloadTransition, loadTransition) {
  const dlChanged =
    downloadTransition === "appeared" || downloadTransition === "disappeared";
  const ldChanged =
    loadTransition === "appeared" || loadTransition === "disappeared";
  if (dlChanged && ldChanged) return "both";
  if (dlChanged) return "download";
  if (ldChanged) return "load";
  return "neither";
}

function indexStageRowsByMember(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = `${row.kind}:${row.itemId}`;
    const list = map.get(key) ?? [];
    list.push(row);
    map.set(key, list);
  }
  return map;
}

function assertDecisionEqual(actual, expected, label) {
  assert.deepEqual(
    {
      outcome: actual.outcome,
      reason: actual.reason,
      requiresHumanApproval: actual.requiresHumanApproval,
    },
    {
      outcome: expected.outcome,
      reason: expected.reason,
      requiresHumanApproval: expected.requiresHumanApproval,
    },
    label,
  );
}

function buildRevisionPairTable() {
  const before = [
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/stable-evidence-shift",
      name: "stable-evidence-shift",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: {
          scan: "missing",
          operationsBySetting: {
            "one-time": ["download", "load"],
            "one-time-plus-updates": ["download", "load"],
            "never-ask": ["download", "load"],
          },
        },
        load: {
          scan: "passed",
          operationsBySetting: {
            "one-time": ["download", "load"],
            "one-time-plus-updates": ["download", "load"],
            "never-ask": ["download", "load"],
          },
        },
      },
    },
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/load-only-evidence-loss",
      name: "load-only-evidence-loss",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/updated-skill",
      name: "updated-skill",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "removed_tool",
      version: FP_REM,
      approvedVersion: undefined,
      isNewItem: true,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "kept_tool",
      version: FP1,
      approvedVersion: FP1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
  ];

  const after = [
    {
      // Unchanged skill whose evidence loses explicit "download" op.
      // Under one-time and one-time-plus-updates this opens a download-only question.
      // Under never-ask, load still covers download via never-ask-download-inclusion.
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/stable-evidence-shift",
      name: "stable-evidence-shift",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: {
          scan: "missing",
          operationsBySetting: {
            "one-time": ["load"],
            "one-time-plus-updates": ["load"],
            "never-ask": ["load"],
          },
        },
        load: {
          scan: "passed",
          operationsBySetting: {
            "one-time": ["load"],
            "one-time-plus-updates": ["load"],
            "never-ask": ["load"],
          },
        },
      },
    },
    {
      // Unchanged skill whose evidence drops "load" while keeping "download".
      // This opens a load-only question under every setting.
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/load-only-evidence-loss",
      name: "load-only-evidence-loss",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: {
          scan: "missing",
          operationsBySetting: {
            "one-time": ["download"],
            "one-time-plus-updates": ["download"],
            "never-ask": ["download"],
          },
        },
        load: {
          scan: "passed",
          operationsBySetting: {
            "one-time": ["download"],
            "one-time-plus-updates": ["download"],
            "never-ask": ["download"],
          },
        },
      },
    },
    {
      // Updated skill (V1 -> V2, approved stays V1):
      // - one-time: approval-required at both download and load
      // - one-time-plus-updates / never-ask: soft-warning at both (no question)
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/updated-skill",
      name: "updated-skill",
      version: V2,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      // Newly named tool (absent in before):
      // - one-time / one-time-plus-updates: approval-required at both
      // - never-ask: allowed at both via scope grant
      kind: "tool",
      server: "example-tools",
      name: "added_tool",
      version: FP_NEW,
      approvedVersion: undefined,
      isNewItem: true,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "kept_tool",
      version: FP1,
      approvedVersion: FP1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
  ];

  return deepFreeze({ before, after });
}

test("reconciles stage lists and revision question diffs by operation and full member identity", () => {
  const { before, after } = buildRevisionPairTable();

  const beforeGrids = {
    download: deriveVersionGrid(before, "download"),
    load: deriveVersionGrid(before, "load"),
  };
  const afterGrids = {
    download: deriveVersionGrid(after, "download"),
    load: deriveVersionGrid(after, "load"),
  };
  const diffs = {
    download: compareApprovalRevisionQuestions({
      before: beforeGrids.download,
      after: afterGrids.download,
    }),
    load: compareApprovalRevisionQuestions({
      before: beforeGrids.load,
      after: afterGrids.load,
    }),
  };

  assert.equal(Object.isFrozen(diffs.download), true);
  assert.equal(Object.isFrozen(diffs.load), true);
  assert.equal(diffs.download.operation, "download");
  assert.equal(diffs.load.operation, "load");

  const stageBySetting = {};
  for (const setting of SETTINGS) {
    const beforeStages = compareApprovalDownloadLoadStages(
      deriveStageLists(before, setting),
    );
    const afterStages = compareApprovalDownloadLoadStages(
      deriveStageLists(after, setting),
    );
    assert.equal(Object.isFrozen(beforeStages), true);
    assert.equal(Object.isFrozen(afterStages), true);
    stageBySetting[setting] = {
      before: beforeStages,
      after: afterStages,
      beforeByMember: indexStageRowsByMember(beforeStages),
      afterByMember: indexStageRowsByMember(afterStages),
    };
  }

  // Reconcile every member and setting across both operations.
  const dlRows = new Map(diffs.download.rows.map((row) => [row.rowKey, row]));
  const ldRows = new Map(diffs.load.rows.map((row) => [row.rowKey, row]));
  assert.deepEqual([...dlRows.keys()], [...ldRows.keys()]);

  for (const rowKey of dlRows.keys()) {
    const dlRow = dlRows.get(rowKey);
    const ldRow = ldRows.get(rowKey);
    assert.equal(dlRow.itemId, ldRow.itemId);
    assert.equal(dlRow.kind, ldRow.kind);
    assert.equal(dlRow.membershipChange, ldRow.membershipChange);
    const memberKey = `${dlRow.kind}:${dlRow.itemId}`;

    for (const setting of SETTINGS) {
      const stages = stageBySetting[setting];
      const beforeStageRow = stages.beforeByMember.get(memberKey)?.[0] ?? null;
      const afterStageRow = stages.afterByMember.get(memberKey)?.[0] ?? null;

      for (const [op, row] of [
        ["download", dlRow],
        ["load", ldRow],
      ]) {
        const cell = row.settings[setting];
        if (beforeStageRow !== null) {
          assert.equal(beforeStageRow.downloadDecisionMatchesRule, true);
          assert.equal(beforeStageRow.loadDecisionMatchesRule, true);
          assert.equal(
            cell.questionBefore,
            beforeStageRow[op].requiresHumanApproval,
            `${memberKey} ${op} ${setting} before`,
          );
          assert.equal(cell.beforeOutcome, beforeStageRow[op].outcome);
          assert.equal(cell.beforeReason, beforeStageRow[op].reason);
        } else {
          assert.equal(cell.questionBefore, null);
        }
        if (afterStageRow !== null) {
          assert.equal(afterStageRow.downloadDecisionMatchesRule, true);
          assert.equal(afterStageRow.loadDecisionMatchesRule, true);
          assert.equal(
            cell.questionAfter,
            afterStageRow[op].requiresHumanApproval,
            `${memberKey} ${op} ${setting} after`,
          );
          assert.equal(cell.afterOutcome, afterStageRow[op].outcome);
          assert.equal(cell.afterReason, afterStageRow[op].reason);
        } else {
          assert.equal(cell.questionAfter, null);
        }
      }
    }
  }

  // Classify each changed question as download, load, both, or neither.
  const scopeOf = (rowKey, setting) =>
    classifyQuestionScope(
      dlRows.get(rowKey).settings[setting].transition,
      ldRows.get(rowKey).settings[setting].transition,
    );

  // 1. Unchanged skill with changed evidence (drops download op):
  //    download-only question under one-time and one-time-plus-updates;
  //    covered via never-ask-download-inclusion under never-ask.
  const evidenceShiftKey =
    "skill:github.com/example/skills\0skills/stable-evidence-shift";
  assert.equal(dlRows.get(evidenceShiftKey).evidenceChanged, true);
  assert.equal(dlRows.get(evidenceShiftKey).versionChanged, false);
  assert.equal(scopeOf(evidenceShiftKey, "one-time"), "download");
  assert.equal(scopeOf(evidenceShiftKey, "one-time-plus-updates"), "download");
  assert.equal(scopeOf(evidenceShiftKey, "never-ask"), "neither");
  assert.equal(
    stageBySetting["one-time"].afterByMember.get(
      "skill:github.com/example/skills/skills/stable-evidence-shift",
    )[0].downloadCoverage,
    "not-covered",
  );
  assert.equal(
    stageBySetting["never-ask"].afterByMember.get(
      "skill:github.com/example/skills/skills/stable-evidence-shift",
    )[0].downloadCoverage,
    "never-ask-download-inclusion",
  );

  // 2. Unchanged skill with changed evidence (drops load op):
  //    load-only question under every setting.
  const loadLossKey =
    "skill:github.com/example/skills\0skills/load-only-evidence-loss";
  assert.equal(ldRows.get(loadLossKey).evidenceChanged, true);
  assert.equal(ldRows.get(loadLossKey).versionChanged, false);
  for (const setting of SETTINGS) {
    assert.equal(scopeOf(loadLossKey, setting), "load", setting);
  }

  // 3. Updated skill (V1 -> V2):
  //    both download and load ask again under one-time;
  //    soft-warning (no question) under one-time-plus-updates and never-ask.
  const updatedKey = "skill:github.com/example/skills\0skills/updated-skill";
  assert.equal(dlRows.get(updatedKey).membershipChange, "version-changed");
  assert.equal(scopeOf(updatedKey, "one-time"), "both");
  assert.equal(scopeOf(updatedKey, "one-time-plus-updates"), "neither");
  assert.equal(scopeOf(updatedKey, "never-ask"), "neither");
  for (const setting of ["one-time-plus-updates", "never-ask"]) {
    assert.equal(
      dlRows.get(updatedKey).settings[setting].afterOutcome,
      "soft-warning",
    );
    assert.equal(
      ldRows.get(updatedKey).settings[setting].afterOutcome,
      "soft-warning",
    );
    assert.equal(dlRows.get(updatedKey).settings[setting].outcomeChanged, true);
    assert.equal(ldRows.get(updatedKey).settings[setting].outcomeChanged, true);
  }

  // 4. Newly named tool:
  //    both stages ask under one-time and one-time-plus-updates;
  //    allowed under never-ask scope grant.
  const addedToolKey = "tool:example-tools\0added_tool";
  assert.equal(dlRows.get(addedToolKey).membershipChange, "added");
  assert.equal(scopeOf(addedToolKey, "one-time"), "both");
  assert.equal(scopeOf(addedToolKey, "one-time-plus-updates"), "both");
  assert.equal(scopeOf(addedToolKey, "never-ask"), "neither");

  // 5. Removed member:
  //    disappeared at both stages under one-time and one-time-plus-updates;
  //    stayed-clear under never-ask (it was allowed before removal).
  const removedToolKey = "tool:example-tools\0removed_tool";
  assert.equal(dlRows.get(removedToolKey).membershipChange, "removed");
  assert.equal(dlRows.get(removedToolKey).afterVersion, null);
  assert.equal(
    dlRows.get(removedToolKey).settings["one-time"].transition,
    "disappeared",
  );
  assert.equal(
    ldRows.get(removedToolKey).settings["one-time"].transition,
    "disappeared",
  );
  assert.equal(
    dlRows.get(removedToolKey).settings["never-ask"].transition,
    "stayed-clear",
  );
  assert.equal(
    ldRows.get(removedToolKey).settings["never-ask"].transition,
    "stayed-clear",
  );
  assert.equal(scopeOf(removedToolKey, "one-time"), "both");
  assert.equal(scopeOf(removedToolKey, "one-time-plus-updates"), "both");
  assert.equal(scopeOf(removedToolKey, "never-ask"), "neither");
});

test("distinguishes an absent stage from an answered question", () => {
  const onlyDownload = deepFreeze([
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/only-download",
      name: "only-download",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { absent: true },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "only_load",
      version: FP1,
      approvedVersion: FP1,
      isNewItem: false,
      ops: {
        download: { absent: true },
        load: { scan: "passed" },
      },
    },
  ]);

  const stageRows = compareApprovalDownloadLoadStages(
    deriveStageLists(onlyDownload, "one-time"),
  );
  assert.equal(stageRows.length, 2);

  const dlOnlyRow = stageRows.find(
    (row) => row.itemId === "github.com/example/skills/skills/only-download",
  );
  assert.equal(dlOnlyRow.match, "download-only");
  assert.equal(dlOnlyRow.download.outcome, "allowed");
  assert.equal(dlOnlyRow.load, null);
  assert.equal(dlOnlyRow.loadDecisionMatchesRule, null);
  assert.equal(dlOnlyRow.requiresHumanReviewAtLoad, false);

  const ldOnlyRow = stageRows.find(
    (row) => row.itemId === "example-tools/only_load",
  );
  assert.equal(ldOnlyRow.match, "load-only");
  assert.equal(ldOnlyRow.download, null);
  assert.equal(ldOnlyRow.downloadCoverage, null);
  assert.equal(ldOnlyRow.downloadDecisionMatchesRule, null);
  assert.equal(ldOnlyRow.load.outcome, "allowed");

  // Version grid with an omitted setting column stays unavailable (null),
  // never reported as stayed-clear / answered false.
  const beforeGrid = deriveVersionGrid(onlyDownload, "load", {
    omitSettings: ["one-time-plus-updates"],
  });
  const afterGrid = deriveVersionGrid(onlyDownload, "load");
  const diff = compareApprovalRevisionQuestions({
    before: beforeGrid,
    after: afterGrid,
  });

  const colSummary = diff.bySetting["one-time-plus-updates"];
  assert.equal(colSummary.availableInBefore, false);
  assert.equal(colSummary.availableInAfter, true);
  assert.equal(colSummary.questionsBefore, null);
  assert.equal(colSummary.netQuestionChange, null);
  assert.equal(diff.summary.anyUnavailable, true);
  for (const row of diff.rows) {
    const cell = row.settings["one-time-plus-updates"];
    assert.equal(cell.transition, "unavailable");
    assert.equal(cell.cause, "column-unavailable");
    assert.equal(cell.questionBefore, null);
    assert.equal(cell.questionAfter, false);
  }
});

test("incomplete or failed evidence never implies permission in either view", () => {
  const incompleteMembers = deepFreeze([
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/missing-scan",
      name: "missing-scan",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: undefined },
        load: { scan: undefined },
      },
    },
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/failed-scan",
      name: "failed-scan",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: {
        download: { scan: "failed" },
        load: { scan: "failed" },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "missing_approved_version",
      version: FP1,
      approvedVersion: undefined,
      isNewItem: false,
      ops: {
        download: { scan: "missing" },
        load: { scan: "passed" },
      },
    },
    {
      kind: "tool",
      server: "example-tools",
      name: "no_evidence",
      version: FP2,
      approvedVersion: FP2,
      isNewItem: false,
      ops: {
        download: { scan: "missing", omitEvidence: true },
        load: { scan: "passed", omitEvidence: true },
      },
    },
  ]);

  const expectedLoadOutcome = {
    "github.com/example/skills/skills/missing-scan": "unverified",
    "github.com/example/skills/skills/failed-scan": "paused",
    "example-tools/missing_approved_version": "unverified",
    "example-tools/no_evidence": "approval-required",
  };

  for (const op of STAGE_OPS) {
    const grid = deriveVersionGrid(incompleteMembers, op);
    for (const setting of SETTINGS) {
      const stages = compareApprovalDownloadLoadStages(
        deriveStageLists(incompleteMembers, setting),
      );
      for (const member of incompleteMembers) {
        const itemId = memberItemId(member);
        const rowKey = memberRowKey(member);
        const stageRow = stages.find((row) => row.itemId === itemId);
        const gridRow = grid.rows.find((row) => row.rowKey === rowKey);
        const stageDecision = stageRow[op];
        const gridCell = gridRow.cells[setting];

        if (itemId === "github.com/example/skills/skills/missing-scan") {
          // decideMixedBelt rejects an omitted skill scan before calling decideApproval,
          // so both report unverified/requiresHumanApproval: true with slightly different text.
          assert.equal(stageDecision.outcome, gridCell.outcome);
          assert.equal(
            stageDecision.requiresHumanApproval,
            gridCell.requiresHumanApproval,
          );
          assert.equal(gridCell.outcome, "unverified");
        } else {
          assertDecisionEqual(
            stageDecision,
            gridCell,
            `${itemId} ${op} ${setting}`,
          );
        }
        assert.equal(stageDecision.requiresHumanApproval, true);
        assert.notEqual(stageDecision.outcome, "allowed");
        if (op === "load") {
          assert.equal(
            stageDecision.outcome,
            expectedLoadOutcome[itemId],
            `${itemId} load ${setting}`,
          );
        } else if (itemId === "github.com/example/skills/skills/failed-scan") {
          assert.equal(stageDecision.outcome, "paused");
        }
      }
    }
  }
});

test("version change between download and load stays unpaired in stage comparison", () => {
  const downloadMembers = deepFreeze([
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/mid-flight-update",
      name: "mid-flight-update",
      version: V1,
      approvedVersion: V1,
      isNewItem: false,
      ops: { download: { scan: "missing" }, load: { absent: true } },
    },
  ]);
  const loadMembers = deepFreeze([
    {
      kind: "skill",
      repo: "github.com/example/skills",
      path: "skills/mid-flight-update",
      name: "mid-flight-update",
      version: V2,
      approvedVersion: V1,
      isNewItem: false,
      ops: { download: { absent: true }, load: { scan: "passed" } },
    },
  ]);

  const stageRows = compareApprovalDownloadLoadStages({
    download: deriveStageLists(downloadMembers, "one-time").download,
    load: deriveStageLists(loadMembers, "one-time").load,
  });
  assert.deepEqual(
    stageRows.map((row) => [row.itemId, row.version, row.match]),
    [
      [
        "github.com/example/skills/skills/mid-flight-update",
        V1,
        "download-only",
      ],
      ["github.com/example/skills/skills/mid-flight-update", V2, "load-only"],
    ],
  );
  assert.equal(stageRows[0].download.outcome, "allowed");
  assert.equal(stageRows[0].load, null);
  assert.equal(stageRows[1].download, null);
  assert.equal(stageRows[1].load.outcome, "approval-required");

  // Meanwhile revision question diff compares the same member across V1 -> V2.
  const diff = compareApprovalRevisionQuestions({
    before: deriveVersionGrid(downloadMembers, "load"),
    after: deriveVersionGrid(loadMembers, "load"),
  });
  assert.equal(diff.rows.length, 1);
  assert.equal(diff.rows[0].membershipChange, "version-changed");
  assert.equal(diff.rows[0].settings["one-time"].transition, "appeared");
  assert.equal(
    diff.rows[0].settings["one-time-plus-updates"].afterOutcome,
    "soft-warning",
  );
  assert.equal(diff.rows[0].settings["never-ask"].afterOutcome, "soft-warning");
});
