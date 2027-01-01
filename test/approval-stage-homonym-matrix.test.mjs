import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";

const homonymId = "example-server/shared-action";
const unrelatedSkillId = "other-server/unrelated-item";
const unrelatedToolId = "other-server/shared-action";

const v1 = `sha256:${"1".repeat(64)}`;
const v2 = `sha256:${"2".repeat(64)}`;

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

function makeStage(kind, itemId, version, operation, factOverrides = {}) {
  const facts = {
    operation,
    scope: "belt",
    scopeId: "belt:homonym-matrix",
    setting: "one-time",
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
    ...factOverrides,
  };
  return deepFreeze({
    kind,
    itemId,
    version,
    facts,
    decision: decideApproval(facts),
  });
}

function makeEvidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:homonym-matrix",
    setting: "one-time",
    operations: ["download"],
    itemId: homonymId,
    approvedVersion: v1,
    ...overrides,
  };
}

function rowKey(row) {
  return JSON.stringify([row.kind, row.itemId, row.version]);
}

function indexByKey(rows) {
  const map = new Map();
  for (const row of rows) {
    const key = rowKey(row);
    assert.equal(map.has(key), false, `duplicate row key: ${key}`);
    map.set(key, row);
  }
  return map;
}

function assertMatchesDirectRules(rows, downloadItems, loadItems) {
  const downloadByKey = new Map(
    downloadItems.map((item) => [
      JSON.stringify([item.kind, item.itemId, item.version]),
      item,
    ]),
  );
  const loadByKey = new Map(
    loadItems.map((item) => [
      JSON.stringify([item.kind, item.itemId, item.version]),
      item,
    ]),
  );

  for (const row of rows) {
    const key = rowKey(row);
    const dl = downloadByKey.get(key);
    const ld = loadByKey.get(key);
    if (dl) {
      assert.deepEqual(row.download, decideApproval(dl.facts));
      assert.equal(row.downloadDecisionMatchesRule, true);
    } else {
      assert.equal(row.download, null);
      assert.equal(row.downloadCoverage, null);
      assert.equal(row.downloadDecisionMatchesRule, null);
    }
    if (ld) {
      const expected = decideApproval(ld.facts);
      assert.deepEqual(row.load, expected);
      assert.equal(row.loadDecisionMatchesRule, true);
      assert.equal(
        row.requiresHumanReviewAtLoad,
        expected.requiresHumanApproval,
      );
    } else {
      assert.equal(row.load, null);
      assert.equal(row.loadDecisionMatchesRule, null);
      assert.equal(row.requiresHumanReviewAtLoad, false);
    }
  }
}

