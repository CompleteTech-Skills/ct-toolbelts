import test from "node:test";
import assert from "node:assert/strict";
import { decideNamedTools } from "../packages/core/src/named-tool-decisions.ts";

const FP_A1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_A2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_B1 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_C1 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return Object.freeze(value);
}

function makeEvidence(overrides = {}) {
  return deepFreeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    operations: ["download", "load"],
    itemId: "alpha/search",
    approvedVersion: FP_A1,
    ...overrides,
  });
}

function makeMixedBelt() {
  return deepFreeze({
    items: [
      {
        kind: "skill",
        name: "ignored-skill",
        repo: "github.com/example-org/skills",
        path: "skills/ignored",
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
      {
        kind: "tool",
        server: "zeta",
        package: "npm:@example-org/zeta@1.0.0",
        tools: [
          { name: "run", fingerprint: FP_C1 },
          { name: "search", fingerprint: FP_B1 },
        ],
      },
      {
        kind: "tool",
        server: "alpha",
        package: "npm:@example-org/alpha@1.0.0",
        tools: [{ name: "search", fingerprint: FP_A1 }],
      },
    ],
  });
}

test("expands grouped tool entries in input order and ignores skills", () => {
  const result = decideNamedTools({
    belt: makeMixedBelt(),
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    toolFacts: deepFreeze([
      {
        server: "alpha",
        name: "search",
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          itemId: "alpha/search",
          approvedVersion: FP_A1,
        }),
      },
      {
        server: "zeta",
        name: "search",
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({
          itemId: "zeta/search",
          approvedVersion: FP_B1,
        }),
      },
      {
        server: "zeta",
        name: "run",
        isNewItem: false,
        scan: "passed",
        evidence: makeEvidence({ itemId: "zeta/run", approvedVersion: FP_C1 }),
      },
    ]),
  });

  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(
    result.map((entry) => ({
      server: entry.server,
      name: entry.name,
      itemId: entry.itemId,
      fingerprint: entry.fingerprint,
      outcome: entry.outcome,
      requiresHumanApproval: entry.requiresHumanApproval,
    })),
    [
      {
        server: "zeta",
        name: "run",
        itemId: "zeta/run",
        fingerprint: FP_C1,
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        server: "zeta",
        name: "search",
        itemId: "zeta/search",
        fingerprint: FP_B1,
        outcome: "allowed",
        requiresHumanApproval: false,
      },
      {
        server: "alpha",
        name: "search",
        itemId: "alpha/search",
        fingerprint: FP_A1,
        outcome: "allowed",
        requiresHumanApproval: false,
      },
    ],
  );
  for (const entry of result) {
    assert.equal(Object.isFrozen(entry), true);
    assert.deepEqual(Object.keys(entry).sort(), [
      "fingerprint",
      "itemId",
      "name",
      "outcome",
      "reason",
      "requiresHumanApproval",
      "server",
    ]);
  }
});

test("keeps identical tool names on different servers isolated", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "server-one",
        tools: [{ name: "fetch", fingerprint: FP_A1 }],
      },
      {
        kind: "tool",
        server: "server-two",
        tools: [{ name: "fetch", fingerprint: FP_A1 }],
      },
    ],
  });

  const result = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence({
      itemId: "server-one/fetch",
      approvedVersion: FP_A1,
    }),
    toolFacts: deepFreeze([
      { server: "server-one", name: "fetch", isNewItem: false, scan: "passed" },
      { server: "server-two", name: "fetch", isNewItem: false, scan: "passed" },
    ]),
  });

  assert.equal(result[0].itemId, "server-one/fetch");
  assert.equal(result[0].outcome, "allowed");
  assert.equal(result[0].requiresHumanApproval, false);

  assert.equal(result[1].itemId, "server-two/fetch");
  assert.equal(result[1].outcome, "approval-required");
  assert.equal(result[1].requiresHumanApproval, true);
});

