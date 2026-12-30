import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/acme/mono-skills";
const SCOPE = "belt";
const SCOPE_ID = "belt:mono-skills";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";

function expectedItemId(repo, path) {
  return `${repo}/${path}`;
}

function makeEvidence(overrides = {}) {
  return Object.freeze({
    valid: true,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: Object.freeze(["load"]),
    ...overrides,
  });
}

function makeSkillItem(name, path, commit = COMMIT_A) {
  return Object.freeze({
    kind: "skill",
    name,
    repo: REPO,
    path,
    commit,
  });
}

function makeFact(path, commit = COMMIT_A, overrides = {}) {
  return Object.freeze({
    repo: REPO,
    path,
    commit,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function makeDirectDecision({
  operation = "load",
  setting = "one-time",
  itemId,
  currentVersion,
  isNewItem = false,
  scan = "passed",
  evidence,
}) {
  return decideApproval({
    operation,
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan,
    evidence,
  });
}

function assertMatchesDirect(actual, direct, expectedMeta) {
  assert.equal(Object.isFrozen(actual), true);
  assert.deepEqual(
    {
      kind: actual.kind,
      itemId: actual.itemId,
      name: actual.name,
      version: actual.version,
      repo: actual.repo,
      path: actual.path,
      server: actual.server,
    },
    expectedMeta,
  );
  assert.equal(actual.outcome, direct.outcome);
  assert.equal(actual.reason, direct.reason);
  assert.equal(actual.requiresHumanApproval, direct.requiresHumanApproval);
}

test("isolates exact one-time evidence to one folder when root and nested skills share a commit", () => {
  const approvedPath = "skills/alpha";
  const approvedId = expectedItemId(REPO, approvedPath);
  const belt = Object.freeze({
    items: Object.freeze([
      makeSkillItem("mono-root", ".", COMMIT_A),
      makeSkillItem("alpha", "skills/alpha", COMMIT_A),
      makeSkillItem("beta", "skills/beta", COMMIT_A),
    ]),
  });
  const sharedEvidence = makeEvidence({
    itemId: approvedId,
    approvedVersion: COMMIT_A,
  });
  const facts = Object.freeze([
    makeFact(".", COMMIT_A, { evidence: sharedEvidence }),
    makeFact("skills/alpha", COMMIT_A, { evidence: sharedEvidence }),
    makeFact("skills/beta", COMMIT_A, { evidence: sharedEvidence }),
  ]);

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: facts,
    toolFacts: Object.freeze([]),
  });

  assert.equal(Object.isFrozen(result), true);
  assert.equal(result.length, 3);

  for (let i = 0; i < belt.items.length; i += 1) {
    const item = belt.items[i];
    const itemId = expectedItemId(item.repo, item.path);
    const direct = makeDirectDecision({
      itemId,
      currentVersion: item.commit,
      evidence: sharedEvidence,
    });
    assertMatchesDirect(result[i], direct, {
      kind: "skill",
      itemId,
      name: item.name,
      version: item.commit,
      repo: item.repo,
      path: item.path,
      server: null,
    });
  }

  assert.deepEqual(
    result.map(({ itemId, outcome, requiresHumanApproval }) => [
      itemId,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [expectedItemId(REPO, "."), "approval-required", true],
      [expectedItemId(REPO, "skills/alpha"), "allowed", false],
      [expectedItemId(REPO, "skills/beta"), "approval-required", true],
    ],
  );
});

test("root-only one-time evidence does not authorize nested sibling folders", () => {
  const rootId = expectedItemId(REPO, ".");
  const belt = Object.freeze({
    items: Object.freeze([
      makeSkillItem("mono-root", ".", COMMIT_A),
      makeSkillItem("alpha", "skills/alpha", COMMIT_A),
      makeSkillItem("beta", "skills/beta", COMMIT_A),
    ]),
  });
  const rootEvidence = makeEvidence({
    itemId: rootId,
    approvedVersion: COMMIT_A,
  });
  const facts = Object.freeze([
    makeFact("skills/beta", COMMIT_A),
    makeFact(".", COMMIT_A, { evidence: rootEvidence }),
    makeFact("skills/alpha", COMMIT_A),
  ]);

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: facts,
    toolFacts: Object.freeze([]),
  });

  const expectedByPath = new Map([
    [
      ".",
      makeDirectDecision({
        itemId: expectedItemId(REPO, "."),
        currentVersion: COMMIT_A,
        evidence: rootEvidence,
      }),
    ],
    [
      "skills/alpha",
      makeDirectDecision({
        itemId: expectedItemId(REPO, "skills/alpha"),
        currentVersion: COMMIT_A,
        evidence: undefined,
      }),
    ],
    [
      "skills/beta",
      makeDirectDecision({
        itemId: expectedItemId(REPO, "skills/beta"),
        currentVersion: COMMIT_A,
        evidence: undefined,
      }),
    ],
  ]);

  for (const decision of result) {
    assertMatchesDirect(decision, expectedByPath.get(decision.path), {
      kind: "skill",
      itemId: expectedItemId(REPO, decision.path),
      name: decision.name,
      version: COMMIT_A,
      repo: REPO,
      path: decision.path,
      server: null,
    });
  }

  assert.deepEqual(
    result.map(({ path, outcome, requiresHumanApproval }) => [
      path,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [".", "allowed", false],
      ["skills/alpha", "approval-required", true],
      ["skills/beta", "approval-required", true],
    ],
  );
});

test("reordering belt entries and facts independently preserves per-folder identities and decisions", () => {
  const approvedId = expectedItemId(REPO, "skills/alpha");
  const alphaEvidence = makeEvidence({
    itemId: approvedId,
    approvedVersion: COMMIT_A,
  });
  const itemsByPath = new Map([
    [".", makeSkillItem("mono-root", ".", COMMIT_A)],
    ["skills/alpha", makeSkillItem("alpha", "skills/alpha", COMMIT_A)],
    ["skills/beta", makeSkillItem("beta", "skills/beta", COMMIT_A)],
  ]);
  const factsByPath = new Map([
    [
      ".",
      makeFact(".", COMMIT_A, {
        evidence: makeEvidence({
          itemId: expectedItemId(REPO, "."),
          valid: false,
        }),
      }),
    ],
    [
      "skills/alpha",
      makeFact("skills/alpha", COMMIT_A, { evidence: alphaEvidence }),
    ],
    [
      "skills/beta",
      makeFact("skills/beta", COMMIT_A, {
        evidence: makeEvidence({
          itemId: expectedItemId(REPO, "skills/beta"),
          approvedVersion: COMMIT_B,
        }),
      }),
    ],
  ]);

  const orders = [
    [".", "skills/alpha", "skills/beta"],
    ["skills/beta", ".", "skills/alpha"],
    ["skills/alpha", "skills/beta", "."],
  ];

  for (const beltOrder of orders) {
    for (const factOrder of orders) {
      const belt = Object.freeze({
        items: Object.freeze(beltOrder.map((path) => itemsByPath.get(path))),
      });
      const skillFacts = Object.freeze(
        factOrder.map((path) => factsByPath.get(path)),
      );

      const result = decideMixedBelt({
        belt,
        operation: "load",
        scope: SCOPE,
        scopeId: SCOPE_ID,
        setting: "one-time",
        skillFacts,
        toolFacts: Object.freeze([]),
      });

      assert.deepEqual(
        result.map((entry) => entry.path),
        beltOrder,
      );

      for (let i = 0; i < beltOrder.length; i += 1) {
        const path = beltOrder[i];
        const item = itemsByPath.get(path);
        const fact = factsByPath.get(path);
        const itemId = expectedItemId(REPO, path);
        const direct = makeDirectDecision({
          itemId,
          currentVersion: COMMIT_A,
          evidence: fact.evidence,
        });
        assertMatchesDirect(result[i], direct, {
          kind: "skill",
          itemId,
          name: item.name,
          version: COMMIT_A,
          repo: REPO,
          path,
          server: null,
        });
      }

      const byPath = Object.fromEntries(
        result.map((entry) => [
          entry.path,
          [entry.outcome, entry.requiresHumanApproval],
        ]),
      );
      assert.deepEqual(byPath, {
        ".": ["approval-required", true],
        "skills/alpha": ["allowed", false],
        "skills/beta": ["approval-required", true],
      });
    }
  }
});

test("moving one folder to a later commit only affects that folder while siblings stay pinned", () => {
  const alphaId = expectedItemId(REPO, "skills/alpha");
  const pinnedEvidence = makeEvidence({
    itemId: alphaId,
    approvedVersion: COMMIT_A,
  });

  const belt = Object.freeze({
    items: Object.freeze([
      makeSkillItem("mono-root", ".", COMMIT_A),
      makeSkillItem("alpha", "skills/alpha", COMMIT_B),
      makeSkillItem("beta", "skills/beta", COMMIT_A),
    ]),
  });

  // Case 1: fact for the moved folder matches the new commit, while approval stays at COMMIT_A.
  const movedResult = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: Object.freeze([
      makeFact("skills/beta", COMMIT_A, { evidence: pinnedEvidence }),
      makeFact("skills/alpha", COMMIT_B, { evidence: pinnedEvidence }),
      makeFact(".", COMMIT_A, { evidence: pinnedEvidence }),
    ]),
    toolFacts: Object.freeze([]),
  });

  for (let i = 0; i < belt.items.length; i += 1) {
    const item = belt.items[i];
    const itemId = expectedItemId(item.repo, item.path);
    const direct = makeDirectDecision({
      itemId,
      currentVersion: item.commit,
      evidence: pinnedEvidence,
    });
    assertMatchesDirect(movedResult[i], direct, {
      kind: "skill",
      itemId,
      name: item.name,
      version: item.commit,
      repo: item.repo,
      path: item.path,
      server: null,
    });
  }

  assert.deepEqual(
    movedResult.map(({ path, version, outcome, requiresHumanApproval }) => [
      path,
      version,
      outcome,
      requiresHumanApproval,
    ]),
    [
      [".", COMMIT_A, "approval-required", true],
      ["skills/alpha", COMMIT_B, "approval-required", true],
      ["skills/beta", COMMIT_A, "approval-required", true],
    ],
  );

  // Case 2: fact for the moved folder is still stale at COMMIT_A -> unverified, siblings unaffected.
  const staleResult = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: Object.freeze([
      makeFact("skills/alpha", COMMIT_A, { evidence: pinnedEvidence }),
      makeFact(".", COMMIT_A),
      makeFact("skills/beta", COMMIT_A, {
        evidence: makeEvidence({
          itemId: expectedItemId(REPO, "skills/beta"),
          approvedVersion: COMMIT_A,
        }),
      }),
    ]),
    toolFacts: Object.freeze([]),
  });

  assert.equal(staleResult[0].outcome, "approval-required");
  assert.equal(staleResult[0].requiresHumanApproval, true);
  assert.equal(staleResult[1].outcome, "unverified");
  assert.equal(staleResult[1].requiresHumanApproval, true);
  assert.match(staleResult[1].reason, /exact belt commit/);
  assertMatchesDirect(
    staleResult[2],
    makeDirectDecision({
      itemId: expectedItemId(REPO, "skills/beta"),
      currentVersion: COMMIT_A,
      evidence: makeEvidence({
        itemId: expectedItemId(REPO, "skills/beta"),
        approvedVersion: COMMIT_A,
      }),
    }),
    {
      kind: "skill",
      itemId: expectedItemId(REPO, "skills/beta"),
      name: "beta",
      version: COMMIT_A,
      repo: REPO,
      path: "skills/beta",
      server: null,
    },
  );
});

