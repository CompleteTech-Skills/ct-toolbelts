import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const ITEM = "skill:writer";
const BELT = "belt:writing";
const OPERATIONS = Object.freeze(["search", "download", "load", "unload"]);

// This table mirrors the public fact contract: search can be evaluated before
// an item is resolved, download can precede its scan, and download/load bind a
// decision to a version. All item operations require a known item status.
const REQUIRED_FIELDS = Object.freeze({
  search: Object.freeze(["operation", "scope", "scopeId", "setting"]),
  download: Object.freeze([
    "operation",
    "scope",
    "scopeId",
    "setting",
    "itemId",
    "currentVersion",
    "isNewItem",
    "scan",
  ]),
  load: Object.freeze([
    "operation",
    "scope",
    "scopeId",
    "setting",
    "itemId",
    "currentVersion",
    "isNewItem",
    "scan",
  ]),
  unload: Object.freeze([
    "operation",
    "scope",
    "scopeId",
    "setting",
    "itemId",
    "isNewItem",
  ]),
});

function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function facts(overrides = {}) {
  return freeze({
    operation: "load",
    scope: "belt",
    scopeId: BELT,
    setting: "one-time-plus-updates",
    itemId: ITEM,
    currentVersion: "v1",
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: BELT,
      setting: "one-time-plus-updates",
      operations: ["load", "download", "unload", "search"],
      itemId: ITEM,
      approvedVersion: "v1",
    },
    ...overrides,
  });
}

function withUndefinedOptionalFields(input) {
  const copy = structuredClone(input);
  // JSON omits these own properties. Reintroduce them as own undefined fields
  // to exercise the same values at both sides of each serialization boundary.
  for (const key of [
    "itemId",
    "currentVersion",
    "isNewItem",
    "scan",
    "evidence",
  ]) {
    if (!Object.hasOwn(copy, key)) copy[key] = undefined;
  }
  if (copy.evidence && typeof copy.evidence === "object") {
    for (const key of ["itemId", "approvedVersion", "observedVersions"]) {
      if (!Object.hasOwn(copy.evidence, key)) copy.evidence[key] = undefined;
    }
  }
  return freeze(copy);
}

function assertDecision(input, outcome, requiresHumanApproval, label) {
  const result = decideApproval(input);
  assert.equal(result.outcome, outcome, `${label}: outcome`);
  assert.equal(
    result.requiresHumanApproval,
    requiresHumanApproval,
    `${label}: human review flag`,
  );
  return result;
}

function assertRoundTrip(input, outcome, requiresHumanApproval, label) {
  const direct = assertDecision(input, outcome, requiresHumanApproval, label);
  const jsonCopy = freeze(JSON.parse(JSON.stringify(input)));
  const replayed = assertDecision(
    jsonCopy,
    outcome,
    requiresHumanApproval,
    `${label} JSON`,
  );
  assert.deepEqual(replayed, direct, `${label}: full decision parity`);

  const undefinedCopy = withUndefinedOptionalFields(input);
  const undefinedDecision = assertDecision(
    undefinedCopy,
    outcome,
    requiresHumanApproval,
    `${label} explicit undefined`,
  );
  const undefinedRoundTrip = freeze(JSON.parse(JSON.stringify(undefinedCopy)));
  assert.deepEqual(
    decideApproval(undefinedRoundTrip),
    undefinedDecision,
    `${label}: absent -> undefined -> JSON absent parity`,
  );
}

test("operation matrix documents required evidence and checks frozen JSON round trips", async (t) => {
  assert.deepEqual(Object.keys(REQUIRED_FIELDS), OPERATIONS);
  for (const operation of OPERATIONS) {
    await t.test(`${operation}: required fact fields`, () => {
      const valid = facts({ operation });
      for (const field of REQUIRED_FIELDS[operation]) {
        assert.ok(
          Object.hasOwn(valid, field),
          `${operation} includes ${field}`,
        );
      }
      if (operation === "download" || operation === "load") {
        assert.ok(REQUIRED_FIELDS[operation].includes("currentVersion"));
        assert.ok(REQUIRED_FIELDS[operation].includes("scan"));
      }
      if (operation === "unload") {
        assert.ok(!REQUIRED_FIELDS[operation].includes("currentVersion"));
        assert.ok(!REQUIRED_FIELDS[operation].includes("scan"));
      }
    });
  }
});

