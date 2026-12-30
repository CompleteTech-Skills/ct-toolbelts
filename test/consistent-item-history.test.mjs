import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

function makeFacts(overrides = {}) {
  return Object.freeze({
    operation: "load",
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    itemId: "skill:target",
    currentVersion: "v1",
    isNewItem: true,
    scan: "passed",
    ...overrides,
  });
}

function makeEvidence(overrides = {}) {
  return Object.freeze({
    valid: true,
    scope: "belt",
    scopeId: "belt:alpha",
    setting: "never-ask",
    operations: Object.freeze(["download", "load"]),
    ...overrides,
  });
}

test("new item already present in observedVersions is unresolved for download and load", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const scopeId = `${scope}:alpha`;
    for (const [operation, scan] of [
      ["download", "missing"],
      ["download", "passed"],
      ["load", "passed"],
    ]) {
      for (const currentVersion of ["v1", "v2"]) {
        const observedVersions = Object.freeze([
          Object.freeze({ itemId: "skill:sibling", version: "v3" }),
          Object.freeze({ itemId: "skill:target", version: "v1" }),
        ]);
        const evidence = makeEvidence({ scope, scopeId, observedVersions });
        const facts = makeFacts({
          operation,
          scope,
          scopeId,
          scan,
          currentVersion,
          isNewItem: true,
          evidence,
        });
        const result = decideApproval(facts);
        assert.equal(
          result.outcome,
          "unverified",
          `${scope}/${operation}/${scan}/${currentVersion}`,
        );
        assert.equal(result.requiresHumanApproval, true);
        assert.ok(result.reason.length > 0);
        assert.deepEqual(observedVersions, [
          { itemId: "skill:sibling", version: "v3" },
          { itemId: "skill:target", version: "v1" },
        ]);
      }
    }
  }
});

test("repeated target records in observedVersions are ambiguous for new and existing items", () => {
  const repeatedCases = [
    [
      { itemId: "skill:target", version: "v1" },
      { itemId: "skill:target", version: "v1" },
    ],
    [
      { itemId: "skill:target", version: "v1" },
      { itemId: "skill:target", version: "v2" },
    ],
  ];
  for (const operation of ["download", "load"]) {
    const scan = operation === "download" ? "missing" : "passed";
    for (const isNewItem of [true, false]) {
      for (const observedVersions of repeatedCases) {
        const result = decideApproval(
          makeFacts({
            operation,
            scan,
            isNewItem,
            evidence: makeEvidence({ observedVersions }),
          }),
        );
        assert.equal(
          result.outcome,
          "unverified",
          `${operation}/new=${isNewItem}`,
        );
        assert.equal(result.requiresHumanApproval, true);
        assert.match(result.reason, /ambiguous/i);
      }
    }
  }
});

test("malformed observedVersions entries are rejected for download and load", () => {
  const sparse = [];
  sparse.length = 1;
  const malformedHistories = [
    null,
    "skill:target@v1",
    { itemId: "skill:target", version: "v1" },
    [null],
    [undefined],
    ["bad"],
    sparse,
    [{ itemId: "", version: "v1" }],
    [{ itemId: "   ", version: "v1" }],
    [{ itemId: "skill:target", version: "" }],
    [{ itemId: "skill:target", version: "   " }],
    [{ itemId: "skill:sibling", version: "v1" }, { itemId: "skill:target" }],
  ];
  for (const operation of ["download", "load"]) {
    const scan = operation === "download" ? "missing" : "passed";
    for (const isNewItem of [true, false]) {
      for (const observedVersions of malformedHistories) {
        const result = decideApproval(
          makeFacts({
            operation,
            scan,
            isNewItem,
            evidence: makeEvidence({ observedVersions }),
          }),
        );
        assert.equal(
          result.outcome,
          "unverified",
          `${operation}/new=${isNewItem}`,
        );
        assert.equal(result.requiresHumanApproval, true);
        assert.match(result.reason, /invalid/i);
      }
    }
  }
});

test("genuine new sibling is allowed for download and load", () => {
  const histories = [[], [{ itemId: "skill:sibling", version: "v3" }]];
  for (const observedVersions of histories) {
    for (const [operation, scan, operations] of [
      ["download", "missing", ["download", "load"]],
      ["download", "missing", ["load"]],
      ["download", "passed", ["download"]],
      ["load", "passed", ["load"]],
    ]) {
      const result = decideApproval(
        makeFacts({
          operation,
          scan,
          itemId: "skill:new-sibling",
          isNewItem: true,
          evidence: makeEvidence({ operations, observedVersions }),
        }),
      );
      assert.equal(
        result.outcome,
        "allowed",
        `${operation}/${scan}/${operations.join(",")}`,
      );
      assert.equal(result.requiresHumanApproval, false);
    }
  }
});

