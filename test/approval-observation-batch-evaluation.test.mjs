import assert from "node:assert/strict";
import test from "node:test";
import {
  decideApproval,
  decideApprovalBatch,
} from "../packages/core/src/approval-decisions.ts";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const V1 = "1".repeat(40);
const V2 = "2".repeat(40);
const V3 = "3".repeat(40);

function makeNeverAskEvidence({
  scope = "belt",
  scopeId = "belt:batch-scope",
  operations = ["search", "download", "load", "unload"],
  observedVersions,
  valid = true,
  itemId,
  approvedVersion,
} = {}) {
  return deepFreeze({
    valid,
    scope,
    scopeId,
    setting: "never-ask",
    operations,
    ...(itemId !== undefined ? { itemId } : {}),
    ...(approvedVersion !== undefined ? { approvedVersion } : {}),
    ...(observedVersions !== undefined ? { observedVersions } : {}),
  });
}

function compareWithScalar(evidence, items, label) {
  const batch = decideApprovalBatch(evidence, items);
  assert.equal(Object.isFrozen(batch), true, `${label}: batch array is frozen`);
  assert.equal(batch.length, items.length, `${label}: batch length matches`);
  for (let index = 0; index < items.length; index += 1) {
    const scalar = decideApproval({ ...items[index], evidence });
    assert.equal(
      Object.isFrozen(batch[index]),
      true,
      `${label}[${index}]: item decision is frozen`,
    );
    assert.deepStrictEqual(
      batch[index],
      scalar,
      `${label}[${index}]: matches scalar decideApproval`,
    );
  }
  return batch;
}

test("batch matches scalar decisions across mixed operations, states, and observations", () => {
  const observedVersions = deepFreeze([
    { itemId: "item:same", version: V1 },
    { itemId: "item:changed", version: V1 },
    { itemId: "item:dup-diff", version: V1 },
    { itemId: "item:dup-diff", version: V2 },
    { itemId: "item:dup-same", version: V1 },
    { itemId: "item:dup-same", version: V1 },
    { itemId: "__proto__", version: V1 },
    { itemId: "constructor", version: V2 },
    { itemId: "toString", version: V3 },
  ]);

  const evidence = makeNeverAskEvidence({ observedVersions });

  const items = deepFreeze([
    // Search without item identity.
    {
      operation: "search",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
    },
    // Returning item with unique matching version.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:same",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    // Returning item with unique changed version (soft-warning).
    {
      operation: "download",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:changed",
      currentVersion: V2,
      isNewItem: false,
      scan: "passed",
    },
    // Returning item absent from observedVersions.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:absent",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    // Duplicate observations with differing versions.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:dup-diff",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    // Duplicate observations with identical versions.
    {
      operation: "download",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:dup-same",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    // New item under never-ask scope.
    {
      operation: "download",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:new",
      currentVersion: V1,
      isNewItem: true,
      scan: "missing",
    },
    // Failed scan always pauses even for ambiguous items.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:dup-diff",
      currentVersion: V1,
      isNewItem: false,
      scan: "failed",
    },
    // Disabled scan requires explicit item/version approval.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:same",
      currentVersion: V1,
      isNewItem: false,
      scan: "disabled",
    },
    // Unload does not inspect observedVersions.
    {
      operation: "unload",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:dup-diff",
      currentVersion: "",
      isNewItem: false,
      scan: "missing",
    },
    // Missing scan on load is unverified.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "item:same",
      currentVersion: V1,
      isNewItem: false,
      scan: "missing",
    },
    // Prototype-named itemIds are handled safely by Map.
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "__proto__",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "constructor",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:batch-scope",
      setting: "never-ask",
      itemId: "toString",
      currentVersion: V3,
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const batch = compareWithScalar(evidence, items, "mixed");
  assert.deepStrictEqual(
    batch.map((d) => d.outcome),
    [
      "allowed",
      "allowed",
      "soft-warning",
      "unverified",
      "unverified",
      "unverified",
      "allowed",
      "paused",
      "approval-required",
      "allowed",
      "unverified",
      "allowed",
      "soft-warning",
      "allowed",
    ],
  );

  // Order preservation when items are reversed.
  const reversed = deepFreeze([...items].reverse());
  const reversedBatch = compareWithScalar(evidence, reversed, "reversed");
  assert.deepStrictEqual(reversedBatch, [...batch].reverse());
});

test("empty batch returns a frozen empty array", () => {
  const result = decideApprovalBatch(makeNeverAskEvidence(), []);
  assert.equal(Object.isFrozen(result), true);
  assert.deepStrictEqual(result, []);
});