test("handles changed versions according to the approval setting", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "search", fingerprint: FP_A2 }],
      },
    ],
  });
  const toolFacts = deepFreeze([
    { server: "alpha", name: "search", isNewItem: false, scan: "passed" },
  ]);

  const cases = [
    {
      setting: "one-time",
      evidence: makeEvidence({
        setting: "one-time",
        itemId: "alpha/search",
        approvedVersion: FP_A1,
      }),
      expected: "approval-required",
      requiresHumanApproval: true,
    },
    {
      setting: "one-time-plus-updates",
      evidence: makeEvidence({
        setting: "one-time-plus-updates",
        itemId: "alpha/search",
        approvedVersion: FP_A1,
      }),
      expected: "soft-warning",
      requiresHumanApproval: false,
    },
    {
      setting: "never-ask",
      evidence: makeEvidence({
        setting: "never-ask",
        itemId: undefined,
        approvedVersion: undefined,
        observedVersions: [{ itemId: "alpha/search", version: FP_A1 }],
      }),
      expected: "soft-warning",
      requiresHumanApproval: false,
    },
  ];

  for (const item of cases) {
    const [decision] = decideNamedTools({
      belt,
      operation: "load",
      scope: "belt",
      scopeId: "belt:demo",
      setting: item.setting,
      evidence: item.evidence,
      toolFacts,
    });
    assert.equal(decision.outcome, item.expected, item.setting);
    assert.equal(
      decision.requiresHumanApproval,
      item.requiresHumanApproval,
      item.setting,
    );
    assert.equal(decision.fingerprint, FP_A2);
  }
});

test("handles a newly added sibling alongside an existing approved tool", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [
          { name: "existing", fingerprint: FP_A1 },
          { name: "sibling", fingerprint: FP_B1 },
        ],
      },
    ],
  });
  const toolFacts = deepFreeze([
    { server: "alpha", name: "existing", isNewItem: false, scan: "passed" },
    { server: "alpha", name: "sibling", isNewItem: true, scan: "passed" },
  ]);

  const oneTime = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence({
      setting: "one-time",
      itemId: "alpha/existing",
      approvedVersion: FP_A1,
    }),
    toolFacts,
  });
  assert.equal(oneTime[0].outcome, "allowed");
  assert.equal(oneTime[1].outcome, "approval-required");

  const withUpdates = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    evidence: makeEvidence({
      setting: "one-time-plus-updates",
      itemId: "alpha/existing",
      approvedVersion: FP_A1,
    }),
    toolFacts,
  });
  assert.equal(withUpdates[0].outcome, "allowed");
  assert.equal(withUpdates[1].outcome, "approval-required");

  const neverAsk = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: "alpha/existing", version: FP_A1 }],
    }),
    toolFacts,
  });
  assert.equal(neverAsk[0].outcome, "allowed");
  assert.equal(neverAsk[1].outcome, "allowed");
});

test("rejects mismatched operations across search, download, load, and unload", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "search", fingerprint: FP_A1 }],
      },
    ],
  });
  const operations = ["search", "download", "load", "unload"];

  for (const operation of operations) {
    for (const approved of operations) {
      const [decision] = decideNamedTools({
        belt,
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting: "one-time",
        evidence: makeEvidence({
          operations: [approved],
          itemId: "alpha/search",
          approvedVersion: FP_A1,
        }),
        toolFacts: deepFreeze([
          {
            server: "alpha",
            name: "search",
            isNewItem: false,
            scan: "passed",
          },
        ]),
      });
      assert.equal(
        decision.outcome,
        operation === approved ? "allowed" : "approval-required",
        `${operation} with ${approved} grant`,
      );
    }
  }
});

test("pauses failed scan results under every setting", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "search", fingerprint: FP_A1 }],
      },
    ],
  });
  const settings = ["one-time", "one-time-plus-updates", "never-ask"];

  for (const setting of settings) {
    for (const operation of ["download", "load"]) {
      const [decision] = decideNamedTools({
        belt,
        operation,
        scope: "belt",
        scopeId: "belt:demo",
        setting,
        evidence: makeEvidence({
          setting,
          operations: ["download", "load"],
          itemId: setting === "never-ask" ? undefined : "alpha/search",
          approvedVersion: setting === "never-ask" ? undefined : FP_A1,
        }),
        toolFacts: deepFreeze([
          {
            server: "alpha",
            name: "search",
            isNewItem: false,
            scan: "failed",
          },
        ]),
      });
      assert.equal(decision.outcome, "paused", `${setting}/${operation}`);
      assert.equal(decision.requiresHumanApproval, true);
    }
  }
});

