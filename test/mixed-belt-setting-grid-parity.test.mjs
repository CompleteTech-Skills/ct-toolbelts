import assert from "node:assert/strict";
import test from "node:test";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SCOPE = "belt";
const SCOPE_ID = "belt:mixed-parity";
const SHARED_REPO = "github.com/example-org/shared-skills";

const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const PATH_GAMMA = "skills/gamma";

const ITEM_ALPHA = `${SHARED_REPO}/${PATH_ALPHA}`;
const ITEM_BETA = `${SHARED_REPO}/${PATH_BETA}`;
const ITEM_GAMMA = `${SHARED_REPO}/${PATH_GAMMA}`;

const SERVER_ONE = "server-one";
const SERVER_TWO = "server-two";
const TOOL_NAME = "inspect";

const ITEM_TOOL_ONE = `${SERVER_ONE}/${TOOL_NAME}`;
const ITEM_TOOL_TWO = `${SERVER_TWO}/${TOOL_NAME}`;

const COMMIT_ALPHA_R1 = "a1".repeat(20);
const COMMIT_ALPHA_R2 = "a2".repeat(20);
const COMMIT_BETA_R1 = "b1".repeat(20);
const COMMIT_GAMMA_R2 = "c2".repeat(20);

const FP_ONE_R1 = `sha256:${"1".repeat(64)}`;
const FP_ONE_R2 = `sha256:${"2".repeat(64)}`;
const FP_TWO_R1 = `sha256:${"3".repeat(64)}`;

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];

const R1_OBSERVED = [
  { itemId: ITEM_ALPHA, version: COMMIT_ALPHA_R1 },
  { itemId: ITEM_BETA, version: COMMIT_BETA_R1 },
  { itemId: ITEM_TOOL_ONE, version: FP_ONE_R1 },
  { itemId: ITEM_TOOL_TWO, version: FP_TWO_R1 },
];

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Reflect.ownKeys(value)) {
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
  scope = SCOPE,
  scopeId = SCOPE_ID,
  valid = true,
}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting,
    operations: [...operations],
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined
      ? {}
      : { observedVersions: observedVersions.map((entry) => ({ ...entry })) }),
  });
}

function opId(revisionId, operation, itemId) {
  return `${revisionId}::${operation}::${itemId}`;
}

function makeR1Belt() {
  return {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: SHARED_REPO,
        path: PATH_ALPHA,
        commit: COMMIT_ALPHA_R1,
      },
      {
        kind: "skill",
        name: "beta",
        repo: SHARED_REPO,
        path: PATH_BETA,
        commit: COMMIT_BETA_R1,
      },
      {
        kind: "tool",
        server: SERVER_ONE,
        package: "npm:@example-org/server-one@1.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_ONE_R1 }],
      },
      {
        kind: "tool",
        server: SERVER_TWO,
        package: "npm:@example-org/server-two@1.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_TWO_R1 }],
      },
    ],
  };
}

function makeR2Belt() {
  return {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: SHARED_REPO,
        path: PATH_ALPHA,
        commit: COMMIT_ALPHA_R2,
      },
      {
        kind: "skill",
        name: "beta",
        repo: SHARED_REPO,
        path: PATH_BETA,
        commit: COMMIT_BETA_R1,
      },
      {
        kind: "skill",
        name: "gamma",
        repo: SHARED_REPO,
        path: PATH_GAMMA,
        commit: COMMIT_GAMMA_R2,
      },
      {
        kind: "tool",
        server: SERVER_ONE,
        package: "npm:@example-org/server-one@2.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_ONE_R2 }],
      },
      {
        kind: "tool",
        server: SERVER_TWO,
        package: "npm:@example-org/server-two@1.0.0",
        tools: [{ name: TOOL_NAME, fingerprint: FP_TWO_R1 }],
      },
    ],
  };
}

function memberIdOf(item) {
  return item.kind === "skill" ? `${item.repo}/${item.path}` : null;
}