test("missing evidence and non-matching scopes fail closed and stay isolated", () => {
  const items = deepFreeze([
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:beta",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "provider",
      scopeId: "belt:alpha",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "skill",
      scopeId: "item:one",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:alpha",
      setting: "one-time",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
  ]);

  // Undefined evidence.
  const missing = compareWithScalar(undefined, items, "undefined-evidence");
  assert.deepStrictEqual(
    missing.map((d) => d.outcome),
    [
      "approval-required",
      "approval-required",
      "approval-required",
      "unverified",
      "approval-required",
    ],
  );

  // Evidence for belt:alpha does not leak into belt:beta or provider:belt:alpha.
  const alphaEvidence = makeNeverAskEvidence({
    scope: "belt",
    scopeId: "belt:alpha",
    observedVersions: [{ itemId: "item:one", version: V1 }],
  });
  const alphaResult = compareWithScalar(alphaEvidence, items, "alpha-only");
  assert.deepStrictEqual(
    alphaResult.map((d) => d.outcome),
    [
      "allowed",
      "approval-required",
      "approval-required",
      "unverified",
      "approval-required",
    ],
  );
});

test("malformed observedVersions matches scalar invalid outcome for returning items while failed scans still pause", () => {
  const sparse = new Array(2);
  sparse[1] = { itemId: "item:one", version: V1 };

  const malformedValues = [
    "not-an-array",
    sparse,
    [{ itemId: "item:one", version: V1 }, null],
    [
      { itemId: "item:one", version: V1 },
      { itemId: "   ", version: V1 },
    ],
    [
      { itemId: "item:one", version: V1 },
      { itemId: "item:two", version: "" },
    ],
  ];

  const items = deepFreeze([
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:malformed",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "failed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:malformed",
      setting: "never-ask",
      itemId: "item:one",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
    {
      operation: "download",
      scope: "belt",
      scopeId: "belt:malformed",
      setting: "never-ask",
      itemId: "item:new",
      currentVersion: V1,
      isNewItem: true,
      scan: "missing",
    },
  ]);

  for (const observedVersions of malformedValues) {
    const evidence = makeNeverAskEvidence({
      scopeId: "belt:malformed",
      observedVersions,
    });
    const batch = compareWithScalar(evidence, items, "malformed");
    assert.deepStrictEqual(
      batch.map((d) => d.outcome),
      ["paused", "unverified", "allowed"],
    );
    assert.equal(batch[1].reason, "Observed item versions are invalid.");
  }
});

test("observation array and property reads are bounded per batch call", () => {
  const observationCount = 12;
  const itemCount = 20;
  const rawObservations = Array.from({ length: observationCount }, (_, i) => ({
    itemId: `item:${i}`,
    version: i % 2 === 0 ? V1 : V2,
  }));

  let indexReads = 0;
  const instrumentedObservations = new Proxy(rawObservations, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        indexReads += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  let propertyReads = 0;
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:bounded",
    setting: "never-ask",
    operations: Object.freeze(["download", "load"]),
    get observedVersions() {
      propertyReads += 1;
      return instrumentedObservations;
    },
  };

  const returningItems = Array.from({ length: itemCount }, (_, i) =>
    Object.freeze({
      operation: i % 2 === 0 ? "load" : "download",
      scope: "belt",
      scopeId: "belt:bounded",
      setting: "never-ask",
      itemId: `item:${i % observationCount}`,
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    }),
  );

  const batch = decideApprovalBatch(evidence, returningItems);
  assert.equal(propertyReads, 1, "observedVersions property is read once");
  assert.equal(
    indexReads,
    observationCount,
    "each observation index is read at most once across all returning items",
  );
  assert.equal(batch.length, itemCount);
  assert.equal(batch[0].outcome, "allowed");
  assert.equal(batch[1].outcome, "soft-warning");

  // Running a second batch call must read fresh values (no cross-call caching).
  const secondBatch = decideApprovalBatch(evidence, returningItems);
  assert.equal(
    propertyReads,
    2,
    "second batch does not reuse prior call cache",
  );
  assert.equal(indexReads, observationCount * 2);
  assert.deepStrictEqual(secondBatch, batch);
});

