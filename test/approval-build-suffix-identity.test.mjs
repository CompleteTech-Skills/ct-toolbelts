import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const ITEM_ID = "skill:release-check";
const SIMILAR_ITEM_ID = "skill:release-check-extra";
const SCOPE_ID = "belt:release-kit";
const OTHER_SCOPE_ID = "belt:release-kit-copy";
const VERSION_ALPHA = "1.2.3+build.alpha";
const VERSION_BETA = "1.2.3+build.beta";
const VERSION_LEADING_ZERO = "1.2.3+build.01";
const VERSION_NO_ZERO = "1.2.3+build.1";

function freezeOperations(list) {
  return Object.freeze([...list]);
}

function freezeObserved(entries) {
  return Object.freeze(entries.map((entry) => Object.freeze({ ...entry })));
}

function makeEvidence(overrides = {}) {
  const value = {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    operations: freezeOperations(["load"]),
    itemId: ITEM_ID,
    approvedVersion: VERSION_ALPHA,
    ...overrides,
  };
  if (Array.isArray(value.operations) && !Object.isFrozen(value.operations)) {
    value.operations = freezeOperations(value.operations);
  }
  if (
    Array.isArray(value.observedVersions) &&
    !Object.isFrozen(value.observedVersions)
  ) {
    value.observedVersions = freezeObserved(value.observedVersions);
  }
  return Object.freeze(value);
}

function makeFacts(overrides = {}) {
  return Object.freeze({
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time",
    itemId: ITEM_ID,
    currentVersion: VERSION_ALPHA,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  });
}

function assertDecision(decision, expectedOutcome, expectedHumanApproval, msg) {
  assert.equal(Object.isFrozen(decision), true, `${msg}: decision frozen`);
  assert.equal(decision.outcome, expectedOutcome, `${msg}: outcome`);
  assert.equal(
    decision.requiresHumanApproval,
    expectedHumanApproval,
    `${msg}: requiresHumanApproval`,
  );
  assert.equal(typeof decision.reason, "string", `${msg}: reason is string`);
  assert.ok(decision.reason.length > 0, `${msg}: reason non-empty`);
}

test("one-time preserves full version including build metadata", () => {
  for (const operation of ["download", "load"]) {
    const evidence = makeEvidence({
      setting: "one-time",
      operations: [operation],
      approvedVersion: VERSION_ALPHA,
    });

    const exact = decideApproval(
      makeFacts({
        operation,
        setting: "one-time",
        currentVersion: VERSION_ALPHA,
        evidence,
      }),
    );
    assertDecision(exact, "allowed", false, `${operation} exact match`);

    const changedBuild = decideApproval(
      makeFacts({
        operation,
        setting: "one-time",
        currentVersion: VERSION_BETA,
        evidence,
      }),
    );
    assertDecision(
      changedBuild,
      "approval-required",
      true,
      `${operation} build metadata changed`,
    );

    const reversedBuild = decideApproval(
      makeFacts({
        operation,
        setting: "one-time",
        currentVersion: VERSION_ALPHA,
        evidence: makeEvidence({
          setting: "one-time",
          operations: [operation],
          approvedVersion: VERSION_BETA,
        }),
      }),
    );
    assertDecision(
      reversedBuild,
      "approval-required",
      true,
      `${operation} reversed build metadata`,
    );

    const leadingZeroDiff = decideApproval(
      makeFacts({
        operation,
        setting: "one-time",
        currentVersion: VERSION_NO_ZERO,
        evidence: makeEvidence({
          setting: "one-time",
          operations: [operation],
          approvedVersion: VERSION_LEADING_ZERO,
        }),
      }),
    );
    assertDecision(
      leadingZeroDiff,
      "approval-required",
      true,
      `${operation} leading zero in build metadata differs`,
    );
  }
});