test("keeps incomplete and ambiguous cases unresolved", () => {
  const belt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [{ name: "search", fingerprint: FP_A1 }],
      },
    ],
  });

  // Missing tool fact on non-search operations
  for (const operation of ["download", "load", "unload"]) {
    const [decision] = decideNamedTools({
      belt,
      operation,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "never-ask",
      evidence: makeEvidence({
        setting: "never-ask",
        itemId: undefined,
        approvedVersion: undefined,
        operations: [operation],
      }),
      toolFacts: deepFreeze([]),
    });
    assert.equal(decision.outcome, "unverified", operation);
    assert.equal(decision.requiresHumanApproval, true);
  }

  // Omitted scan on download and load stays unverified (not silently "missing")
  for (const operation of ["download", "load"]) {
    const [decision] = decideNamedTools({
      belt,
      operation,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time",
      evidence: makeEvidence(),
      toolFacts: deepFreeze([
        { server: "alpha", name: "search", isNewItem: false },
      ]),
    });
    assert.equal(decision.outcome, "unverified", operation);
    assert.equal(decision.requiresHumanApproval, true);
  }

  // Explicit scan: "missing" is allowed through on download (before retrieval)
  const [downloadBeforeScan] = decideNamedTools({
    belt,
    operation: "download",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      {
        server: "alpha",
        name: "search",
        isNewItem: false,
        scan: "missing",
      },
    ]),
  });
  assert.equal(downloadBeforeScan.outcome, "allowed");

  // Explicit scan: "missing" on load stays unverified
  const [loadMissingScan] = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      {
        server: "alpha",
        name: "search",
        isNewItem: false,
        scan: "missing",
      },
    ]),
  });
  assert.equal(loadMissingScan.outcome, "unverified");

  // Missing isNewItem stays unverified
  const [missingStatus] = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      { server: "alpha", name: "search", scan: "passed" },
    ]),
  });
  assert.equal(missingStatus.outcome, "unverified");

  // Duplicate tool facts stay unverified
  const [duplicateFacts] = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      { server: "alpha", name: "search", isNewItem: false, scan: "passed" },
      { server: "alpha", name: "search", isNewItem: true, scan: "passed" },
    ]),
  });
  assert.equal(duplicateFacts.outcome, "unverified");

  // Duplicate tool facts where one failed scan still pause
  const [duplicateFailedFact] = decideNamedTools({
    belt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "never-ask",
    evidence: makeEvidence({
      setting: "never-ask",
      itemId: undefined,
      approvedVersion: undefined,
    }),
    toolFacts: deepFreeze([
      { server: "alpha", name: "search", isNewItem: false, scan: "passed" },
      { server: "alpha", name: "search", isNewItem: false, scan: "failed" },
    ]),
  });
  assert.equal(duplicateFailedFact.outcome, "paused");

  // Duplicate server/name identity in belt stays unverified for every entry
  const duplicateBelt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha",
        tools: [
          { name: "search", fingerprint: FP_A1 },
          { name: "search", fingerprint: FP_A2 },
        ],
      },
    ],
  });
  const duplicateResult = decideNamedTools({
    belt: duplicateBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      { server: "alpha", name: "search", isNewItem: false, scan: "passed" },
    ]),
  });
  assert.equal(duplicateResult.length, 2);
  assert.equal(duplicateResult[0].outcome, "unverified");
  assert.equal(duplicateResult[1].outcome, "unverified");

  // Malformed identities (slash, whitespace padding, missing fingerprint) stay unverified
  const malformedBelt = deepFreeze({
    items: [
      {
        kind: "tool",
        server: "alpha/beta",
        tools: [{ name: "run", fingerprint: FP_A1 }],
      },
      {
        kind: "tool",
        server: "alpha",
        tools: [
          { name: "bad/name", fingerprint: FP_A1 },
          { name: "padded ", fingerprint: FP_A1 },
          { name: "blankfp", fingerprint: "   " },
        ],
      },
    ],
  });
  const malformedResult = decideNamedTools({
    belt: malformedBelt,
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    toolFacts: deepFreeze([]),
  });
  assert.equal(malformedResult.length, 4);
  for (const entry of malformedResult) {
    assert.equal(entry.outcome, "unverified");
    assert.equal(entry.requiresHumanApproval, true);
  }

  // Invalid operation stays unverified
  const [invalidOp] = decideNamedTools({
    belt,
    operation: "execute",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    evidence: makeEvidence(),
    toolFacts: deepFreeze([
      { server: "alpha", name: "search", isNewItem: false, scan: "passed" },
    ]),
  });
  assert.equal(invalidOp.outcome, "unverified");

  // Malformed belt input throws TypeError
  assert.throws(
    () =>
      decideNamedTools({
        belt: null,
        operation: "load",
        scope: "belt",
        scopeId: "belt:demo",
        setting: "one-time",
        toolFacts: [],
      }),
    TypeError,
  );
});

test("returns an empty frozen array for a belt without tool entries", () => {
  const result = decideNamedTools({
    belt: deepFreeze({
      items: [
        {
          kind: "skill",
          name: "only-skill",
          repo: "github.com/example-org/skills",
          path: "skills/only",
          commit: "0123456789abcdef0123456789abcdef01234567",
        },
      ],
    }),
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    toolFacts: deepFreeze([]),
  });
  assert.deepEqual(result, []);
  assert.equal(Object.isFrozen(result), true);
});