test("missing fact marks only that folder unverified while siblings match decideApproval", () => {
  const alphaId = expectedItemId(REPO, "skills/alpha");
  const alphaEvidence = makeEvidence({
    itemId: alphaId,
    approvedVersion: COMMIT_A,
  });
  const belt = Object.freeze({
    items: Object.freeze([
      makeSkillItem("mono-root", ".", COMMIT_A),
      makeSkillItem("alpha", "skills/alpha", COMMIT_A),
      makeSkillItem("beta", "skills/beta", COMMIT_A),
    ]),
  });

  const result = decideMixedBelt({
    belt,
    operation: "load",
    scope: SCOPE,
    scopeId: SCOPE_ID,
    setting: "one-time",
    skillFacts: Object.freeze([
      makeFact("skills/alpha", COMMIT_A, { evidence: alphaEvidence }),
      makeFact(".", COMMIT_A, { evidence: alphaEvidence }),
    ]),
    toolFacts: Object.freeze([]),
  });

  assertMatchesDirect(
    result[0],
    makeDirectDecision({
      itemId: expectedItemId(REPO, "."),
      currentVersion: COMMIT_A,
      evidence: alphaEvidence,
    }),
    {
      kind: "skill",
      itemId: expectedItemId(REPO, "."),
      name: "mono-root",
      version: COMMIT_A,
      repo: REPO,
      path: ".",
      server: null,
    },
  );
  assertMatchesDirect(
    result[1],
    makeDirectDecision({
      itemId: alphaId,
      currentVersion: COMMIT_A,
      evidence: alphaEvidence,
    }),
    {
      kind: "skill",
      itemId: alphaId,
      name: "alpha",
      version: COMMIT_A,
      repo: REPO,
      path: "skills/alpha",
      server: null,
    },
  );
  assert.equal(result[2].itemId, expectedItemId(REPO, "skills/beta"));
  assert.equal(result[2].outcome, "unverified");
  assert.equal(result[2].requiresHumanApproval, true);
  assert.match(result[2].reason, /missing/i);
});