test("update settings allow exact build match and emit soft warning on build metadata change", () => {
  for (const operation of ["download", "load"]) {
    const updateEvidence = makeEvidence({
      setting: "one-time-plus-updates",
      operations: [operation],
      approvedVersion: VERSION_ALPHA,
    });

    assertDecision(
      decideApproval(
        makeFacts({
          operation,
          setting: "one-time-plus-updates",
          currentVersion: VERSION_ALPHA,
          evidence: updateEvidence,
        }),
      ),
      "allowed",
      false,
      `${operation} one-time-plus-updates exact match`,
    );

    assertDecision(
      decideApproval(
        makeFacts({
          operation,
          setting: "one-time-plus-updates",
          currentVersion: VERSION_BETA,
          evidence: updateEvidence,
        }),
      ),
      "soft-warning",
      false,
      `${operation} one-time-plus-updates build metadata change`,
    );

    const scopeEvidence = makeEvidence({
      setting: "never-ask",
      operations: [operation],
      itemId: undefined,
      approvedVersion: undefined,
      observedVersions: [{ itemId: ITEM_ID, version: VERSION_ALPHA }],
    });

    assertDecision(
      decideApproval(
        makeFacts({
          operation,
          setting: "never-ask",
          currentVersion: VERSION_ALPHA,
          evidence: scopeEvidence,
        }),
      ),
      "allowed",
      false,
      `${operation} never-ask exact observed match`,
    );

    assertDecision(
      decideApproval(
        makeFacts({
          operation,
          setting: "never-ask",
          currentVersion: VERSION_BETA,
          evidence: scopeEvidence,
        }),
      ),
      "soft-warning",
      false,
      `${operation} never-ask build metadata change`,
    );
  }
});

test("changing only the operation requires approval", () => {
  const cases = [
    {
      setting: "one-time",
      approvedOp: "load",
      requestedOp: "download",
      version: VERSION_ALPHA,
    },
    {
      setting: "one-time",
      approvedOp: "download",
      requestedOp: "load",
      version: VERSION_ALPHA,
    },
    {
      setting: "one-time",
      approvedOp: "load",
      requestedOp: "unload",
      version: VERSION_ALPHA,
    },
    {
      setting: "one-time-plus-updates",
      approvedOp: "load",
      requestedOp: "download",
      version: VERSION_BETA,
    },
    {
      setting: "one-time-plus-updates",
      approvedOp: "download",
      requestedOp: "load",
      version: VERSION_BETA,
    },
    {
      setting: "never-ask",
      approvedOp: "download",
      requestedOp: "load",
      version: VERSION_BETA,
    },
    {
      setting: "never-ask",
      approvedOp: "load",
      requestedOp: "unload",
      version: VERSION_BETA,
    },
  ];

  for (const { setting, approvedOp, requestedOp, version } of cases) {
    const evidence = makeEvidence({
      setting,
      operations: [approvedOp],
      itemId: setting === "never-ask" ? undefined : ITEM_ID,
      approvedVersion: setting === "never-ask" ? undefined : VERSION_ALPHA,
      observedVersions:
        setting === "never-ask"
          ? [{ itemId: ITEM_ID, version: VERSION_ALPHA }]
          : undefined,
    });
    const decision = decideApproval(
      makeFacts({
        setting,
        operation: requestedOp,
        currentVersion: version,
        evidence,
      }),
    );
    assertDecision(
      decision,
      "approval-required",
      true,
      `${setting}: ${approvedOp} grant does not authorize ${requestedOp}`,
    );
  }
});

test("changing only the scope kind or scopeId requires approval", () => {
  for (const setting of ["one-time", "one-time-plus-updates", "never-ask"]) {
    const evidence = makeEvidence({
      scope: "belt",
      scopeId: SCOPE_ID,
      setting,
      operations: ["load"],
      itemId: setting === "never-ask" ? undefined : ITEM_ID,
      approvedVersion: setting === "never-ask" ? undefined : VERSION_ALPHA,
      observedVersions:
        setting === "never-ask"
          ? [{ itemId: ITEM_ID, version: VERSION_ALPHA }]
          : undefined,
    });

    for (const scope of ["provider", "source", "organization"]) {
      const decision = decideApproval(
        makeFacts({
          scope,
          scopeId: SCOPE_ID,
          setting,
          operation: "load",
          currentVersion: VERSION_ALPHA,
          evidence,
        }),
      );
      assertDecision(
        decision,
        "approval-required",
        true,
        `${setting}: belt grant does not authorize ${scope} scope`,
      );
    }

    const otherScopeIdDecision = decideApproval(
      makeFacts({
        scope: "belt",
        scopeId: OTHER_SCOPE_ID,
        setting,
        operation: "load",
        currentVersion: VERSION_ALPHA,
        evidence,
      }),
    );
    assertDecision(
      otherScopeIdDecision,
      "approval-required",
      true,
      `${setting}: ${SCOPE_ID} grant does not authorize ${OTHER_SCOPE_ID}`,
    );
  }
});