test("individual skills and broad scopes retain expected outcomes across JSON copies", () => {
  const cases = [
    [
      "search with matching skill evidence",
      facts({
        operation: "search",
        scope: "skill",
        scopeId: ITEM,
        setting: "one-time",
        itemId: undefined,
        currentVersion: undefined,
        isNewItem: undefined,
        scan: undefined,
        evidence: {
          valid: true,
          scope: "skill",
          scopeId: ITEM,
          setting: "one-time",
          operations: ["search"],
        },
      }),
      "allowed",
      false,
    ],
    [
      "skill exact version",
      facts({
        operation: "download",
        scope: "skill",
        scopeId: ITEM,
        setting: "one-time",
        evidence: {
          valid: true,
          scope: "skill",
          scopeId: ITEM,
          setting: "one-time",
          operations: ["download"],
          itemId: ITEM,
          approvedVersion: "v1",
        },
      }),
      "allowed",
      false,
    ],
    [
      "skill changed version requires review",
      facts({
        operation: "load",
        scope: "skill",
        scopeId: ITEM,
        setting: "one-time",
        currentVersion: "v2",
        evidence: {
          valid: true,
          scope: "skill",
          scopeId: ITEM,
          setting: "one-time",
          operations: ["load"],
          itemId: ITEM,
          approvedVersion: "v1",
        },
      }),
      "approval-required",
      true,
    ],
    [
      "new member under one-time-plus-updates",
      facts({
        operation: "load",
        itemId: "skill:new",
        currentVersion: "v1",
        isNewItem: true,
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: BELT,
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: ITEM,
          approvedVersion: "v1",
        },
      }),
      "approval-required",
      true,
    ],
    [
      "new member under never-ask",
      facts({
        operation: "download",
        setting: "never-ask",
        itemId: "skill:new",
        currentVersion: "v1",
        isNewItem: true,
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: BELT,
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: ITEM, version: "v1" }],
        },
      }),
      "allowed",
      false,
    ],
    [
      "never-ask load grant documents download coverage",
      facts({
        operation: "download",
        setting: "never-ask",
        isNewItem: true,
        evidence: {
          valid: true,
          scope: "organization",
          scopeId: "org:example",
          setting: "never-ask",
          operations: ["load"],
        },
        scope: "organization",
        scopeId: "org:example",
      }),
      "allowed",
      false,
    ],
    [
      "observed exact version",
      facts({
        operation: "load",
        setting: "never-ask",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: BELT,
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: ITEM, version: "v1" }],
        },
      }),
      "allowed",
      false,
    ],
    [
      "observed changed version gets soft warning",
      facts({
        operation: "load",
        setting: "never-ask",
        currentVersion: "v2",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: BELT,
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [{ itemId: ITEM, version: "v1" }],
        },
      }),
      "soft-warning",
      false,
    ],
    [
      "missing required status remains unresolved",
      facts({ operation: "load", isNewItem: undefined }),
      "unverified",
      true,
    ],
    [
      "missing current version remains unresolved",
      facts({ operation: "load", currentVersion: undefined }),
      "unverified",
      true,
    ],
    [
      "conflicting observed versions remain unresolved",
      facts({
        operation: "load",
        setting: "never-ask",
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: BELT,
          setting: "never-ask",
          operations: ["load"],
          observedVersions: [
            { itemId: ITEM, version: "v1" },
            { itemId: ITEM, version: "v2" },
          ],
        },
      }),
      "unverified",
      true,
    ],
    [
      "failed download scan pauses",
      facts({ operation: "download", scan: "failed" }),
      "paused",
      true,
    ],
    [
      "failed load scan pauses",
      facts({ operation: "load", setting: "never-ask", scan: "failed" }),
      "paused",
      true,
    ],
  ];

  for (const [label, input, outcome, review] of cases) {
    assertRoundTrip(input, outcome, review, label);
  }
});

test("missing evidence and invalid item status are independently reviewed for every item operation", () => {
  for (const operation of ["download", "load", "unload"]) {
    const noEvidence = facts({ operation, evidence: undefined });
    assertRoundTrip(
      noEvidence,
      "approval-required",
      true,
      `${operation} without evidence`,
    );
    const invalidStatus = facts({ operation, isNewItem: "unknown" });
    assertRoundTrip(
      invalidStatus,
      "unverified",
      true,
      `${operation} with invalid status`,
    );
  }
});
