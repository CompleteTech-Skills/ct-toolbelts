import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const OPERATIONS = ["search", "download", "load", "unload"];
const SCOPES = ["skill", "belt", "provider", "source", "organization"];

function factsFor(scope, operation, setting = "one-time") {
  const scopeId = scope === "skill" ? "skill:alpha" : `${scope}:alpha`;
  const itemId = scope === "skill" ? scopeId : "skill:item";
  return {
    operation,
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: "v1",
    isNewItem: false,
    scan: operation === "download" ? "missing" : "passed",
  };
}

function grantFor(facts, operations, extra = {}) {
  return {
    valid: true,
    scope: facts.scope,
    scopeId: facts.scopeId,
    setting: facts.setting,
    operations,
    itemId: facts.itemId,
    approvedVersion: "v1",
    ...extra,
  };
}

function sparse(values, length = values.length + 1) {
  const result = new Array(length);
  for (let index = 0; index < values.length; index += 1) {
    result[index] = values[index];
  }
  return result;
}

test("incomplete operation arrays require approval before and after JSON round-trip", () => {
  for (const scope of SCOPES) {
    for (const operation of OPERATIONS) {
      const facts = factsFor(scope, operation);
      const evidence = grantFor(facts, sparse([operation]));
      for (const [label, candidate] of [
        ["sparse", evidence],
        ["JSON round-trip", JSON.parse(JSON.stringify(evidence))],
        ["explicit missing entry", grantFor(facts, [operation, undefined])],
      ]) {
        assert.equal(
          decideApproval({ ...facts, evidence: candidate }).outcome,
          "approval-required",
          `${scope}/${operation}/${label}`,
        );
      }
    }
  }
});

test("complete operation arrays work in different orders for individual and group scopes", () => {
  for (const scope of SCOPES) {
    for (const operation of OPERATIONS) {
      const facts = factsFor(scope, operation);
      for (const operations of [
        [operation, ...OPERATIONS.filter((entry) => entry !== operation)],
        [...OPERATIONS].reverse(),
      ]) {
        assert.equal(
          decideApproval({ ...facts, evidence: grantFor(facts, operations) })
            .outcome,
          "allowed",
          `${scope}/${operation}/${operations.join(",")}`,
        );
      }
    }
  }
});

test("incomplete observed versions require review instead of allowing or warning", () => {
  for (const scope of ["belt", "provider", "source", "organization"]) {
    const facts = {
      ...factsFor(scope, "load", "never-ask"),
      currentVersion: "v2",
    };
    const evidence = grantFor(facts, ["load"], {
      observedVersions: sparse([{ itemId: facts.itemId, version: "v1" }]),
    });
    for (const [label, candidate] of [
      ["sparse", evidence],
      ["JSON round-trip", JSON.parse(JSON.stringify(evidence))],
      [
        "explicit missing entry",
        grantFor(facts, ["load"], {
          observedVersions: [
            { itemId: facts.itemId, version: "v1" },
            undefined,
          ],
        }),
      ],
    ]) {
      assert.equal(
        decideApproval({ ...facts, evidence: candidate }).outcome,
        "unverified",
        `${scope}/${label}`,
      );
    }
  }
});

test("a failed scan remains paused even with incomplete operation evidence", () => {
  const facts = factsFor("belt", "load");
  const failed = { ...facts, scan: "failed" };
  assert.equal(
    decideApproval({
      ...failed,
      evidence: grantFor(facts, sparse(["load"])),
    }).outcome,
    "paused",
  );
});