function projectOperations(slices) {
  const projected = [];
  for (const slice of slices) {
    for (const item of slice.belt.items) {
      if (item.kind === "skill") {
        const itemId = memberIdOf(item);
        const matches = slice.skillFacts.filter(
          (fact) => fact.repo === item.repo && fact.path === item.path,
        );
        const fact = matches.length === 1 ? matches[0] : undefined;
        projected.push({
          id: opId(slice.revisionId, slice.operation, itemId),
          revisionId: slice.revisionId,
          operation: slice.operation,
          itemId,
          currentVersion: item.commit,
          ...(fact && typeof fact.isNewItem === "boolean"
            ? { isNewItem: fact.isNewItem }
            : {}),
          ...(fact && fact.scan !== undefined ? { scan: fact.scan } : {}),
        });
      } else if (item.kind === "tool") {
        for (const tool of item.tools) {
          const itemId = `${item.server}/${tool.name}`;
          const matches = slice.toolFacts.filter(
            (fact) => fact.server === item.server && fact.name === tool.name,
          );
          const fact = matches.length === 1 ? matches[0] : undefined;
          projected.push({
            id: opId(slice.revisionId, slice.operation, itemId),
            revisionId: slice.revisionId,
            operation: slice.operation,
            itemId,
            currentVersion: tool.fingerprint,
            ...(fact && typeof fact.isNewItem === "boolean"
              ? { isNewItem: fact.isNewItem }
              : {}),
            ...(fact && fact.scan !== undefined ? { scan: fact.scan } : {}),
          });
        }
      }
    }
  }
  return projected;
}

function evidenceForMember({ setting, operation, itemId, approvedVersion }) {
  if (setting === "never-ask") {
    return makeEvidence({
      setting,
      operations: [operation],
      observedVersions: R1_OBSERVED,
    });
  }
  return makeEvidence({
    setting,
    operations: [operation],
    itemId,
    approvedVersion,
  });
}

function evaluateParity(slices, evidenceResolver) {
  const mixedByKey = new Map();
  const alternatives = SETTINGS.map((setting) => {
    const snapshots = [];
    for (const slice of slices) {
      const skillFacts = slice.skillFacts.map((fact) => {
        const itemId = `${fact.repo}/${fact.path}`;
        const evidence = evidenceResolver({
          setting,
          revisionId: slice.revisionId,
          operation: slice.operation,
          itemId,
        });
        snapshots.push({
          operationId: opId(slice.revisionId, slice.operation, itemId),
          ...(evidence === undefined ? {} : { evidence }),
        });
        return {
          ...fact,
          ...(evidence === undefined ? {} : { evidence }),
        };
      });
      const toolFacts = slice.toolFacts.map((fact) => {
        const itemId = `${fact.server}/${fact.name}`;
        const evidence = evidenceResolver({
          setting,
          revisionId: slice.revisionId,
          operation: slice.operation,
          itemId,
        });
        snapshots.push({
          operationId: opId(slice.revisionId, slice.operation, itemId),
          ...(evidence === undefined ? {} : { evidence }),
        });
        return {
          ...fact,
          ...(evidence === undefined ? {} : { evidence }),
        };
      });
      const decisions = decideMixedBelt(
        deepFreeze({
          belt: slice.belt,
          operation: slice.operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          skillFacts,
          toolFacts,
        }),
      );
      assert.equal(Object.isFrozen(decisions), true);
      for (const decision of decisions) {
        assert.equal(Object.isFrozen(decision), true);
        const key = `${setting}::${opId(slice.revisionId, slice.operation, decision.itemId)}`;
        assert.equal(mixedByKey.has(key), false, `duplicate key ${key}`);
        mixedByKey.set(key, decision);
      }
    }
    return {
      id: setting,
      setting,
      evidence: snapshots,
    };
  });

  const operations = projectOperations(slices);
  const grid = compareApprovalSettingImpact(
    deepFreeze({
      scope: SCOPE,
      scopeId: SCOPE_ID,
      operations,
      alternatives,
    }),
  );

  let matchedCount = 0;
  for (const cellGroup of grid.cells) {
    for (const cell of cellGroup.results) {
      const key = `${cellGroup.setting}::${cell.operationId}`;
      const actual = mixedByKey.get(key);
      assert.ok(actual, `missing decideMixedBelt row for ${key}`);
      assert.deepEqual(cell.decision, {
        outcome: actual.outcome,
        reason: actual.reason,
        requiresHumanApproval: actual.requiresHumanApproval,
      });
      matchedCount += 1;
    }
  }
  assert.equal(matchedCount, mixedByKey.size);

  return { grid, mixedByKey };
}

