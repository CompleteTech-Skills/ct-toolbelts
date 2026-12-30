import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = Object.freeze([
  "one-time",
  "one-time-plus-updates",
  "never-ask",
]);
const OPERATIONS = Object.freeze(["download", "load"]);

const REPO = "github.com/example-org/synthetic-skills";
const REPO_ALT = "github.com/other-org/synthetic-skills";
const PATH_MOVED_LABEL = "skills/writer";
const PATH_REUSED_LABEL = "skills/reused-slot";
const SKILL_ID = `${REPO}/${PATH_MOVED_LABEL}`;
const REUSED_SKILL_ID = `${REPO_ALT}/${PATH_REUSED_LABEL}`;

const SERVER = "srv-alpha";
const TOOL_RENAMED_OLD = "legacy_check";
const TOOL_RENAMED_NEW = "renamed_check";
const TOOL_FIXED = "fixed_read";
const TOOL_OLD_ID = `${SERVER}/${TOOL_RENAMED_OLD}`;
const TOOL_NEW_ID = `${SERVER}/${TOOL_RENAMED_NEW}`;
const TOOL_FIXED_ID = `${SERVER}/${TOOL_FIXED}`;

const COMMIT_V1 = "1111111111111111111111111111111111111111";
const COMMIT_V2 = "2222222222222222222222222222222222222222";
const COMMIT_OTHER = "3333333333333333333333333333333333333333";