test("keeps homonym skill and tool separate across forward order, reversed order, and single version change", () => {
  const skillDownload = makeStage("skill", homonymId, v1, "download", {
    evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
  });
  const toolDownload = makeStage("tool", homonymId, v1, "download", {
    evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
  });
  const unrelatedDownload = makeStage(
    "skill",
    unrelatedSkillId,
    v1,
    "download",
    {
      evidence: makeEvidence({
        operations: ["download"],
        itemId: unrelatedSkillId,
      }),
    },
  );
  const otherServerDownload = makeStage(
    "tool",
    unrelatedToolId,
    v1,
    "download",
    {
      evidence: makeEvidence({
        operations: ["download"],
        itemId: unrelatedToolId,
      }),
    },
  );

  const skillLoad = makeStage("skill", homonymId, v1, "load", {
    evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
  });
  const toolLoad = makeStage("tool", homonymId, v1, "load", {
    evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
  });
  const unrelatedLoad = makeStage("skill", unrelatedSkillId, v1, "load", {
    evidence: makeEvidence({ operations: ["load"], itemId: unrelatedSkillId }),
  });
  const loadOnlyOther = makeStage(
    "tool",
    "third-server/only-load",
    v1,
    "load",
    {
      evidence: makeEvidence({
        operations: ["load"],
        itemId: "third-server/only-load",
      }),
    },
  );

  // Pass 1: forward order
  const downloadPass1 = deepFreeze([
    skillDownload,
    toolDownload,
    unrelatedDownload,
    otherServerDownload,
  ]);
  const loadPass1 = deepFreeze([
    skillLoad,
    toolLoad,
    unrelatedLoad,
    loadOnlyOther,
  ]);
  const rows1 = compareApprovalDownloadLoadStages({
    download: downloadPass1,
    load: loadPass1,
  });

  assert.equal(Object.isFrozen(rows1), true);
  assert.equal(rows1.length, 5);
  assertMatchesDirectRules(rows1, downloadPass1, loadPass1);

  const byKey1 = indexByKey(rows1);
  assert.equal(
    byKey1.get(JSON.stringify(["skill", homonymId, v1])).match,
    "paired",
  );
  assert.equal(
    byKey1.get(JSON.stringify(["tool", homonymId, v1])).match,
    "paired",
  );
  assert.equal(
    byKey1.get(JSON.stringify(["skill", unrelatedSkillId, v1])).match,
    "paired",
  );
  assert.equal(
    byKey1.get(JSON.stringify(["tool", unrelatedToolId, v1])).match,
    "download-only",
  );
  assert.equal(
    byKey1.get(JSON.stringify(["tool", "third-server/only-load", v1])).match,
    "load-only",
  );

  // Pass 2: reversed stage order yields identical rows by key
  const downloadPass2 = deepFreeze([...downloadPass1].reverse());
  const loadPass2 = deepFreeze([...loadPass1].reverse());
  const rows2 = compareApprovalDownloadLoadStages({
    download: downloadPass2,
    load: loadPass2,
  });

  assert.equal(rows2.length, 5);
  assertMatchesDirectRules(rows2, downloadPass2, loadPass2);
  const byKey2 = indexByKey(rows2);
  for (const [key, row1] of byKey1) {
    assert.deepEqual(byKey2.get(key), row1);
  }

  // Pass 3: change only the homonym tool's load version to v2
  const toolLoadV2 = makeStage("tool", homonymId, v2, "load", {
    evidence: makeEvidence({
      operations: ["load"],
      itemId: homonymId,
      approvedVersion: v1,
    }),
  });
  const loadPass3 = deepFreeze([
    loadOnlyOther,
    unrelatedLoad,
    toolLoadV2,
    skillLoad,
  ]);
  const rows3 = compareApprovalDownloadLoadStages({
    download: downloadPass2,
    load: loadPass3,
  });

  assert.equal(rows3.length, 6);
  assertMatchesDirectRules(rows3, downloadPass2, loadPass3);
  const byKey3 = indexByKey(rows3);

  const skillRow = byKey3.get(JSON.stringify(["skill", homonymId, v1]));
  assert.equal(skillRow.match, "paired");
  assert.equal(skillRow.download.outcome, "allowed");
  assert.equal(skillRow.load.outcome, "allowed");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  const toolV1Row = byKey3.get(JSON.stringify(["tool", homonymId, v1]));
  assert.equal(toolV1Row.match, "download-only");
  assert.equal(toolV1Row.download.outcome, "allowed");
  assert.equal(toolV1Row.load, null);

  const toolV2Row = byKey3.get(JSON.stringify(["tool", homonymId, v2]));
  assert.equal(toolV2Row.match, "load-only");
  assert.equal(toolV2Row.download, null);
  assert.equal(toolV2Row.load.outcome, "approval-required");
  assert.equal(toolV2Row.requiresHumanReviewAtLoad, true);

  assert.equal(
    byKey3.get(JSON.stringify(["skill", unrelatedSkillId, v1])).match,
    "paired",
  );
  assert.equal(
    byKey3.get(JSON.stringify(["tool", unrelatedToolId, v1])).match,
    "download-only",
  );
});

