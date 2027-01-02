import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalSettingImpact } from "../packages/core/src/approval-setting-impact-grid.ts";

function makeEvidence({
  scope = "belt",
  scopeId = "belt:alpha",
  setting,
  itemId,
  approvedVersion,
  observedVersions,
  operations = ["load"],
}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    ...(itemId === undefined ? {} : { itemId }),
    ...(approvedVersion === undefined ? {} : { approvedVersion }),
    ...(observedVersions === undefined ? {} : { observedVersions }),
  };
}

function directDecision(scope, scopeId, setting, operation, snapshot) {
  const common = {
    scope,
    scopeId,
    setting,
    evidence: snapshot?.evidence,
  };
  const facts =
    operation.operation === "search"
      ? {
          ...common,
          operation: "search",
          ...(operation.itemId === undefined
            ? {}
            : { itemId: operation.itemId }),
          ...(operation.currentVersion === undefined
            ? {}
            : { currentVersion: operation.currentVersion }),
          ...(operation.isNewItem === undefined
            ? {}
            : { isNewItem: operation.isNewItem }),
          ...(operation.scan === undefined ? {} : { scan: operation.scan }),
        }
      : {
          ...common,
          operation: operation.operation,
          itemId: operation.itemId ?? "",
          currentVersion: operation.currentVersion ?? "",
          isNewItem: operation.isNewItem,
          scan: operation.scan ?? "missing",
        };
  return decideApproval(facts);
}

function assertMatchesDecideApproval(input, grid) {
  assert.equal(grid.cells.length, input.alternatives.length);
  for (const [altIndex, alt] of input.alternatives.entries()) {
    const cell = grid.cells[altIndex];
    assert.equal(cell.alternativeId, alt.id);
    assert.equal(cell.setting, alt.setting);
    assert.equal(cell.results.length, input.operations.length);
    for (const [opIndex, op] of input.operations.entries()) {
      const snapshot = alt.evidence.find(
        (entry) => entry.operationId === op.id,
      );
      const expected = directDecision(
        input.scope,
        input.scopeId,
        alt.setting,
        op,
        snapshot,
      );
      assert.equal(cell.results[opIndex].operationId, op.id);
      assert.equal(cell.results[opIndex].revisionId, op.revisionId);
      assert.equal(cell.results[opIndex].operation, op.operation);
      assert.deepEqual(cell.results[opIndex].decision, expected);
    }
  }
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) {
      deepFreeze(child);
    }
  }
  return value;
}

const badIdentifiers = [
  ["absent", undefined],
  ["empty", ""],
  ["spaces", "   "],
  ["tabs-and-newlines", "\t\n\r "],
  ["non-string", 42],
];

test("refuses absent, blank, and non-string operation ids and prevents undefined Map matching", () => {
  const sentinel = "DO-NOT-PRINT-EVIDENCE-TOKEN";
  for (const [label, badId] of badIdentifiers) {
    const op = {
      ...(badId === undefined ? {} : { id: badId }),
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    };
    const snapshot = {
      ...(badId === undefined ? {} : { operationId: badId }),
      evidence: makeEvidence({
        scopeId: sentinel,
        setting: "one-time",
        itemId: "skill:a",
        approvedVersion: "v1",
      }),
    };
    assert.throws(
      () =>
        compareApprovalSettingImpact({
          scope: "belt",
          scopeId: "belt:alpha",
          operations: [
            {
              id: "op-valid",
              revisionId: "rev-0",
              operation: "search",
            },
            op,
          ],
          alternatives: [
            {
              id: "alt-once",
              setting: "one-time",
              evidence: [snapshot],
            },
          ],
        }),
      (err) => {
        assert.ok(err instanceof TypeError, `${label}: expected TypeError`);
        assert.match(err.message, /operations\[1\]/);
        assert.ok(!err.message.includes(sentinel));
        return true;
      },
      `operation id case: ${label}`,
    );
  }
});