test("batches that do not consult observedVersions perform zero observation reads", () => {
  let propertyReads = 0;
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:lazy",
    setting: "never-ask",
    operations: Object.freeze(["search", "download", "load", "unload"]),
    get observedVersions() {
      propertyReads += 1;
      throw new Error("observedVersions should not be read for this batch");
    },
  };

  const items = deepFreeze([
    {
      operation: "search",
      scope: "belt",
      scopeId: "belt:lazy",
      setting: "never-ask",
    },
    {
      operation: "download",
      scope: "belt",
      scopeId: "belt:lazy",
      setting: "never-ask",
      itemId: "item:new",
      currentVersion: V1,
      isNewItem: true,
      scan: "missing",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:lazy",
      setting: "never-ask",
      itemId: "item:paused",
      currentVersion: V1,
      isNewItem: false,
      scan: "failed",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:lazy",
      setting: "never-ask",
      itemId: "item:disabled",
      currentVersion: V1,
      isNewItem: false,
      scan: "disabled",
    },
    {
      operation: "unload",
      scope: "belt",
      scopeId: "belt:lazy",
      setting: "never-ask",
      itemId: "item:bye",
      currentVersion: "",
      isNewItem: false,
      scan: "missing",
    },
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:other",
      setting: "never-ask",
      itemId: "item:other",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
  ]);

  const batch = decideApprovalBatch(evidence, items);
  assert.equal(propertyReads, 0);
  assert.deepStrictEqual(
    batch.map((d) => d.outcome),
    [
      "allowed",
      "allowed",
      "paused",
      "approval-required",
      "allowed",
      "approval-required",
    ],
  );
});

test("no cross-call caching when observedVersions contents differ between calls", () => {
  let currentObserved = [{ itemId: "item:alpha", version: V1 }];
  const evidence = {
    valid: true,
    scope: "belt",
    scopeId: "belt:mutable-holder",
    setting: "never-ask",
    operations: Object.freeze(["load"]),
    get observedVersions() {
      return currentObserved;
    },
  };
  const items = deepFreeze([
    {
      operation: "load",
      scope: "belt",
      scopeId: "belt:mutable-holder",
      setting: "never-ask",
      itemId: "item:alpha",
      currentVersion: V1,
      isNewItem: false,
      scan: "passed",
    },
  ]);

  assert.equal(decideApprovalBatch(evidence, items)[0].outcome, "allowed");

  currentObserved = [{ itemId: "item:alpha", version: V2 }];
  assert.equal(decideApprovalBatch(evidence, items)[0].outcome, "soft-warning");

  currentObserved = [
    { itemId: "item:alpha", version: V1 },
    { itemId: "item:alpha", version: V2 },
  ];
  assert.equal(decideApprovalBatch(evidence, items)[0].outcome, "unverified");
  assert.equal(
    decideApprovalBatch(evidence, items)[0].reason,
    "Observed item versions are ambiguous.",
  );
});

test("works consistently across one-time, one-time-plus-updates, and all non-skill scopes", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const scopeId = `${scope}:batch`;
    const evidence = makeNeverAskEvidence({
      scope,
      scopeId,
      observedVersions: [{ itemId: "item:a", version: V1 }],
    });
    const items = deepFreeze([
      {
        operation: "load",
        scope,
        scopeId,
        setting: "never-ask",
        itemId: "item:a",
        currentVersion: V1,
        isNewItem: false,
        scan: "passed",
      },
      {
        operation: "load",
        scope,
        scopeId,
        setting: "never-ask",
        itemId: "item:a",
        currentVersion: V2,
        isNewItem: false,
        scan: "passed",
      },
      {
        operation: "download",
        scope,
        scopeId,
        setting: "never-ask",
        itemId: "item:new",
        currentVersion: V1,
        isNewItem: true,
        scan: "missing",
      },
    ]);
    compareWithScalar(evidence, items, `never-ask-${scope}`);
  }

  for (const setting of ["one-time", "one-time-plus-updates"]) {
    const evidence = deepFreeze({
      valid: true,
      scope: "belt",
      scopeId: "belt:pinned",
      setting,
      operations: ["download", "load"],
      itemId: "item:a",
      approvedVersion: V1,
    });
    const items = deepFreeze([
      {
        operation: "load",
        scope: "belt",
        scopeId: "belt:pinned",
        setting,
        itemId: "item:a",
        currentVersion: V1,
        isNewItem: false,
        scan: "passed",
      },
      {
        operation: "load",
        scope: "belt",
        scopeId: "belt:pinned",
        setting,
        itemId: "item:a",
        currentVersion: V2,
        isNewItem: false,
        scan: "passed",
      },
      {
        operation: "load",
        scope: "belt",
        scopeId: "belt:pinned",
        setting,
        itemId: "item:other",
        currentVersion: V1,
        isNewItem: false,
        scan: "passed",
      },
    ]);
    compareWithScalar(evidence, items, `setting-${setting}`);
  }
});