test("ordinary covered update warns and matching version allows for download and load", () => {
  const observedVersions = [{ itemId: "skill:target", version: "v1" }];
  for (const [operation, scan] of [
    ["download", "missing"],
    ["download", "passed"],
    ["load", "passed"],
  ]) {
    const evidence = makeEvidence({ observedVersions });
    const same = decideApproval(
      makeFacts({
        operation,
        scan,
        currentVersion: "v1",
        isNewItem: false,
        evidence,
      }),
    );
    assert.equal(same.outcome, "allowed", `${operation}/${scan}/same`);
    assert.equal(same.requiresHumanApproval, false);

    const updated = decideApproval(
      makeFacts({
        operation,
        scan,
        currentVersion: "v2",
        isNewItem: false,
        evidence,
      }),
    );
    assert.equal(
      updated.outcome,
      "soft-warning",
      `${operation}/${scan}/updated`,
    );
    assert.equal(updated.requiresHumanApproval, false);
  }
});

test("failed scan keeps paused precedence over inconsistent observedVersions", () => {
  const badHistories = [
    null,
    [{ itemId: "skill:target", version: "v1" }],
    [
      { itemId: "skill:target", version: "v1" },
      { itemId: "skill:target", version: "v2" },
    ],
  ];
  for (const operation of ["download", "load"]) {
    for (const observedVersions of badHistories) {
      const result = decideApproval(
        makeFacts({
          operation,
          scan: "failed",
          isNewItem: true,
          evidence: makeEvidence({ observedVersions }),
        }),
      );
      assert.equal(result.outcome, "paused", operation);
      assert.equal(result.requiresHumanApproval, true);
    }
  }
});

test("operation boundaries remain intact when observedVersions is supplied", () => {
  const malformed = [{ itemId: "skill:target", version: "" }];
  for (const operation of ["search", "unload"]) {
    const result = decideApproval(
      makeFacts({
        operation,
        scan: "missing",
        currentVersion: "",
        isNewItem: true,
        evidence: makeEvidence({
          operations: [operation],
          observedVersions: malformed,
        }),
      }),
    );
    assert.equal(result.outcome, "allowed", operation);
    assert.equal(result.requiresHumanApproval, false);
  }

  const loadWithDownloadOnly = decideApproval(
    makeFacts({
      operation: "load",
      scan: "passed",
      isNewItem: true,
      evidence: makeEvidence({
        operations: ["download"],
        observedVersions: [{ itemId: "skill:target", version: "v1" }],
      }),
    }),
  );
  assert.equal(loadWithDownloadOnly.outcome, "approval-required");
  assert.equal(loadWithDownloadOnly.requiresHumanApproval, true);

  const downloadWithLoadOnly = decideApproval(
    makeFacts({
      operation: "download",
      scan: "missing",
      isNewItem: true,
      evidence: makeEvidence({
        operations: ["load"],
        observedVersions: [{ itemId: "skill:target", version: "v1" }],
      }),
    }),
  );
  assert.equal(downloadWithLoadOnly.outcome, "unverified");
  assert.equal(downloadWithLoadOnly.requiresHumanApproval, true);
});

test("disabled scanner rejects inconsistent observedVersions but keeps explicit match", () => {
  const contradictory = decideApproval(
    makeFacts({
      operation: "load",
      scan: "disabled",
      isNewItem: true,
      evidence: makeEvidence({
        itemId: "skill:target",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:target", version: "v1" }],
      }),
    }),
  );
  assert.equal(contradictory.outcome, "unverified");
  assert.equal(contradictory.requiresHumanApproval, true);

  const malformed = decideApproval(
    makeFacts({
      operation: "load",
      scan: "disabled",
      isNewItem: false,
      evidence: makeEvidence({
        itemId: "skill:target",
        approvedVersion: "v1",
        observedVersions: "not-an-array",
      }),
    }),
  );
  assert.equal(malformed.outcome, "unverified");
  assert.equal(malformed.requiresHumanApproval, true);

  const explicit = decideApproval(
    makeFacts({
      operation: "load",
      scan: "disabled",
      isNewItem: false,
      evidence: makeEvidence({
        itemId: "skill:target",
        approvedVersion: "v1",
        observedVersions: [{ itemId: "skill:target", version: "v1" }],
      }),
    }),
  );
  assert.equal(explicit.outcome, "allowed");
  assert.equal(explicit.requiresHumanApproval, false);
});