const FP_V1 = `sha256:${"a".repeat(64)}`;
const FP_V2 = `sha256:${"b".repeat(64)}`;
const FP_FIXED = `sha256:${"c".repeat(64)}`;
const FP_FIXED_V2 = `sha256:${"d".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:rename-fixture";

function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) {
      deepFreeze(value[key]);
    }
  }
  return value;
}

function makeEvidence(overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: ["download", "load"],
    itemId: SKILL_ID,
    approvedVersion: COMMIT_V1,
    ...overrides,
  });
}

function makeFixtureBelt({
  skillCommit = COMMIT_V1,
  reusedCommit = COMMIT_OTHER,
  renamedToolFp = FP_V1,
  fixedToolFp = FP_FIXED,
} = {}) {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "writer-renamed",
        repo: REPO,
        path: PATH_MOVED_LABEL,
        commit: skillCommit,
      },
      {
        kind: "tool",
        server: SERVER,
        tools: [
          { name: TOOL_RENAMED_NEW, fingerprint: renamedToolFp },
          { name: TOOL_FIXED, fingerprint: fixedToolFp },
        ],
      },
      {
        kind: "skill",
        name: "writer",
        repo: REPO_ALT,
        path: PATH_REUSED_LABEL,
        commit: reusedCommit,
      },
    ],
  });
}

function makeScopeEvidence(setting, operation, observedVersions) {
  return makeEvidence({
    setting,
    operations: [operation],
    itemId: undefined,
    approvedVersion: undefined,
    ...(observedVersions === undefined ? {} : { observedVersions }),
  });
}

function stripToNamedToolFacts(toolFacts) {
  return toolFacts.map((fact) => ({
    server: fact.server,
    name: fact.name,
    ...(Object.hasOwn(fact, "isNewItem") ? { isNewItem: fact.isNewItem } : {}),
    ...(Object.hasOwn(fact, "scan") ? { scan: fact.scan } : {}),
    ...(Object.hasOwn(fact, "evidence") ? { evidence: fact.evidence } : {}),
  }));
}

function evaluateIndividual(input) {
  const toolDecisions = decideNamedTools({
    belt: input.belt,
    operation: input.operation,
    scope: input.scope,
    scopeId: input.scopeId,
    setting: input.setting,
    ...(input.evidence === undefined ? {} : { evidence: input.evidence }),
    toolFacts: stripToNamedToolFacts(input.toolFacts),
  });
  let toolIndex = 0;
  const expected = [];
  for (const item of input.belt.items) {
    if (item.kind === "skill") {
      const itemId = `${item.repo}/${item.path}`;
      const fact = input.skillFacts.find(
        (entry) => entry.repo === item.repo && entry.path === item.path,
      );
      const evidence =
        fact !== undefined && Object.hasOwn(fact, "evidence")
          ? fact.evidence
          : input.evidence;
      const decision = decideApproval({
        operation: input.operation,
        scope: input.scope,
        scopeId: input.scopeId,
        setting: input.setting,
        itemId,
        currentVersion: item.commit,
        isNewItem: fact.isNewItem,
        scan: fact.scan,
        ...(evidence === undefined ? {} : { evidence }),
      });
      expected.push({
        kind: "skill",
        itemId,
        name: item.name,
        version: item.commit,
        repo: item.repo,
        path: item.path,
        server: null,
        ...decision,
      });
      continue;
    }
    if (item.kind === "tool") {
      for (const tool of item.tools) {
        const decision = toolDecisions[toolIndex++];
        expected.push({
          kind: "tool",
          itemId: decision.itemId,
          name: decision.name,
          version: decision.fingerprint,
          repo: null,
          path: null,
          server: decision.server,
          outcome: decision.outcome,
          reason: decision.reason,
          requiresHumanApproval: decision.requiresHumanApproval,
        });
      }
    }
  }
  return expected;
}

test("mixed decisions preserve renamed skill identity, isolate reused label, and treat renamed tool as a new identity across settings", async (t) => {
  const belt = makeFixtureBelt();
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: COMMIT_V1 },
    { itemId: TOOL_OLD_ID, version: FP_V1 },
    { itemId: TOOL_FIXED_ID, version: FP_FIXED },
  ]);

  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      await t.test(`${setting} / ${operation}`, () => {
        const scopeGrant = makeScopeEvidence(
          setting,
          operation,
          setting === "never-ask" ? observedVersions : undefined,
        );
        const skillFacts = deepFreeze([
          // Shuffled relative to belt order.
          {
            repo: REPO_ALT,
            path: PATH_REUSED_LABEL,
            commit: COMMIT_OTHER,
            isNewItem: true,
            scan: "passed",
            ...(setting === "never-ask"
              ? {}
              : {
                  // Reused original label still only carries the old skill's grant.
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: SKILL_ID,
                    approvedVersion: COMMIT_V1,
                  }),
                }),
          },
          {
            repo: REPO,
            path: PATH_MOVED_LABEL,
            commit: COMMIT_V1,
            isNewItem: false,
            scan: "passed",
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: SKILL_ID,
                    approvedVersion: COMMIT_V1,
                  }),
                }),
          },
        ]);
        const toolFacts = deepFreeze([
          // Shuffled relative to belt order.
          {
            server: SERVER,
            name: TOOL_FIXED,
            fingerprint: FP_FIXED,
            isNewItem: false,
            scan: "passed",
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: TOOL_FIXED_ID,
                    approvedVersion: FP_FIXED,
                  }),
                }),
          },
          {
            server: SERVER,
            name: TOOL_RENAMED_NEW,
            fingerprint: FP_V1,
            isNewItem: true,
            scan: "passed",
            ...(setting === "never-ask"
              ? {}
              : {
                  // Prior grant for old tool name must not carry across rename.
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: TOOL_OLD_ID,
                    approvedVersion: FP_V1,
                  }),
                }),
          },
        ]);
        const input = deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          evidence: scopeGrant,
          skillFacts,
          toolFacts,
        });
        const snapshot = structuredClone(input);

        const actual = decideMixedBelt(input);
        const expected = evaluateIndividual(input);

        assert.deepEqual(input, snapshot);
        assert.equal(Object.isFrozen(actual), true);
        assert.ok(actual.every(Object.isFrozen));
        assert.deepEqual(actual, expected);
        assert.deepEqual(
          actual.map(({ kind, itemId, name, outcome }) => [
            kind,
            itemId,
            name,
            outcome,
          ]),
          [
            ["skill", SKILL_ID, "writer-renamed", "allowed"],
            [
              "tool",
              TOOL_NEW_ID,
              TOOL_RENAMED_NEW,
              setting === "never-ask" ? "allowed" : "approval-required",
            ],
            ["tool", TOOL_FIXED_ID, TOOL_FIXED, "allowed"],
            [
              "skill",
              REUSED_SKILL_ID,
              "writer",
              setting === "never-ask" ? "allowed" : "approval-required",
            ],
          ],
        );
      });
    }
  }
});

test("changed versions follow each setting separately for download and load", async (t) => {
  const belt = makeFixtureBelt({
    skillCommit: COMMIT_V2,
    reusedCommit: COMMIT_OTHER,
    renamedToolFp: FP_V2,
    fixedToolFp: FP_FIXED_V2,
  });
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: COMMIT_V1 },
    { itemId: TOOL_OLD_ID, version: FP_V1 },
    { itemId: TOOL_FIXED_ID, version: FP_FIXED },
    { itemId: REUSED_SKILL_ID, version: COMMIT_V1 },
  ]);

  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      await t.test(`${setting} / ${operation}`, () => {
        const scan = operation === "download" ? "missing" : "passed";
        const scopeGrant = makeScopeEvidence(
          setting,
          operation,
          setting === "never-ask" ? observedVersions : undefined,
        );
        const skillFacts = deepFreeze([
          {
            repo: REPO,
            path: PATH_MOVED_LABEL,
            commit: COMMIT_V2,
            isNewItem: false,
            scan,
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: SKILL_ID,
                    approvedVersion: COMMIT_V1,
                  }),
                }),
          },
          {
            repo: REPO_ALT,
            path: PATH_REUSED_LABEL,
            commit: COMMIT_OTHER,
            isNewItem: false,
            scan,
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: SKILL_ID,
                    approvedVersion: COMMIT_V1,
                  }),
                }),
          },
        ]);
        const toolFacts = deepFreeze([
          {
            server: SERVER,
            name: TOOL_RENAMED_NEW,
            fingerprint: FP_V2,
            isNewItem: true,
            scan,
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: TOOL_OLD_ID,
                    approvedVersion: FP_V1,
                  }),
                }),
          },
          {
            server: SERVER,
            name: TOOL_FIXED,
            fingerprint: FP_FIXED_V2,
            isNewItem: false,
            scan,
            ...(setting === "never-ask"
              ? {}
              : {
                  evidence: makeEvidence({
                    setting,
                    operations: [operation],
                    itemId: TOOL_FIXED_ID,
                    approvedVersion: FP_FIXED,
                  }),
                }),
          },
        ]);
        const input = deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          evidence: scopeGrant,
          skillFacts,
          toolFacts,
        });
        const snapshot = structuredClone(input);

        const actual = decideMixedBelt(input);
        const expected = evaluateIndividual(input);

        assert.deepEqual(input, snapshot);
        assert.deepEqual(actual, expected);

        const changedOutcome =
          setting === "one-time" ? "approval-required" : "soft-warning";
        assert.deepEqual(
          actual.map(({ itemId, outcome }) => [itemId, outcome]),
          [
            [SKILL_ID, changedOutcome],
            [
              TOOL_NEW_ID,
              setting === "never-ask" ? "allowed" : "approval-required",
            ],
            [TOOL_FIXED_ID, changedOutcome],
            [
              REUSED_SKILL_ID,
              setting === "never-ask" ? "soft-warning" : "approval-required",
            ],
          ],
        );
      });
    }
  }
});

test("download accepts missing pre-scan evidence while load fails closed", () => {
  const belt = makeFixtureBelt();
  const baseInput = deepFreeze({
    belt,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "never-ask",
    evidence: makeScopeEvidence("never-ask", "download", [
      { itemId: SKILL_ID, version: COMMIT_V1 },
      { itemId: TOOL_FIXED_ID, version: FP_FIXED },
    ]),
    skillFacts: [
      {
        repo: REPO,
        path: PATH_MOVED_LABEL,
        commit: COMMIT_V1,
        isNewItem: false,
        scan: "missing",
      },
      {
        repo: REPO_ALT,
        path: PATH_REUSED_LABEL,
        commit: COMMIT_OTHER,
        isNewItem: true,
        scan: "missing",
      },
    ],
    toolFacts: [
      {
        server: SERVER,
        name: TOOL_RENAMED_NEW,
        fingerprint: FP_V1,
        isNewItem: true,
        scan: "missing",
      },
      {
        server: SERVER,
        name: TOOL_FIXED,
        fingerprint: FP_FIXED,
        isNewItem: false,
        scan: "missing",
      },
    ],
  });

  const downloadDecisions = decideMixedBelt({
    ...baseInput,
    operation: "download",
  });
  const loadDecisions = decideMixedBelt({
    ...baseInput,
    operation: "load",
    evidence: makeScopeEvidence("never-ask", "load", [
      { itemId: SKILL_ID, version: COMMIT_V1 },
      { itemId: TOOL_FIXED_ID, version: FP_FIXED },
    ]),
  });

  assert.deepEqual(
    downloadDecisions.map(({ outcome }) => outcome),
    ["allowed", "allowed", "allowed", "allowed"],
  );
  assert.deepEqual(
    loadDecisions.map(({ outcome, requiresHumanApproval }) => [
      outcome,
      requiresHumanApproval,
    ]),
    [
      ["unverified", true],
      ["unverified", true],
      ["unverified", true],
      ["unverified", true],
    ],
  );
});

test("download grants do not authorize load and vice versa for renamed items", () => {
  const belt = makeFixtureBelt();
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: COMMIT_V1 },
    { itemId: TOOL_FIXED_ID, version: FP_FIXED },
  ]);

  const loadWithDownloadOnly = decideMixedBelt(
    deepFreeze({
      belt,
      operation: "load",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting: "never-ask",
      evidence: makeScopeEvidence("never-ask", "download", observedVersions),
      skillFacts: [
        {
          repo: REPO,
          path: PATH_MOVED_LABEL,
          commit: COMMIT_V1,
          isNewItem: false,
          scan: "passed",
        },
        {
          repo: REPO_ALT,
          path: PATH_REUSED_LABEL,
          commit: COMMIT_OTHER,
          isNewItem: true,
          scan: "passed",
        },
      ],
      toolFacts: [
        {
          server: SERVER,
          name: TOOL_RENAMED_NEW,
          fingerprint: FP_V1,
          isNewItem: true,
          scan: "passed",
        },
        {
          server: SERVER,
          name: TOOL_FIXED,
          fingerprint: FP_FIXED,
          isNewItem: false,
          scan: "passed",
        },
      ],
    }),
  );

  // Under never-ask, a load grant covers download; the reverse does not hold.
  assert.deepEqual(
    loadWithDownloadOnly.map(({ outcome, requiresHumanApproval }) => [
      outcome,
      requiresHumanApproval,
    ]),
    [
      ["approval-required", true],
      ["approval-required", true],
      ["approval-required", true],
      ["approval-required", true],
    ],
  );

  const downloadWithLoadOnly = decideMixedBelt(
    deepFreeze({
      belt,
      operation: "download",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting: "never-ask",
      evidence: makeScopeEvidence("never-ask", "load", observedVersions),
      skillFacts: [
        {
          repo: REPO,
          path: PATH_MOVED_LABEL,
          commit: COMMIT_V1,
          isNewItem: false,
          scan: "missing",
        },
        {
          repo: REPO_ALT,
          path: PATH_REUSED_LABEL,
          commit: COMMIT_OTHER,
          isNewItem: true,
          scan: "missing",
        },
      ],
      toolFacts: [
        {
          server: SERVER,
          name: TOOL_RENAMED_NEW,
          fingerprint: FP_V1,
          isNewItem: true,
          scan: "missing",
        },
        {
          server: SERVER,
          name: TOOL_FIXED,
          fingerprint: FP_FIXED,
          isNewItem: false,
          scan: "missing",
        },
      ],
    }),
  );

  assert.deepEqual(
    downloadWithLoadOnly.map(({ outcome }) => outcome),
    ["allowed", "allowed", "allowed", "allowed"],
  );
});

test("known renamed tool without an observed version entry fails closed under never-ask", () => {
  const belt = makeFixtureBelt();
  const input = deepFreeze({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "never-ask",
    evidence: makeScopeEvidence("never-ask", "load", [
      { itemId: SKILL_ID, version: COMMIT_V1 },
      { itemId: TOOL_OLD_ID, version: FP_V1 },
      { itemId: TOOL_FIXED_ID, version: FP_FIXED },
      { itemId: REUSED_SKILL_ID, version: COMMIT_OTHER },
    ]),
    skillFacts: [
      {
        repo: REPO,
        path: PATH_MOVED_LABEL,
        commit: COMMIT_V1,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: REPO_ALT,
        path: PATH_REUSED_LABEL,
        commit: COMMIT_OTHER,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      {
        server: SERVER,
        name: TOOL_RENAMED_NEW,
        fingerprint: FP_V1,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: SERVER,
        name: TOOL_FIXED,
        fingerprint: FP_FIXED,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const snapshot = structuredClone(input);

  const actual = decideMixedBelt(input);
  const expected = evaluateIndividual(input);

  assert.deepEqual(input, snapshot);
  assert.deepEqual(actual, expected);
  assert.deepEqual(
    actual.map(({ itemId, outcome, requiresHumanApproval }) => [
      itemId,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [SKILL_ID, "allowed", false],
      [TOOL_NEW_ID, "unverified", true],
      [TOOL_FIXED_ID, "allowed", false],
      [REUSED_SKILL_ID, "allowed", false],
    ],
  );
});

test("incomplete, mismatched, and ambiguous evidence fails closed across every operation", () => {
  const belt = makeFixtureBelt();
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: COMMIT_V1 },
    { itemId: TOOL_FIXED_ID, version: FP_FIXED },
  ]);

  for (const operation of OPERATIONS) {
    const scan = operation === "download" ? "missing" : "passed";
    const input = deepFreeze({
      belt,
      operation,
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting: "never-ask",
      evidence: makeScopeEvidence("never-ask", operation, observedVersions),
      skillFacts: [
        // Missing scan field fails closed even on download.
        {
          repo: REPO,
          path: PATH_MOVED_LABEL,
          commit: COMMIT_V1,
          isNewItem: false,
        },
        // Mismatched commit fails closed for reused-label skill.
        {
          repo: REPO_ALT,
          path: PATH_REUSED_LABEL,
          commit: COMMIT_V2,
          isNewItem: true,
          scan,
        },
      ],
      toolFacts: [
        // Missing isNewItem fails closed for renamed tool.
        {
          server: SERVER,
          name: TOOL_RENAMED_NEW,
          fingerprint: FP_V1,
          scan,
        },
        // Mismatched fingerprint fails closed for fixed tool.
        {
          server: SERVER,
          name: TOOL_FIXED,
          fingerprint: FP_V2,
          isNewItem: false,
          scan,
        },
      ],
    });
    const snapshot = structuredClone(input);

    const actual = decideMixedBelt(input);
    assert.deepEqual(input, snapshot);
    assert.deepEqual(
      actual.map(({ itemId, outcome, requiresHumanApproval }) => [
        itemId,
        outcome,
        requiresHumanApproval,
      ]),
      [
        [SKILL_ID, "unverified", true],
        [TOOL_NEW_ID, "unverified", true],
        [TOOL_FIXED_ID, "unverified", true],
        [REUSED_SKILL_ID, "unverified", true],
      ],
    );
  }
});

test("missing facts for renamed or fixed members fail closed without affecting other rows", () => {
  const belt = makeFixtureBelt();
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: COMMIT_V1 },
    { itemId: TOOL_FIXED_ID, version: FP_FIXED },
  ]);

  const input = deepFreeze({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "never-ask",
    evidence: makeScopeEvidence("never-ask", "load", observedVersions),
    skillFacts: [
      {
        repo: REPO,
        path: PATH_MOVED_LABEL,
        commit: COMMIT_V1,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [
      // Stale fact using the old tool name must not match the renamed tool.
      {
        server: SERVER,
        name: TOOL_RENAMED_OLD,
        fingerprint: FP_V1,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: SERVER,
        name: TOOL_FIXED,
        fingerprint: FP_FIXED,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  const snapshot = structuredClone(input);

  const actual = decideMixedBelt(input);
  assert.deepEqual(input, snapshot);
  assert.deepEqual(
    actual.map(({ itemId, name, outcome, requiresHumanApproval }) => [
      itemId,
      name,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [SKILL_ID, "writer-renamed", "allowed", false],
      [TOOL_NEW_ID, TOOL_RENAMED_NEW, "unverified", true],
      [TOOL_FIXED_ID, TOOL_FIXED, "allowed", false],
      [REUSED_SKILL_ID, "writer", "unverified", true],
    ],
  );
});

test("failed scan pauses renamed skill and tool under every setting", () => {
  const belt = makeFixtureBelt();
  for (const setting of SETTINGS) {
    for (const operation of OPERATIONS) {
      const actual = decideMixedBelt(
        deepFreeze({
          belt,
          operation,
          scope: SCOPE,
          scopeId: SCOPE_ID,
          setting,
          evidence: makeScopeEvidence(setting, operation),
          skillFacts: [
            {
              repo: REPO,
              path: PATH_MOVED_LABEL,
              commit: COMMIT_V1,
              scan: "failed",
            },
            {
              repo: REPO_ALT,
              path: PATH_REUSED_LABEL,
              commit: COMMIT_OTHER,
              isNewItem: true,
              scan: "passed",
            },
          ],
          toolFacts: [
            {
              server: SERVER,
              name: TOOL_RENAMED_NEW,
              fingerprint: FP_V1,
              scan: "failed",
            },
            {
              server: SERVER,
              name: TOOL_FIXED,
              fingerprint: FP_FIXED,
              isNewItem: false,
              scan: "passed",
            },
          ],
        }),
      );
      assert.deepEqual(
        actual.map(({ itemId, outcome, requiresHumanApproval }) => [
          itemId,
          outcome,
          requiresHumanApproval,
        ]),
        [
          [SKILL_ID, "paused", true],
          [TOOL_NEW_ID, "paused", true],
          [
            TOOL_FIXED_ID,
            setting === "never-ask" ? "unverified" : "approval-required",
            true,
          ],
          [
            REUSED_SKILL_ID,
            setting === "never-ask" ? "allowed" : "approval-required",
            setting !== "never-ask",
          ],
        ],
        `${setting} / ${operation}`,
      );
    }
  }
});
