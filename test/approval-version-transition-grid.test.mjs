import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";
import {
  APPROVAL_TRANSITION_SETTINGS,
  compareApprovalVersionTransitions,
} from "../packages/core/src/approval-version-transition-grid.ts";

const COMMIT_OLD = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_NEW = "1123456789abcdef0123456789abcdef01234567";
const COMMIT_PAUSED = "2123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

const SCOPE = "belt";
const SCOPE_ID = "belt:transition-demo";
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

function makeMixedBelt() {
  return {
    items: [
      {
        kind: "skill",
        name: "stable-skill",
        repo: "github.com/acme/skills",
        path: "skills/stable",
        commit: COMMIT_OLD,
      },
      {
        kind: "skill",
        name: "updated-skill",
        repo: "github.com/acme/skills",
        path: "skills/updated",
        commit: COMMIT_NEW,
      },
      {
        kind: "tool",
        server: "srv-docs",
        tools: [
          { name: "new_search", fingerprint: FP_A },
          { name: "new_fetch", fingerprint: FP_B },
        ],
      },
      {
        kind: "skill",
        name: "paused-skill",
        repo: "github.com/acme/skills",
        path: "skills/paused",
        commit: COMMIT_PAUSED,
      },
    ],
  };
}

function makeColumn(setting, { reorder = false } = {}) {
  const isNeverAsk = setting === "never-ask";
  const scopeEvidence = makeEvidence(setting, {
    observedVersions: isNeverAsk
      ? [
          {
            itemId: "github.com/acme/skills/skills/stable",
            version: COMMIT_OLD,
          },
          {
            itemId: "github.com/acme/skills/skills/updated",
            version: COMMIT_OLD,
          },
          {
            itemId: "github.com/acme/skills/skills/paused",
            version: COMMIT_PAUSED,
          },
        ]
      : undefined,
  });

  const skillFacts = [
    {
      repo: "github.com/acme/skills",
      path: "skills/stable",
      commit: COMMIT_OLD,
      isNewItem: false,
      scan: "passed",
      evidence: isNeverAsk
        ? scopeEvidence
        : makeEvidence(setting, {
            itemId: "github.com/acme/skills/skills/stable",
            approvedVersion: COMMIT_OLD,
          }),
    },
    {
      repo: "github.com/acme/skills",
      path: "skills/updated",
      commit: COMMIT_NEW,
      isNewItem: false,
      scan: "passed",
      evidence: isNeverAsk
        ? scopeEvidence
        : makeEvidence(setting, {
            itemId: "github.com/acme/skills/skills/updated",
            approvedVersion: COMMIT_OLD,
          }),
    },
    {
      repo: "github.com/acme/skills",
      path: "skills/paused",
      commit: COMMIT_PAUSED,
      isNewItem: false,
      scan: "failed",
      evidence: isNeverAsk
        ? scopeEvidence
        : makeEvidence(setting, {
            itemId: "github.com/acme/skills/skills/paused",
            approvedVersion: COMMIT_PAUSED,
          }),
    },
  ];

  const toolFacts = [
    {
      server: "srv-docs",
      name: "new_search",
      fingerprint: FP_A,
      isNewItem: true,
      scan: "passed",
      ...(isNeverAsk ? { evidence: scopeEvidence } : {}),
    },
    {
      server: "srv-docs",
      name: "new_fetch",
      fingerprint: FP_B,
      isNewItem: true,
      scan: "passed",
      ...(isNeverAsk ? { evidence: scopeEvidence } : {}),
    },
  ];

  return {
    evidence: scopeEvidence,
    skillFacts: reorder ? [...skillFacts].reverse() : skillFacts,
    toolFacts: reorder ? [...toolFacts].reverse() : toolFacts,
  };
}