function makeStandardSlices({
  r2AlphaScan = "passed",
  r2BetaScan = "passed",
  r2GammaScan = "passed",
  r2ToolOneScan = "passed",
  r2ToolTwoLoadScan = "passed",
  r2ToolTwoDownloadScan = "passed",
} = {}) {
  const r1Belt = makeR1Belt();
  const r2Belt = makeR2Belt();
  const r1SkillFacts = [
    {
      repo: SHARED_REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA_R1,
      isNewItem: false,
      scan: "passed",
    },
    {
      repo: SHARED_REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA_R1,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const r1ToolFacts = [
    {
      server: SERVER_ONE,
      name: TOOL_NAME,
      fingerprint: FP_ONE_R1,
      isNewItem: false,
      scan: "passed",
    },
    {
      server: SERVER_TWO,
      name: TOOL_NAME,
      fingerprint: FP_TWO_R1,
      isNewItem: false,
      scan: "passed",
    },
  ];
  const makeR2SkillFacts = () => [
    {
      repo: SHARED_REPO,
      path: PATH_ALPHA,
      commit: COMMIT_ALPHA_R2,
      isNewItem: false,
      scan: r2AlphaScan,
    },
    {
      repo: SHARED_REPO,
      path: PATH_BETA,
      commit: COMMIT_BETA_R1,
      isNewItem: false,
      scan: r2BetaScan,
    },
    {
      repo: SHARED_REPO,
      path: PATH_GAMMA,
      commit: COMMIT_GAMMA_R2,
      isNewItem: true,
      scan: r2GammaScan,
    },
  ];
  const makeR2ToolFacts = (toolTwoScan) => [
    {
      server: SERVER_ONE,
      name: TOOL_NAME,
      fingerprint: FP_ONE_R2,
      isNewItem: false,
      scan: r2ToolOneScan,
    },
    {
      server: SERVER_TWO,
      name: TOOL_NAME,
      fingerprint: FP_TWO_R1,
      isNewItem: false,
      scan: toolTwoScan,
    },
  ];

  return [
    {
      revisionId: "r1",
      operation: "download",
      belt: r1Belt,
      skillFacts: r1SkillFacts,
      toolFacts: r1ToolFacts,
    },
    {
      revisionId: "r1",
      operation: "load",
      belt: r1Belt,
      skillFacts: r1SkillFacts,
      toolFacts: r1ToolFacts,
    },
    {
      revisionId: "r2",
      operation: "download",
      belt: r2Belt,
      skillFacts: makeR2SkillFacts(),
      toolFacts: makeR2ToolFacts(r2ToolTwoDownloadScan),
    },
    {
      revisionId: "r2",
      operation: "load",
      belt: r2Belt,
      skillFacts: makeR2SkillFacts(),
      toolFacts: makeR2ToolFacts(r2ToolTwoLoadScan),
    },
  ];
}

function r1EvidenceResolver({ setting, operation, itemId }) {
  const approvedVersions = {
    [ITEM_ALPHA]: COMMIT_ALPHA_R1,
    [ITEM_BETA]: COMMIT_BETA_R1,
    [ITEM_TOOL_ONE]: FP_ONE_R1,
    [ITEM_TOOL_TWO]: FP_TWO_R1,
  };
  return evidenceForMember({
    setting,
    operation,
    itemId,
    approvedVersion: approvedVersions[itemId],
  });
}

function reverseSlices(slices) {
  return [...slices].reverse().map((slice) => ({
    ...slice,
    belt: { items: [...slice.belt.items].reverse() },
    skillFacts: [...slice.skillFacts].reverse(),
    toolFacts: [...slice.toolFacts].reverse(),
  }));
}

function summaryMap(grid) {
  return new Map(grid.summaries.map((summary) => [summary.setting, summary]));
}

test("grid predicts decideMixedBelt across two revisions with commit change, fingerprint change, and added member", () => {
  const slices = makeStandardSlices();
  const { grid, mixedByKey } = evaluateParity(slices, r1EvidenceResolver);

  // Check exact outcomes independently for every r2 member and operation.
  for (const operation of ["download", "load"]) {
    assert.equal(
      mixedByKey.get(`one-time::${opId("r2", operation, ITEM_ALPHA)}`).outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`one-time::${opId("r2", operation, ITEM_BETA)}`).outcome,
      "allowed",
    );
    assert.equal(
      mixedByKey.get(`one-time::${opId("r2", operation, ITEM_GAMMA)}`).outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`one-time::${opId("r2", operation, ITEM_TOOL_ONE)}`)
        .outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`one-time::${opId("r2", operation, ITEM_TOOL_TWO)}`)
        .outcome,
      "allowed",
    );

    assert.equal(
      mixedByKey.get(
        `one-time-plus-updates::${opId("r2", operation, ITEM_ALPHA)}`,
      ).outcome,
      "soft-warning",
    );
    assert.equal(
      mixedByKey.get(
        `one-time-plus-updates::${opId("r2", operation, ITEM_GAMMA)}`,
      ).outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(
        `one-time-plus-updates::${opId("r2", operation, ITEM_TOOL_ONE)}`,
      ).outcome,
      "soft-warning",
    );
    assert.equal(
      mixedByKey.get(
        `one-time-plus-updates::${opId("r2", operation, ITEM_TOOL_TWO)}`,
      ).outcome,
      "allowed",
    );

    assert.equal(
      mixedByKey.get(`never-ask::${opId("r2", operation, ITEM_ALPHA)}`).outcome,
      "soft-warning",
    );
    assert.equal(
      mixedByKey.get(`never-ask::${opId("r2", operation, ITEM_GAMMA)}`).outcome,
      "allowed",
    );
    assert.equal(
      mixedByKey.get(`never-ask::${opId("r2", operation, ITEM_TOOL_ONE)}`)
        .outcome,
      "soft-warning",
    );
    assert.equal(
      mixedByKey.get(`never-ask::${opId("r2", operation, ITEM_TOOL_TWO)}`)
        .outcome,
      "allowed",
    );
  }

  assert.deepEqual(grid.firstDivergence, {
    operationId: opId("r2", "download", ITEM_ALPHA),
    revisionId: "r2",
    operation: "download",
    outcomes: [
      { alternativeId: "one-time", outcome: "approval-required" },
      { alternativeId: "one-time-plus-updates", outcome: "soft-warning" },
      { alternativeId: "never-ask", outcome: "soft-warning" },
    ],
  });

  const expectedSummaries = [
    {
      id: "one-time",
      setting: "one-time",
      questions: 6,
      warnings: 0,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "one-time-plus-updates",
      setting: "one-time-plus-updates",
      questions: 2,
      warnings: 4,
      pauses: 0,
      unverified: 0,
    },
    {
      id: "never-ask",
      setting: "never-ask",
      questions: 0,
      warnings: 4,
      pauses: 0,
      unverified: 0,
    },
  ];
  assert.deepEqual(grid.summaries, expectedSummaries);

  const reordered = evaluateParity(reverseSlices(slices), r1EvidenceResolver);
  assert.deepEqual(reordered.grid.summaries, expectedSummaries);
  for (const [key, decision] of mixedByKey.entries()) {
    assert.deepEqual(reordered.mixedByKey.get(key), decision);
  }
});