test("failed scan status pauses only that folder across every approval setting", () => {
  const alphaId = expectedItemId(REPO, "skills/alpha");
  const betaId = expectedItemId(REPO, "skills/beta");
  const belt = Object.freeze({
    items: Object.freeze([
      makeSkillItem("mono-root", ".", COMMIT_A),
      makeSkillItem("alpha", "skills/alpha", COMMIT_A),
      makeSkillItem("beta", "skills/beta", COMMIT_A),
    ]),
  });

  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const scopeEvidence = makeEvidence({
      setting,
      itemId: setting === "never-ask" ? undefined : alphaId,
      approvedVersion: setting === "never-ask" ? undefined : COMMIT_A,
      observedVersions:
        setting === "never-ask"
          ? Object.freeze([
              Object.freeze({
                itemId: expectedItemId(REPO, "."),
                version: COMMIT_A,
              }),
              Object.freeze({ itemId: alphaId, version: COMMIT_A }),
              Object.freeze({ itemId: betaId, version: COMMIT_A }),
            ])
          : undefined,
    });
    const betaEvidence =
      setting === "never-ask"
        ? scopeEvidence
        : makeEvidence({
            setting,
            itemId: betaId,
            approvedVersion: COMMIT_A,
          });
    const rootEvidence =
      setting === "never-ask"
        ? scopeEvidence
        : makeEvidence({
            setting,
            itemId: expectedItemId(REPO, "."),
            approvedVersion: COMMIT_A,
          });

    const result = decideMixedBelt({
      belt,
      operation: "load",
      scope: SCOPE,
      scopeId: SCOPE_ID,
      setting,
      skillFacts: Object.freeze([
        makeFact("skills/beta", COMMIT_A, {
          scan: "passed",
          evidence: betaEvidence,
        }),
        makeFact("skills/alpha", COMMIT_A, {
          scan: "failed",
          evidence: scopeEvidence,
        }),
        makeFact(".", COMMIT_A, {
          scan: "passed",
          evidence: rootEvidence,
        }),
      ]),
      toolFacts: Object.freeze([]),
    });

    assertMatchesDirect(
      result[0],
      makeDirectDecision({
        setting,
        itemId: expectedItemId(REPO, "."),
        currentVersion: COMMIT_A,
        scan: "passed",
        evidence: rootEvidence,
      }),
      {
        kind: "skill",
        itemId: expectedItemId(REPO, "."),
        name: "mono-root",
        version: COMMIT_A,
        repo: REPO,
        path: ".",
        server: null,
      },
    );
    assertMatchesDirect(
      result[1],
      makeDirectDecision({
        setting,
        itemId: alphaId,
        currentVersion: COMMIT_A,
        scan: "failed",
        evidence: scopeEvidence,
      }),
      {
        kind: "skill",
        itemId: alphaId,
        name: "alpha",
        version: COMMIT_A,
        repo: REPO,
        path: "skills/alpha",
        server: null,
      },
    );
    assertMatchesDirect(
      result[2],
      makeDirectDecision({
        setting,
        itemId: betaId,
        currentVersion: COMMIT_A,
        scan: "passed",
        evidence: betaEvidence,
      }),
      {
        kind: "skill",
        itemId: betaId,
        name: "beta",
        version: COMMIT_A,
        repo: REPO,
        path: "skills/beta",
        server: null,
      },
    );

    assert.deepEqual(
      result.map(({ path, outcome, requiresHumanApproval }) => [
        path,
        outcome,
        requiresHumanApproval,
      ]),
      [
        [".", "allowed", false],
        ["skills/alpha", "paused", true],
        ["skills/beta", "allowed", false],
      ],
      setting,
    );
  }
});