test("compares unchanged skill, changed pin, new sibling tools, and paused item across all three settings", () => {
  const belt = makeMixedBelt();
  const columns = {
    "one-time": makeColumn("one-time"),
    "one-time-plus-updates": makeColumn("one-time-plus-updates"),
    "never-ask": makeColumn("never-ask"),
  };

  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });

  assert.deepEqual(grid.settings, [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.deepEqual(APPROVAL_TRANSITION_SETTINGS, grid.settings);
  assert.deepEqual(grid.missingSettings, []);
  assert.equal(grid.summary.totalRows, 5);
  assert.equal(grid.summary.differingRows, 3);
  assert.equal(grid.summary.anyHumanApprovalRequired, true);

  assert.deepEqual(
    grid.rows.map((row) => [row.kind, row.itemId, row.outcomes]),
    [
      [
        "skill",
        "github.com/acme/skills/skills/stable",
        {
          "one-time": "allowed",
          "one-time-plus-updates": "allowed",
          "never-ask": "allowed",
        },
      ],
      [
        "skill",
        "github.com/acme/skills/skills/updated",
        {
          "one-time": "approval-required",
          "one-time-plus-updates": "soft-warning",
          "never-ask": "soft-warning",
        },
      ],
      [
        "tool",
        "srv-docs/new_search",
        {
          "one-time": "approval-required",
          "one-time-plus-updates": "approval-required",
          "never-ask": "allowed",
        },
      ],
      [
        "tool",
        "srv-docs/new_fetch",
        {
          "one-time": "approval-required",
          "one-time-plus-updates": "approval-required",
          "never-ask": "allowed",
        },
      ],
      [
        "skill",
        "github.com/acme/skills/skills/paused",
        {
          "one-time": "paused",
          "one-time-plus-updates": "paused",
          "never-ask": "paused",
        },
      ],
    ],
  );

  assert.deepEqual(
    grid.rows.map((row) => row.requiresHumanApproval),
    [
      {
        "one-time": false,
        "one-time-plus-updates": false,
        "never-ask": false,
      },
      {
        "one-time": true,
        "one-time-plus-updates": false,
        "never-ask": false,
      },
      {
        "one-time": true,
        "one-time-plus-updates": true,
        "never-ask": false,
      },
      {
        "one-time": true,
        "one-time-plus-updates": true,
        "never-ask": false,
      },
      {
        "one-time": true,
        "one-time-plus-updates": true,
        "never-ask": true,
      },
    ],
  );

  // Verify every cell matches the real decideMixedBelt output directly.
  for (const setting of APPROVAL_TRANSITION_SETTINGS) {
    const direct = decideMixedBelt({
      belt,
      operation: "load",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      evidence: columns[setting].evidence,
      skillFacts: columns[setting].skillFacts,
      toolFacts: columns[setting].toolFacts,
    });
    for (let i = 0; i < direct.length; i += 1) {
      const cell = grid.rows[i].cells[setting];
      assert.equal(cell.present, true);
      assert.equal(cell.outcome, direct[i].outcome);
      assert.equal(cell.requiresHumanApproval, direct[i].requiresHumanApproval);
      assert.equal(cell.reason, direct[i].reason);
      assert.deepEqual(cell.decision, direct[i]);
    }
  }

  assert.equal(Object.isFrozen(grid), true);
  assert.equal(Object.isFrozen(grid.rows), true);
  assert.equal(Object.isFrozen(grid.summary), true);
  assert.equal(Object.isFrozen(grid.missingSettings), true);
  assert.ok(grid.rows.every((row) => Object.isFrozen(row)));
  assert.ok(grid.rows.every((row) => Object.isFrozen(row.cells)));
});

test("produces identical outcomes when evidence and facts are reordered per column", () => {
  const belt = makeMixedBelt();
  const ordered = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "one-time": makeColumn("one-time", { reorder: false }),
      "one-time-plus-updates": makeColumn("one-time-plus-updates", {
        reorder: false,
      }),
      "never-ask": makeColumn("never-ask", { reorder: false }),
    },
  });

  const reordered = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "never-ask": makeColumn("never-ask", { reorder: true }),
      "one-time": makeColumn("one-time", { reorder: true }),
      "one-time-plus-updates": makeColumn("one-time-plus-updates", {
        reorder: true,
      }),
    },
  });

  assert.deepEqual(reordered, ordered);
});

test("missing columns stay unverified and never borrow evidence from sibling columns", () => {
  const belt = makeMixedBelt();
  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "never-ask": makeColumn("never-ask"),
    },
  });

  assert.deepEqual(grid.missingSettings, ["one-time", "one-time-plus-updates"]);
  assert.equal(grid.summary.totalRows, 5);
  assert.equal(grid.summary.anyHumanApprovalRequired, true);

  for (const row of grid.rows) {
    for (const missingSetting of ["one-time", "one-time-plus-updates"]) {
      const cell = row.cells[missingSetting];
      assert.equal(cell.present, false);
      assert.equal(cell.outcome, "unverified");
      assert.equal(cell.requiresHumanApproval, true);
      assert.equal(cell.decision, null);
    }
    assert.equal(row.cells["never-ask"].present, true);
  }

  // The never-ask column still evaluates normally without interference.
  assert.deepEqual(
    grid.rows.map((row) => row.outcomes["never-ask"]),
    ["allowed", "soft-warning", "allowed", "allowed", "paused"],
  );
});

test("all missing columns still emit every belt row as unverified requiring human approval", () => {
  const belt = makeMixedBelt();
  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {},
  });

  assert.deepEqual(grid.missingSettings, [
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  assert.equal(grid.rows.length, 5);
  assert.equal(grid.summary.differingRows, 0);
  assert.equal(grid.summary.anyHumanApprovalRequired, true);
  for (const row of grid.rows) {
    for (const setting of APPROVAL_TRANSITION_SETTINGS) {
      assert.equal(row.cells[setting].present, false);
      assert.equal(row.cells[setting].outcome, "unverified");
      assert.equal(row.cells[setting].requiresHumanApproval, true);
    }
  }
});