test("questions, warnings, pauses, and missing evidence match independently and keep identical totals after reordering", () => {
  const slices = makeStandardSlices({
    r2ToolOneScan: "failed",
    r2ToolTwoLoadScan: "missing",
    r2ToolTwoDownloadScan: "passed",
  });
  const { grid, mixedByKey } = evaluateParity(slices, r1EvidenceResolver);

  for (const setting of SETTINGS) {
    // Failed scan pauses under every setting for both download and load.
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r2", "download", ITEM_TOOL_ONE)}`)
        .outcome,
      "paused",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r2", "load", ITEM_TOOL_ONE)}`)
        .outcome,
      "paused",
    );
    // Missing scan evidence on load is unverified under every setting.
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r2", "load", ITEM_TOOL_TWO)}`)
        .outcome,
      "unverified",
    );
    // Download for the same unchanged tool remains allowed when its scan passed.
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r2", "download", ITEM_TOOL_TWO)}`)
        .outcome,
      "allowed",
    );
  }

  const summaries = summaryMap(grid);
  assert.deepEqual(summaries.get("one-time"), {
    id: "one-time",
    setting: "one-time",
    questions: 4,
    warnings: 0,
    pauses: 2,
    unverified: 1,
  });
  assert.deepEqual(summaries.get("one-time-plus-updates"), {
    id: "one-time-plus-updates",
    setting: "one-time-plus-updates",
    questions: 2,
    warnings: 2,
    pauses: 2,
    unverified: 1,
  });
  assert.deepEqual(summaries.get("never-ask"), {
    id: "never-ask",
    setting: "never-ask",
    questions: 0,
    warnings: 2,
    pauses: 2,
    unverified: 1,
  });

  const reordered = evaluateParity(reverseSlices(slices), r1EvidenceResolver);
  assert.deepEqual(summaryMap(reordered.grid), summaries);
  for (const [key, decision] of mixedByKey.entries()) {
    assert.deepEqual(reordered.mixedByKey.get(key), decision);
  }
});

