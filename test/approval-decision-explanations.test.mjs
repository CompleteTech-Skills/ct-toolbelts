import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const scope = "belt";
const scopeId = "belt:synthetic-explanation-review";
const itemId = "skill:synthetic-writer";
const version = "1.0.0";
const updatedVersion = "1.1.0";
const setting = "one-time-plus-updates";

function approval(operations, overrides = {}) {
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations,
    itemId,
    approvedVersion: version,
    ...overrides,
  });
}

function facts(operation, overrides = {}) {
  return {
    operation,
    scope,
    scopeId,
    setting,
    ...(operation === "search"
      ? {}
      : {
          itemId,
          currentVersion: version,
          isNewItem: false,
          scan: operation === "download" ? "missing" : "passed",
        }),
    ...overrides,
  };
}

function expectDecision(input, outcome, requiresHumanApproval, reason, label) {
  const result = decideApproval(input);
  assert.equal(result.outcome, outcome, `${label}: outcome`);
  assert.equal(
    result.requiresHumanApproval,
    requiresHumanApproval,
    `${label}: requiresHumanApproval`,
  );
  assert.equal(result.reason, reason, `${label}: reason`);
  return result;
}

test("search approval explanations stay limited to search and name missing evidence", () => {
  expectDecision(
    facts("search"),
    "approval-required",
    true,
    "No valid approval evidence matches this operation and scope.",
    "search without evidence",
  );

  const searchEvidence = approval(["search"]);
  expectDecision(
    facts("search", { evidence: searchEvidence }),
    "allowed",
    false,
    "The approval covers this search operation.",
    "search with matching evidence",
  );

  for (const operation of ["download", "load", "unload"]) {
    expectDecision(
      facts(operation, { evidence: searchEvidence }),
      "approval-required",
      true,
      "No valid approval evidence matches this operation and scope.",
      `search evidence does not cover ${operation}`,
    );
  }
});

test("download, load, and unload explanations progress as one missing fact is supplied", () => {
  const withoutEvidence = facts("download", { currentVersion: undefined });
  expectDecision(
    withoutEvidence,
    "approval-required",
    true,
    "No valid approval evidence matches this operation and scope.",
    "download missing evidence and version",
  );

  const withDownloadEvidence = {
    ...withoutEvidence,
    evidence: approval(["download"]),
  };
  expectDecision(
    withDownloadEvidence,
    "unverified",
    true,
    "The current version is missing or blank.",
    "download evidence supplied, version still missing",
  );
  expectDecision(
    { ...withDownloadEvidence, currentVersion: version },
    "allowed",
    false,
    "The exact approved version matches.",
    "download version supplied",
  );

  const withoutLoadEvidence = facts("load", { currentVersion: undefined });
  expectDecision(
    withoutLoadEvidence,
    "approval-required",
    true,
    "No valid approval evidence matches this operation and scope.",
    "load missing evidence and version",
  );
  const withLoadEvidence = {
    ...withoutLoadEvidence,
    evidence: approval(["load"]),
  };
  expectDecision(
    withLoadEvidence,
    "unverified",
    true,
    "The current version is missing or blank.",
    "load evidence supplied, version still missing",
  );
  expectDecision(
    { ...withLoadEvidence, currentVersion: version },
    "allowed",
    false,
    "The exact approved version matches.",
    "load version supplied",
  );

  expectDecision(
    facts("unload"),
    "approval-required",
    true,
    "No valid approval evidence matches this operation and scope.",
    "unload missing evidence",
  );
  expectDecision(
    facts("unload", { evidence: approval(["unload"]) }),
    "allowed",
    false,
    "The approval covers this unload operation.",
    "unload evidence supplied",
  );
});

test("new membership and an updated existing member keep distinct explanations", () => {
  const history = approval(["load"]);
  expectDecision(
    facts("load", {
      currentVersion: updatedVersion,
      evidence: history,
    }),
    "soft-warning",
    false,
    "The approved item changed; updates remain covered with a soft warning.",
    "updated member with matching history",
  );

  const addedId = "skill:synthetic-editor";
  expectDecision(
    facts("load", {
      itemId: addedId,
      currentVersion: version,
      isNewItem: true,
      evidence: history,
    }),
    "approval-required",
    true,
    "No valid approval evidence matches this operation and scope.",
    "new member has no matching item evidence",
  );

  const addedMemberHistory = approval(["load"], {
    itemId: addedId,
    approvedVersion: updatedVersion,
  });
  expectDecision(
    facts("load", {
      itemId: addedId,
      currentVersion: version,
      isNewItem: true,
      evidence: addedMemberHistory,
    }),
    "approval-required",
    true,
    "A new item needs approval under this setting.",
    "new member still needs approval despite matching version history",
  );
});

test("unresolved and failed reviews remain blocked even with matching approval history", () => {
  const history = approval(["load"]);
  expectDecision(
    facts("load", { scan: "ambiguous", evidence: history }),
    "unverified",
    true,
    "Scan evidence is missing, ambiguous, or invalid.",
    "unresolved load review",
  );
  expectDecision(
    facts("load", { scan: "failed", evidence: history }),
    "paused",
    true,
    "The security scan failed; the item is paused.",
    "failed load review",
  );
});