test("matches same-name skills strictly by repo and path and same-name tools by server and name", () => {
  const belt = {
    items: [
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_OLD,
      },
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/acme/skills",
        path: "beta",
        commit: COMMIT_NEW,
      },
      {
        kind: "tool",
        server: "srv-a",
        tools: [{ name: "ping", fingerprint: FP_A }],
      },
      {
        kind: "tool",
        server: "srv-b",
        tools: [{ name: "ping", fingerprint: FP_B }],
      },
    ],
  };

  const ev = makeEvidence("one-time", {
    itemId: "github.com/acme/skills/alpha",
    approvedVersion: COMMIT_OLD,
  });

  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "one-time": {
        evidence: ev,
        skillFacts: [
          {
            repo: "github.com/acme/skills",
            path: "beta",
            commit: COMMIT_NEW,
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence("one-time", {
              itemId: "github.com/acme/skills/beta",
              approvedVersion: COMMIT_OLD,
            }),
          },
          {
            repo: "github.com/acme/skills",
            path: "alpha",
            commit: COMMIT_OLD,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [
          {
            server: "srv-b",
            name: "ping",
            fingerprint: FP_B,
            isNewItem: true,
            scan: "passed",
          },
          {
            server: "srv-a",
            name: "ping",
            fingerprint: FP_A,
            isNewItem: false,
            scan: "passed",
            evidence: makeEvidence("one-time", {
              itemId: "srv-a/ping",
              approvedVersion: FP_A,
            }),
          },
        ],
      },
    },
  });

  assert.deepEqual(
    grid.rows.map((row) => [row.itemId, row.outcomes["one-time"]]),
    [
      ["github.com/acme/skills/alpha", "allowed"],
      ["github.com/acme/skills/beta", "approval-required"],
      ["srv-a/ping", "allowed"],
      ["srv-b/ping", "approval-required"],
    ],
  );
});

test("preserves incomplete facts as unverified and does not synthesize grants", () => {
  const belt = makeMixedBelt();
  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "one-time": {
        skillFacts: [
          {
            repo: "github.com/acme/skills",
            path: "skills/stable",
            commit: COMMIT_OLD,
            isNewItem: false,
            // scan omitted
          },
        ],
        toolFacts: [],
      },
      "one-time-plus-updates": {
        evidence: makeEvidence("one-time-plus-updates"),
        skillFacts: [],
        toolFacts: [
          {
            server: "srv-docs",
            name: "new_search",
            fingerprint: FP_A,
            isNewItem: true,
            scan: "passed",
          },
        ],
      },
      "never-ask": {
        // valid scope grant missing
        skillFacts: [
          {
            repo: "github.com/acme/skills",
            path: "skills/stable",
            commit: COMMIT_OLD,
            isNewItem: false,
            scan: "passed",
          },
        ],
        toolFacts: [],
      },
    },
  });

  const stable = grid.rows[0];
  assert.equal(stable.outcomes["one-time"], "unverified");
  assert.equal(stable.requiresHumanApproval["one-time"], true);
  assert.equal(stable.outcomes["one-time-plus-updates"], "unverified");
  assert.equal(stable.outcomes["never-ask"], "approval-required");
  assert.equal(stable.requiresHumanApproval["never-ask"], true);

  const newSearch = grid.rows[2];
  assert.equal(newSearch.outcomes["one-time"], "unverified");
  assert.equal(
    newSearch.outcomes["one-time-plus-updates"],
    "approval-required",
  );
  assert.equal(newSearch.outcomes["never-ask"], "unverified");
});

test("never mutates input objects or arrays and rejects invalid inputs", () => {
  const belt = makeMixedBelt();
  const columns = {
    "one-time": makeColumn("one-time"),
    "one-time-plus-updates": makeColumn("one-time-plus-updates"),
    "never-ask": makeColumn("never-ask"),
  };
  const before = JSON.stringify({ belt, columns });

  compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns,
  });

  assert.equal(JSON.stringify({ belt, columns }), before);

  assert.throws(() => compareApprovalVersionTransitions(null), TypeError);
  assert.throws(
    () =>
      compareApprovalVersionTransitions({
        belt: { items: null },
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        columns: {},
      }),
    TypeError,
  );
  assert.throws(
    () =>
      compareApprovalVersionTransitions({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        columns: null,
      }),
    TypeError,
  );
});

test("ignores malformed tool servers without shifting subsequent tool rows", () => {
  const belt = {
    items: [
      { kind: "tool", server: "bad", tools: null },
      { kind: "unknown" },
      {
        kind: "tool",
        server: "srv-ok",
        tools: [{ name: "check", fingerprint: FP_A }],
      },
    ],
  };

  const grid = compareApprovalVersionTransitions({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    columns: {
      "never-ask": {
        evidence: makeEvidence("never-ask", {
          observedVersions: [{ itemId: "srv-ok/check", version: FP_A }],
        }),
        skillFacts: [],
        toolFacts: [
          {
            server: "srv-ok",
            name: "check",
            fingerprint: FP_A,
            isNewItem: false,
            scan: "passed",
          },
        ],
      },
    },
  });

  assert.equal(grid.rows.length, 1);
  assert.equal(grid.rows[0].itemId, "srv-ok/check");
  assert.equal(grid.rows[0].outcomes["never-ask"], "allowed");
  assert.equal(grid.rows[0].outcomes["one-time"], "unverified");
  assert.equal(grid.rows[0].outcomes["one-time-plus-updates"], "unverified");
});