test("refuses absent, blank, and non-string revision ids with offending position", () => {
  for (const [label, badRevision] of badIdentifiers) {
    const op = {
      id: "op-1",
      ...(badRevision === undefined ? {} : { revisionId: badRevision }),
      operation: "download",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    };
    assert.throws(
      () =>
        compareApprovalSettingImpact({
          scope: "belt",
          scopeId: "belt:alpha",
          operations: [op],
          alternatives: [{ id: "alt-once", setting: "one-time", evidence: [] }],
        }),
      (err) => {
        assert.ok(err instanceof TypeError, `${label}: expected TypeError`);
        assert.match(err.message, /operations\[0\]/);
        assert.match(err.message, /revision/i);
        return true;
      },
      `revision id case: ${label}`,
    );
  }
});

test("refuses absent, blank, and non-string alternative ids across reordered alternatives", () => {
  const operations = [
    {
      id: "op-1",
      revisionId: "rev-1",
      operation: "search",
    },
  ];
  const validAlt = {
    id: "alt-valid",
    setting: "one-time",
    evidence: [
      {
        operationId: "op-1",
        evidence: makeEvidence({
          setting: "one-time",
          operations: ["search"],
        }),
      },
    ],
  };

  for (const [label, badId] of badIdentifiers) {
    const badAlt = {
      ...(badId === undefined ? {} : { id: badId }),
      setting: "never-ask",
      evidence: [
        {
          operationId: "op-1",
          evidence: makeEvidence({
            scopeId: "SECRET-SCOPE-REF",
            setting: "never-ask",
            operations: ["search"],
          }),
        },
      ],
    };

    for (const [orderLabel, alternatives, expectedIndex] of [
      ["bad-first", [badAlt, validAlt], 0],
      ["bad-second", [validAlt, badAlt], 1],
    ]) {
      assert.throws(
        () =>
          compareApprovalSettingImpact({
            scope: "belt",
            scopeId: "belt:alpha",
            operations,
            alternatives,
          }),
        (err) => {
          assert.ok(err instanceof TypeError);
          assert.match(
            err.message,
            new RegExp(`alternatives\\[${expectedIndex}\\]`),
          );
          assert.ok(!err.message.includes("SECRET-SCOPE-REF"));
          return true;
        },
        `alternative id ${label} (${orderLabel})`,
      );
    }
  }
});

test("refuses absent, blank, and non-string snapshot operationIds interleaved with valid ones", () => {
  const operations = [
    {
      id: "op-1",
      revisionId: "rev-1",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "op-2",
      revisionId: "rev-1",
      operation: "unload",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const validBefore = {
    operationId: "op-1",
    evidence: makeEvidence({
      setting: "one-time",
      itemId: "skill:a",
      approvedVersion: "v1",
      operations: ["load"],
    }),
  };
  const validAfter = {
    operationId: "op-2",
    evidence: makeEvidence({
      setting: "one-time",
      itemId: "skill:a",
      approvedVersion: "v1",
      operations: ["unload"],
    }),
  };

  for (const [label, badOpId] of badIdentifiers) {
    const badSnap = {
      ...(badOpId === undefined ? {} : { operationId: badOpId }),
      evidence: makeEvidence({
        scopeId: "PRIVATE-SNAP-MARKER",
        setting: "one-time",
        itemId: "skill:a",
        approvedVersion: "v999",
        operations: ["load"],
      }),
    };
    const alternatives = [
      { id: "alt-clean", setting: "one-time-plus-updates", evidence: [] },
      {
        id: "alt-interleaved",
        setting: "one-time",
        evidence: [validBefore, badSnap, validAfter],
      },
    ];
    assert.throws(
      () =>
        compareApprovalSettingImpact({
          scope: "belt",
          scopeId: "belt:alpha",
          operations,
          alternatives,
        }),
      (err) => {
        assert.ok(err instanceof TypeError);
        assert.match(err.message, /alternatives\[1\]\.evidence\[1\]/);
        assert.ok(!err.message.includes("PRIVATE-SNAP-MARKER"));
        assert.ok(!err.message.includes("v999"));
        return true;
      },
      `snapshot operationId case: ${label}`,
    );
  }
});

test("refuses sparse array holes in operations, alternatives, and evidence", () => {
  const sparseOps = new Array(1);
  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:alpha",
        operations: sparseOps,
        alternatives: [{ id: "alt-1", setting: "one-time", evidence: [] }],
      }),
    (err) => {
      assert.ok(err instanceof TypeError);
      assert.match(err.message, /operations\[0\]/);
      return true;
    },
  );

  const sparseAlts = new Array(1);
  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:alpha",
        operations: [{ id: "op-1", revisionId: "rev-1", operation: "search" }],
        alternatives: sparseAlts,
      }),
    (err) => {
      assert.ok(err instanceof TypeError);
      assert.match(err.message, /alternatives\[0\]/);
      return true;
    },
  );

  const sparseEvidence = new Array(1);
  assert.throws(
    () =>
      compareApprovalSettingImpact({
        scope: "belt",
        scopeId: "belt:alpha",
        operations: [{ id: "op-1", revisionId: "rev-1", operation: "search" }],
        alternatives: [
          { id: "alt-1", setting: "one-time", evidence: sparseEvidence },
        ],
      }),
    (err) => {
      assert.ok(err instanceof TypeError);
      assert.match(err.message, /alternatives\[0\]\.evidence\[0\]/);
      return true;
    },
  );
});