test("missing evidence and missing load scan require review without cross-kind merging", () => {
  const download = [
    makeStage("skill", homonymId, v1, "download", {
      scan: "missing",
      evidence: undefined,
    }),
    makeStage("tool", homonymId, v1, "download", {
      scan: "missing",
      evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
    }),
  ];
  const load = [
    makeStage("skill", homonymId, v1, "load", {
      scan: "missing",
      evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
    }),
    makeStage("tool", homonymId, v1, "load", {
      scan: "passed",
      evidence: undefined,
    }),
  ];
  const rows = compareApprovalDownloadLoadStages({ download, load });
  assert.equal(rows.length, 2);
  assertMatchesDirectRules(rows, download, load);

  const byKey = indexByKey(rows);
  const skillRow = byKey.get(JSON.stringify(["skill", homonymId, v1]));
  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadCoverage, "not-covered");
  assert.equal(skillRow.load.outcome, "unverified");
  assert.equal(skillRow.requiresHumanReviewAtLoad, true);

  const toolRow = byKey.get(JSON.stringify(["tool", homonymId, v1]));
  assert.equal(toolRow.download.outcome, "allowed");
  assert.equal(toolRow.downloadCoverage, "explicit-operation");
  assert.equal(toolRow.load.outcome, "approval-required");
  assert.equal(toolRow.requiresHumanReviewAtLoad, true);
});

test("separate operations prevent evidence for one operation from covering another", () => {
  const download = [
    makeStage("skill", homonymId, v1, "download", {
      evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
    }),
    makeStage("tool", homonymId, v1, "download", {
      evidence: makeEvidence({
        operations: ["search", "unload"],
        itemId: homonymId,
      }),
    }),
  ];
  const load = [
    makeStage("skill", homonymId, v1, "load", {
      evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
    }),
    makeStage("tool", homonymId, v1, "load", {
      evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
    }),
  ];

  const rows = compareApprovalDownloadLoadStages({ download, load });
  assertMatchesDirectRules(rows, download, load);

  const byKey = indexByKey(rows);
  const skillRow = byKey.get(JSON.stringify(["skill", homonymId, v1]));
  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadCoverage, "not-covered");
  assert.equal(skillRow.load.outcome, "allowed");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  const toolRow = byKey.get(JSON.stringify(["tool", homonymId, v1]));
  assert.equal(toolRow.download.outcome, "approval-required");
  assert.equal(toolRow.downloadCoverage, "not-covered");
  assert.equal(toolRow.load.outcome, "approval-required");
  assert.equal(toolRow.requiresHumanReviewAtLoad, true);
});

test("one-time asks again on updates and new items across homonyms", () => {
  const download = [
    makeStage("skill", homonymId, v1, "download", {
      setting: "one-time",
      isNewItem: true,
      evidence: makeEvidence({
        setting: "one-time",
        operations: ["download"],
        itemId: homonymId,
        approvedVersion: v2,
      }),
    }),
  ];
  const load = [
    makeStage("skill", homonymId, v2, "load", {
      setting: "one-time",
      isNewItem: false,
      evidence: makeEvidence({
        setting: "one-time",
        operations: ["load"],
        itemId: homonymId,
        approvedVersion: v1,
      }),
    }),
    makeStage("tool", homonymId, v1, "load", {
      setting: "one-time",
      isNewItem: false,
      evidence: makeEvidence({
        setting: "one-time",
        operations: ["load"],
        itemId: homonymId,
        approvedVersion: v1,
      }),
    }),
  ];

  const rows = compareApprovalDownloadLoadStages({ download, load });
  assertMatchesDirectRules(rows, download, load);

  const byKey = indexByKey(rows);
  assert.equal(
    byKey.get(JSON.stringify(["skill", homonymId, v1])).download.outcome,
    "approval-required",
  );
  assert.equal(
    byKey.get(JSON.stringify(["skill", homonymId, v2])).load.outcome,
    "approval-required",
  );
  assert.equal(
    byKey.get(JSON.stringify(["tool", homonymId, v1])).load.outcome,
    "allowed",
  );
});

