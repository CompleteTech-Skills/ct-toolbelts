import test from "node:test";
import assert from "node:assert/strict";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"1".repeat(64)}`;
const FP_B = `sha256:${"2".repeat(64)}`;

function evidence(overrides = {}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    operations: ["download", "load", "unload", "search"],
    itemId: "github.com/acme/skills/alpha",
    approvedVersion: COMMIT_A,
    ...overrides,
  };
}

function mixedBelt() {
  return {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "server-a",
        tools: [
          { name: "run", fingerprint: FP_A },
          { name: "read", fingerprint: FP_B },
        ],
      },
      {
        kind: "skill",
        name: "beta",
        repo: "github.com/acme/skills",
        path: "nested/beta",
        commit: COMMIT_B,
      },
    ],
  };
}

function skillFacts() {
  return [
    {
      repo: "github.com/acme/skills",
      path: "nested/beta",
      commit: COMMIT_B,
      isNewItem: false,
      scan: "passed",
    },
    {
      repo: "github.com/acme/skills",
      path: "alpha",
      commit: COMMIT_A,
      isNewItem: false,
      scan: "passed",
    },
  ];
}

function toolFacts() {
  return [
    {
      server: "server-a",
      name: "read",
      fingerprint: FP_B,
      isNewItem: false,
      scan: "passed",
    },
    {
      server: "server-a",
      name: "run",
      fingerprint: FP_A,
      isNewItem: false,
      scan: "passed",
    },
  ];
}

test("returns decisions in belt order and pairs shuffled facts by full identity", () => {
  const result = decideMixedBelt({
    belt: mixedBelt(),
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: evidence(),
    skillFacts: skillFacts(),
    toolFacts: toolFacts(),
  });
  assert.deepEqual(
    result.map(({ kind, itemId, outcome }) => [kind, itemId, outcome]),
    [
      ["skill", "github.com/acme/skills/alpha", "allowed"],
      ["tool", "server-a/run", "approval-required"],
      ["tool", "server-a/read", "approval-required"],
      ["skill", "github.com/acme/skills/nested/beta", "approval-required"],
    ],
  );
  assert.equal(Object.isFrozen(result), true);
  assert.ok(result.every(Object.isFrozen));
});

test("keeps same-name skills in different paths separate and rejects changed commits", () => {
  const belt = {
    items: [
      {
        kind: "skill",
        name: "same",
        repo: "github.com/acme/skills",
        path: "one",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "same",
        repo: "github.com/acme/skills",
        path: "two",
        commit: COMMIT_B,
      },
    ],
  };
  const [first, second] = decideMixedBelt({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: evidence({
      itemId: "github.com/acme/skills/one",
      approvedVersion: COMMIT_A,
    }),
    skillFacts: [
      {
        repo: "github.com/acme/skills",
        path: "two",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: "github.com/acme/skills",
        path: "one",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
    toolFacts: [],
  });
  assert.equal(first.outcome, "allowed");
  assert.equal(second.outcome, "unverified");
  assert.match(second.reason, /exact belt commit/);
});

test("a new tool uses the approval setting while a changed tool checks its fingerprint", () => {
  const belt = {
    items: [
      {
        kind: "tool",
        server: "srv",
        tools: [
          { name: "old", fingerprint: FP_B },
          { name: "added", fingerprint: FP_A },
        ],
      },
    ],
  };
  const outcomes = {};
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const ev = evidence({
      setting,
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: "srv/old", version: FP_A }],
      operations: ["load"],
    });
    const result = decideMixedBelt({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting,
      evidence: ev,
      skillFacts: [],
      toolFacts: [
        {
          server: "srv",
          name: "added",
          fingerprint: FP_A,
          isNewItem: true,
          scan: "passed",
        },
        {
          server: "srv",
          name: "old",
          fingerprint: FP_B,
          isNewItem: false,
          scan: "passed",
          evidence:
            setting === "never-ask"
              ? ev
              : evidence({
                  setting,
                  itemId: "srv/old",
                  approvedVersion: FP_A,
                  operations: ["load"],
                }),
        },
      ],
    });
    outcomes[setting] = result.map((item) => item.outcome);
  }
  assert.deepEqual(outcomes, {
    "one-time": ["approval-required", "approval-required"],
    "one-time-plus-updates": ["soft-warning", "approval-required"],
    "never-ask": ["soft-warning", "allowed"],
  });
  const [mismatch] = decideMixedBelt({
    belt: {
      items: [
        {
          kind: "tool",
          server: "srv",
          tools: [{ name: "old", fingerprint: FP_B }],
        },
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: evidence({ setting: "never-ask" }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "old",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  assert.equal(mismatch.outcome, "unverified");
});

test("checks each operation against its own evidence", () => {
  for (const operation of ["search", "download", "load", "unload"]) {
    const result = decideMixedBelt({
      belt: {
        items: [
          {
            kind: "skill",
            name: "alpha",
            repo: "github.com/acme/skills",
            path: "alpha",
            commit: COMMIT_A,
          },
        ],
      },
      operation,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time",
      evidence: evidence({ operations: ["load"] }),
      skillFacts: [
        {
          repo: "github.com/acme/skills",
          path: "alpha",
          commit: COMMIT_A,
          isNewItem: false,
          scan: "passed",
        },
      ],
      toolFacts: [],
    });
    assert.equal(
      result[0].outcome,
      operation === "load" ? "allowed" : "approval-required",
      operation,
    );
  }
});

test("incomplete and ambiguous facts remain unverified", () => {
  const belt = {
    items: [
      {
        kind: "skill",
        name: "alpha",
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
      },
    ],
  };
  const base = {
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: evidence({ setting: "never-ask" }),
    toolFacts: [],
  };
  for (const skillFacts of [
    [],
    [
      {
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
    ],
    [
      {
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
        isNewItem: false,
      },
    ],
  ]) {
    assert.equal(
      decideMixedBelt({ ...base, skillFacts })[0].outcome,
      "unverified",
    );
  }
});

test("failed scan evidence pauses skills and tools under every setting", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const result = decideMixedBelt({
      belt: {
        items: [
          {
            kind: "skill",
            name: "alpha",
            repo: "github.com/acme/skills",
            path: "alpha",
            commit: COMMIT_A,
          },
          {
            kind: "tool",
            server: "srv",
            tools: [{ name: "run", fingerprint: FP_A }],
          },
        ],
      },
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting,
      evidence: evidence({ setting }),
      skillFacts: [
        {
          repo: "github.com/acme/skills",
          path: "alpha",
          commit: COMMIT_A,
          scan: "failed",
        },
      ],
      toolFacts: [
        { server: "srv", name: "run", fingerprint: FP_A, scan: "failed" },
      ],
    });
    assert.deepEqual(
      result.map((item) => item.outcome),
      ["paused", "paused"],
      setting,
    );
  }
});

test("malformed tool servers do not shift later tool decisions", () => {
  const result = decideMixedBelt({
    belt: {
      items: [
        { kind: "tool", server: "bad", tools: null },
        { kind: "also-bad", server: "bad" },
        {
          kind: "tool",
          server: "srv",
          tools: [
            { name: "first", fingerprint: FP_A },
            { name: "second", fingerprint: FP_B },
          ],
        },
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: evidence({ itemId: "srv/first", approvedVersion: FP_A }),
    skillFacts: [],
    toolFacts: [
      {
        server: "srv",
        name: "first",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "second",
        fingerprint: FP_B,
        isNewItem: false,
        scan: "passed",
      },
    ],
  });
  assert.deepEqual(
    result.map(({ itemId, outcome }) => [itemId, outcome]),
    [
      ["srv/first", "allowed"],
      ["srv/second", "approval-required"],
    ],
  );
});

test("duplicate exact-version facts keep failed scans paused", () => {
  const result = decideMixedBelt({
    belt: {
      items: [
        {
          kind: "skill",
          name: "alpha",
          repo: "github.com/acme/skills",
          path: "alpha",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: "srv",
          tools: [{ name: "run", fingerprint: FP_A }],
        },
      ],
    },
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: evidence({ setting: "never-ask" }),
    skillFacts: [
      {
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        repo: "github.com/acme/skills",
        path: "alpha",
        commit: COMMIT_A,
        isNewItem: false,
        scan: "failed",
      },
    ],
    toolFacts: [
      {
        server: "srv",
        name: "run",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "passed",
      },
      {
        server: "srv",
        name: "run",
        fingerprint: FP_A,
        isNewItem: false,
        scan: "failed",
      },
    ],
  });
  assert.deepEqual(
    result.map(({ outcome }) => outcome),
    ["paused", "paused"],
  );
});

test("search approvals do not require per-item skill or tool facts", () => {
  const result = decideMixedBelt({
    belt: {
      items: [
        {
          kind: "skill",
          name: "alpha",
          repo: "github.com/acme/skills",
          path: "alpha",
          commit: COMMIT_A,
        },
        {
          kind: "tool",
          server: "srv",
          tools: [{ name: "run", fingerprint: FP_A }],
        },
      ],
    },
    operation: "search",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: evidence({ operations: ["search"] }),
    skillFacts: [],
    toolFacts: [],
  });
  assert.deepEqual(
    result.map(({ outcome }) => outcome),
    ["allowed", "allowed"],
  );
});