test("keeps distinct valid identifiers exact and allows repeated revision labels", () => {
  const scope = "belt";
  const scopeId = "belt:alpha";
  const operations = [
    {
      id: "op-1",
      revisionId: "rev-shared",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: " op-1 ",
      revisionId: "rev-shared",
      operation: "load",
      itemId: "skill:a",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];
  const alternatives = [
    {
      id: "alt",
      setting: "one-time",
      evidence: [
        {
          operationId: "op-1",
          evidence: makeEvidence({
            setting: "one-time",
            itemId: "skill:a",
            approvedVersion: "v1",
            operations: ["load"],
          }),
        },
        {
          operationId: " op-1 ",
          evidence: makeEvidence({
            setting: "one-time",
            itemId: "skill:a",
            approvedVersion: "v2",
            operations: ["load"],
          }),
        },
      ],
    },
    {
      id: " alt ",
      setting: "one-time-plus-updates",
      evidence: [
        {
          operationId: "op-1",
          evidence: makeEvidence({
            setting: "one-time-plus-updates",
            itemId: "skill:a",
            approvedVersion: "v1",
            operations: ["load"],
          }),
        },
        {
          operationId: " op-1 ",
          evidence: makeEvidence({
            setting: "one-time-plus-updates",
            itemId: "skill:a",
            approvedVersion: "v1",
            operations: ["load"],
          }),
        },
      ],
    },
  ];
  const input = deepFreeze({ scope, scopeId, operations, alternatives });
  const grid = compareApprovalSettingImpact(input);

  assertMatchesDecideApproval(input, grid);
  assert.equal(grid.cells[0].results[0].decision.outcome, "allowed");
  assert.equal(grid.cells[0].results[1].decision.outcome, "allowed");
  assert.equal(grid.cells[1].results[0].decision.outcome, "allowed");
  assert.equal(grid.cells[1].results[1].decision.outcome, "soft-warning");
  assert.equal(grid.firstDivergence?.operationId, " op-1 ");
  assert.equal(grid.firstDivergence?.revisionId, "rev-shared");
});

test("repeated attempts across all four operations with interleaved missing evidence, warnings, pauses, and reordered alternatives match decideApproval", () => {
  const scope = "belt";
  const scopeId = "belt:alpha";
  const operations = [
    {
      id: "search-1",
      revisionId: "rev-1",
      operation: "search",
    },
    {
      id: "search-2",
      revisionId: "rev-1",
      operation: "search",
    },
    {
      id: "download-1",
      revisionId: "rev-2",
      operation: "download",
      itemId: "skill:doc",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "download-2",
      revisionId: "rev-2",
      operation: "download",
      itemId: "skill:doc",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "download-pause",
      revisionId: "rev-3",
      operation: "download",
      itemId: "skill:doc",
      currentVersion: "v3",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "load-1",
      revisionId: "rev-3",
      operation: "load",
      itemId: "skill:doc",
      currentVersion: "v1",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-update",
      revisionId: "rev-4",
      operation: "load",
      itemId: "skill:doc",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "load-pause",
      revisionId: "rev-4",
      operation: "load",
      itemId: "skill:doc",
      currentVersion: "v3",
      isNewItem: false,
      scan: "failed",
    },
    {
      id: "unload-1",
      revisionId: "rev-5",
      operation: "unload",
      itemId: "skill:doc",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
    {
      id: "unload-2",
      revisionId: "rev-5",
      operation: "unload",
      itemId: "skill:doc",
      currentVersion: "v2",
      isNewItem: false,
      scan: "passed",
    },
  ];

  const altOnce = {
    id: "once",
    setting: "one-time",
    evidence: [
      {
        operationId: "search-1",
        evidence: makeEvidence({
          setting: "one-time",
          operations: ["search"],
        }),
      },
      // search-2 intentionally omitted
      {
        operationId: "download-1",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "download-2",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      // download-pause intentionally has explicit undefined evidence
      { operationId: "download-pause", evidence: undefined },
      {
        operationId: "load-1",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "load-update",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "load-pause",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v3",
          operations: ["load"],
        }),
      },
      {
        operationId: "unload-1",
        evidence: makeEvidence({
          setting: "one-time",
          itemId: "skill:doc",
          approvedVersion: "v2",
          operations: ["unload"],
        }),
      },
      // unload-2 intentionally omitted
    ],
  };

  const altUpdates = {
    id: "updates",
    setting: "one-time-plus-updates",
    evidence: [
      {
        operationId: "search-1",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          operations: ["search"],
        }),
      },
      {
        operationId: "search-2",
        evidence: undefined,
      },
      {
        operationId: "download-1",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "download-2",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["download"],
        }),
      },
      {
        operationId: "load-1",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "load-update",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v1",
          operations: ["load"],
        }),
      },
      {
        operationId: "load-pause",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v3",
          operations: ["load"],
        }),
      },
      {
        operationId: "unload-1",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v2",
          operations: ["unload"],
        }),
      },
      {
        operationId: "unload-2",
        evidence: makeEvidence({
          setting: "one-time-plus-updates",
          itemId: "skill:doc",
          approvedVersion: "v2",
          operations: ["unload"],
        }),
      },
    ],
  };

  const altNever = {
    id: "never",
    setting: "never-ask",
    evidence: [
      {
        operationId: "search-1",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["search"],
        }),
      },
      {
        operationId: "search-2",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["search"],
        }),
      },
      {
        operationId: "download-1",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v1" }],
          operations: ["download"],
        }),
      },
      {
        operationId: "download-2",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v1" }],
          operations: ["download"],
        }),
      },
      {
        operationId: "download-pause",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v3" }],
          operations: ["download"],
        }),
      },
      {
        operationId: "load-1",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v1" }],
          operations: ["load"],
        }),
      },
      {
        operationId: "load-update",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v1" }],
          operations: ["load"],
        }),
      },
      {
        operationId: "load-pause",
        evidence: makeEvidence({
          setting: "never-ask",
          observedVersions: [{ itemId: "skill:doc", version: "v3" }],
          operations: ["load"],
        }),
      },
      {
        operationId: "unload-1",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["unload"],
        }),
      },
      {
        operationId: "unload-2",
        evidence: makeEvidence({
          setting: "never-ask",
          operations: ["unload"],
        }),
      },
    ],
  };

  const forwardInput = deepFreeze({
    scope,
    scopeId,
    operations,
    alternatives: [altOnce, altUpdates, altNever],
  });
  const reverseInput = deepFreeze({
    scope,
    scopeId,
    operations,
    alternatives: [altNever, altUpdates, altOnce],
  });

  const forwardGrid = compareApprovalSettingImpact(forwardInput);
  const reverseGrid = compareApprovalSettingImpact(reverseInput);

  assertMatchesDecideApproval(forwardInput, forwardGrid);
  assertMatchesDecideApproval(reverseInput, reverseGrid);

  assert.deepEqual(forwardGrid.summaries, [
    {
      id: "once",
      setting: "one-time",
      questions: 4,
      warnings: 0,
      pauses: 2,
      unverified: 0,
    },
    {
      id: "updates",
      setting: "one-time-plus-updates",
      questions: 1,
      warnings: 2,
      pauses: 2,
      unverified: 0,
    },
    {
      id: "never",
      setting: "never-ask",
      questions: 0,
      warnings: 2,
      pauses: 2,
      unverified: 0,
    },
  ]);

  assert.deepEqual(reverseGrid.summaries, [...forwardGrid.summaries].reverse());
  assert.deepEqual(
    reverseGrid.firstDivergence?.outcomes,
    [...forwardGrid.firstDivergence.outcomes].reverse(),
  );
  assert.equal(forwardGrid.firstDivergence?.operationId, "search-2");
});