test("one-time-plus-updates warns on updated homonym only and asks on new item", () => {
  const download = [
    makeStage("skill", homonymId, v2, "download", {
      setting: "one-time-plus-updates",
      isNewItem: false,
      evidence: makeEvidence({
        setting: "one-time-plus-updates",
        operations: ["download"],
        itemId: homonymId,
        approvedVersion: v1,
      }),
    }),
    makeStage("tool", homonymId, v1, "download", {
      setting: "one-time-plus-updates",
      isNewItem: true,
      evidence: makeEvidence({
        setting: "one-time-plus-updates",
        operations: ["download"],
        itemId: unrelatedSkillId,
        approvedVersion: v1,
      }),
    }),
  ];
  const load = [
    makeStage("skill", homonymId, v2, "load", {
      setting: "one-time-plus-updates",
      isNewItem: false,
      evidence: makeEvidence({
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: homonymId,
        approvedVersion: v1,
      }),
    }),
    makeStage("tool", homonymId, v1, "load", {
      setting: "one-time-plus-updates",
      isNewItem: false,
      evidence: makeEvidence({
        setting: "one-time-plus-updates",
        operations: ["load"],
        itemId: homonymId,
        approvedVersion: v1,
      }),
    }),
  ];

  const rows = compareApprovalDownloadLoadStages({ download, load });
  assertMatchesDirectRules(rows, download, load);

  const byKey = indexByKey(rows);
  const skillRow = byKey.get(JSON.stringify(["skill", homonymId, v2]));
  assert.equal(skillRow.match, "paired");
  assert.equal(skillRow.download.outcome, "soft-warning");
  assert.equal(skillRow.load.outcome, "soft-warning");
  assert.equal(skillRow.requiresHumanReviewAtLoad, false);

  const toolRow = byKey.get(JSON.stringify(["tool", homonymId, v1]));
  assert.equal(toolRow.match, "paired");
  assert.equal(toolRow.download.outcome, "approval-required");
  assert.equal(toolRow.load.outcome, "allowed");
  assert.equal(toolRow.requiresHumanReviewAtLoad, false);
});

test("never-ask across broader scopes handles inclusion, new items, observed updates, and failed scans", () => {
  const broaderScopes = [
    ["belt", "belt:example"],
    ["provider", "provider:example"],
    ["source", "source:github.com/example/repo"],
    ["organization", "org:example"],
  ];

  for (const [scope, scopeId] of broaderScopes) {
    const scopeEvidence = {
      valid: true,
      scope,
      scopeId,
      setting: "never-ask",
      operations: ["load"],
      observedVersions: [{ itemId: homonymId, version: v1 }],
    };
    const explicitEvidence = {
      ...scopeEvidence,
      operations: ["download", "load"],
    };

    const download = [
      makeStage("skill", homonymId, v2, "download", {
        scope,
        scopeId,
        setting: "never-ask",
        evidence: scopeEvidence,
      }),
      makeStage("tool", homonymId, v1, "download", {
        scope,
        scopeId,
        setting: "never-ask",
        isNewItem: true,
        evidence: explicitEvidence,
      }),
    ];
    const load = [
      makeStage("skill", homonymId, v2, "load", {
        scope,
        scopeId,
        setting: "never-ask",
        evidence: scopeEvidence,
      }),
      makeStage("tool", homonymId, v1, "load", {
        scope,
        scopeId,
        setting: "never-ask",
        isNewItem: true,
        evidence: explicitEvidence,
      }),
      makeStage("skill", unrelatedSkillId, v1, "load", {
        scope,
        scopeId,
        setting: "never-ask",
        scan: "failed",
        evidence: scopeEvidence,
      }),
    ];

    const rows = compareApprovalDownloadLoadStages({ download, load });
    assertMatchesDirectRules(rows, download, load);

    const byKey = indexByKey(rows);
    const skillRow = byKey.get(JSON.stringify(["skill", homonymId, v2]));
    assert.equal(skillRow.download.outcome, "soft-warning", scope);
    assert.equal(
      skillRow.downloadCoverage,
      "never-ask-download-inclusion",
      scope,
    );
    assert.equal(skillRow.load.outcome, "soft-warning", scope);
    assert.equal(skillRow.requiresHumanReviewAtLoad, false, scope);

    const toolRow = byKey.get(JSON.stringify(["tool", homonymId, v1]));
    assert.equal(toolRow.download.outcome, "allowed", scope);
    assert.equal(toolRow.downloadCoverage, "explicit-operation", scope);
    assert.equal(toolRow.load.outcome, "allowed", scope);

    const failedRow = byKey.get(
      JSON.stringify(["skill", unrelatedSkillId, v1]),
    );
    assert.equal(failedRow.load.outcome, "paused", scope);
    assert.equal(failedRow.requiresHumanReviewAtLoad, true, scope);
  }
});