test("scope observation for a similarly named item neither authorizes nor masks the requested item", () => {
  const onlySimilar = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [{ itemId: SIMILAR_ITEM_ID, version: VERSION_ALPHA }],
  });

  for (const currentVersion of [VERSION_ALPHA, VERSION_BETA]) {
    assertDecision(
      decideApproval(
        makeFacts({
          setting: "never-ask",
          currentVersion,
          evidence: onlySimilar,
        }),
      ),
      "unverified",
      true,
      `similar item alone cannot authorize ${currentVersion}`,
    );
  }

  const exactWithChangedSimilar = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: SIMILAR_ITEM_ID, version: VERSION_BETA },
      { itemId: ITEM_ID, version: VERSION_ALPHA },
    ],
  });
  assertDecision(
    decideApproval(
      makeFacts({
        setting: "never-ask",
        currentVersion: VERSION_ALPHA,
        evidence: exactWithChangedSimilar,
      }),
    ),
    "allowed",
    false,
    "similar item at different build does not affect exact match",
  );

  const changedWithMatchingSimilar = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: SIMILAR_ITEM_ID, version: VERSION_BETA },
      { itemId: ITEM_ID, version: VERSION_ALPHA },
    ],
  });
  assertDecision(
    decideApproval(
      makeFacts({
        setting: "never-ask",
        currentVersion: VERSION_BETA,
        evidence: changedWithMatchingSimilar,
      }),
    ),
    "soft-warning",
    false,
    "similar item at requested build does not mask requested item update",
  );
});

test("ambiguous and missing version evidence cannot authorize the request", () => {
  const ambiguousPair = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM_ID, version: VERSION_ALPHA },
      { itemId: ITEM_ID, version: VERSION_BETA },
    ],
  });
  assertDecision(
    decideApproval(
      makeFacts({
        setting: "never-ask",
        currentVersion: VERSION_ALPHA,
        evidence: ambiguousPair,
      }),
    ),
    "unverified",
    true,
    "ambiguous build pair for requested item is unverified",
  );

  const duplicateSameBuild = makeEvidence({
    setting: "never-ask",
    operations: ["load"],
    itemId: undefined,
    approvedVersion: undefined,
    observedVersions: [
      { itemId: ITEM_ID, version: VERSION_ALPHA },
      { itemId: ITEM_ID, version: VERSION_ALPHA },
    ],
  });
  assertDecision(
    decideApproval(
      makeFacts({
        setting: "never-ask",
        currentVersion: VERSION_ALPHA,
        evidence: duplicateSameBuild,
      }),
    ),
    "unverified",
    true,
    "duplicate observed entries for requested item are unverified",
  );

  const missingEvidence = decideApproval(
    makeFacts({
      setting: "one-time",
      currentVersion: VERSION_ALPHA,
      evidence: undefined,
    }),
  );
  assertDecision(
    missingEvidence,
    "approval-required",
    true,
    "missing evidence requires approval",
  );

  const missingVersion = decideApproval(
    makeFacts({
      setting: "one-time",
      currentVersion: VERSION_ALPHA,
      evidence: makeEvidence({
        setting: "one-time",
        approvedVersion: undefined,
      }),
    }),
  );
  assertDecision(
    missingVersion,
    "unverified",
    true,
    "missing approved version is unverified",
  );
});