test("separate download and load evidence stays scoped to exact member and operation", () => {
  const r1Belt = makeR1Belt();
  const slices = [
    {
      revisionId: "r1",
      operation: "download",
      belt: r1Belt,
      skillFacts: [
        {
          repo: SHARED_REPO,
          path: PATH_ALPHA,
          commit: COMMIT_ALPHA_R1,
          isNewItem: false,
          scan: "passed",
        },
        {
          repo: SHARED_REPO,
          path: PATH_BETA,
          commit: COMMIT_BETA_R1,
          isNewItem: false,
          scan: "passed",
        },
      ],
      toolFacts: [
        {
          server: SERVER_ONE,
          name: TOOL_NAME,
          fingerprint: FP_ONE_R1,
          isNewItem: false,
          scan: "passed",
        },
        {
          server: SERVER_TWO,
          name: TOOL_NAME,
          fingerprint: FP_TWO_R1,
          isNewItem: false,
          scan: "passed",
        },
      ],
    },
    {
      revisionId: "r1",
      operation: "load",
      belt: r1Belt,
      skillFacts: [
        {
          repo: SHARED_REPO,
          path: PATH_ALPHA,
          commit: COMMIT_ALPHA_R1,
          isNewItem: false,
          scan: "passed",
        },
        {
          repo: SHARED_REPO,
          path: PATH_BETA,
          commit: COMMIT_BETA_R1,
          isNewItem: false,
          scan: "passed",
        },
      ],
      toolFacts: [
        {
          server: SERVER_ONE,
          name: TOOL_NAME,
          fingerprint: FP_ONE_R1,
          isNewItem: false,
          scan: "passed",
        },
        {
          server: SERVER_TWO,
          name: TOOL_NAME,
          fingerprint: FP_TWO_R1,
          isNewItem: false,
          scan: "passed",
        },
      ],
    },
  ];

  // Download evidence only for alpha & server-one; load evidence only for beta & server-two.
  const isolatedEvidence = ({ setting, operation, itemId }) => {
    const approvedVersions = {
      [ITEM_ALPHA]: COMMIT_ALPHA_R1,
      [ITEM_BETA]: COMMIT_BETA_R1,
      [ITEM_TOOL_ONE]: FP_ONE_R1,
      [ITEM_TOOL_TWO]: FP_TWO_R1,
    };
    const hasDownloadOnly = itemId === ITEM_ALPHA || itemId === ITEM_TOOL_ONE;
    const hasLoadOnly = itemId === ITEM_BETA || itemId === ITEM_TOOL_TWO;
    if (hasDownloadOnly && operation === "download") {
      return evidenceForMember({
        setting,
        operation: "download",
        itemId,
        approvedVersion: approvedVersions[itemId],
      });
    }
    if (hasLoadOnly && operation === "load") {
      return evidenceForMember({
        setting,
        operation: "load",
        itemId,
        approvedVersion: approvedVersions[itemId],
      });
    }
    return undefined;
  };

  const { grid, mixedByKey } = evaluateParity(slices, isolatedEvidence);

  for (const setting of SETTINGS) {
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "download", ITEM_ALPHA)}`)
        .outcome,
      "allowed",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "load", ITEM_ALPHA)}`).outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "download", ITEM_BETA)}`)
        .outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "load", ITEM_BETA)}`).outcome,
      "allowed",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "download", ITEM_TOOL_ONE)}`)
        .outcome,
      "allowed",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "load", ITEM_TOOL_ONE)}`)
        .outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "download", ITEM_TOOL_TWO)}`)
        .outcome,
      "approval-required",
    );
    assert.equal(
      mixedByKey.get(`${setting}::${opId("r1", "load", ITEM_TOOL_TWO)}`)
        .outcome,
      "allowed",
    );
    assert.equal(summaryMap(grid).get(setting).questions, 4);
    assert.equal(summaryMap(grid).get(setting).warnings, 0);
    assert.equal(summaryMap(grid).get(setting).pauses, 0);
    assert.equal(summaryMap(grid).get(setting).unverified, 0);
  }
});

test("repeated pure evaluations produce identical results with no retained state", () => {
  const slices = makeStandardSlices();
  const first = evaluateParity(slices, r1EvidenceResolver);
  const second = evaluateParity(slices, r1EvidenceResolver);

  assert.deepEqual(second.grid, first.grid);
  assert.deepEqual(second.mixedByKey, first.mixedByKey);
});