test("unverified facts still require human review across homonym rows", () => {
  const cases = [
    {
      label: "never-ask on individual skill scope",
      kind: "skill",
      operation: "load",
      overrides: {
        scope: "skill",
        scopeId: homonymId,
        setting: "never-ask",
        evidence: {
          valid: true,
          scope: "skill",
          scopeId: homonymId,
          setting: "never-ask",
          operations: ["load"],
        },
      },
    },
    {
      label: "ambiguous scan at download",
      kind: "tool",
      operation: "download",
      overrides: {
        scan: "ambiguous",
        evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
      },
    },
    {
      label: "invalid scan at load",
      kind: "tool",
      operation: "load",
      overrides: {
        scan: "invalid",
        evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
      },
    },
    {
      label: "blank current version",
      kind: "skill",
      operation: "load",
      version: "   ",
      overrides: {
        evidence: makeEvidence({ operations: ["load"], itemId: homonymId }),
      },
    },
    {
      label: "ambiguous observed versions under never-ask",
      kind: "skill",
      operation: "load",
      overrides: {
        setting: "never-ask",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:homonym-matrix",
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [
            { itemId: homonymId, version: v1 },
            { itemId: homonymId, version: v2 },
          ],
        },
      },
    },
  ];

  for (const entry of cases) {
    const version = entry.version ?? v1;
    const item = makeStage(
      entry.kind,
      homonymId,
      version,
      entry.operation,
      entry.overrides,
    );
    const download = entry.operation === "download" ? [item] : [];
    const load = entry.operation === "load" ? [item] : [];
    const [row] = compareApprovalDownloadLoadStages({ download, load });
    const result = entry.operation === "download" ? row.download : row.load;

    assert.equal(result.outcome, "unverified", entry.label);
    assert.equal(result.requiresHumanApproval, true, entry.label);
    assert.deepEqual(result, decideApproval(item.facts), entry.label);
    if (entry.operation === "load") {
      assert.equal(row.requiresHumanReviewAtLoad, true, entry.label);
      assert.equal(row.loadDecisionMatchesRule, true, entry.label);
    } else {
      assert.equal(row.downloadDecisionMatchesRule, true, entry.label);
    }
  }
});

test("flags tampered decision only on the disagreeing homonym row", () => {
  const skillDownload = makeStage("skill", homonymId, v1, "download", {
    evidence: undefined,
  });
  const tamperedSkill = deepFreeze({
    ...skillDownload,
    decision: {
      outcome: "allowed",
      reason: "tampered",
      requiresHumanApproval: false,
    },
  });
  const honestTool = makeStage("tool", homonymId, v1, "download", {
    evidence: makeEvidence({ operations: ["download"], itemId: homonymId }),
  });

  const rows = compareApprovalDownloadLoadStages({
    download: [tamperedSkill, honestTool],
    load: [],
  });
  const byKey = indexByKey(rows);

  const skillRow = byKey.get(JSON.stringify(["skill", homonymId, v1]));
  assert.equal(skillRow.download.outcome, "approval-required");
  assert.equal(skillRow.downloadDecisionMatchesRule, false);

  const toolRow = byKey.get(JSON.stringify(["tool", homonymId, v1]));
  assert.equal(toolRow.download.outcome, "allowed");
  assert.equal(toolRow.downloadDecisionMatchesRule, true);
});
