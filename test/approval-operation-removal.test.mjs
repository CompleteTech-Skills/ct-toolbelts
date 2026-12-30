import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";

const scopes = ["skill", "belt", "provider", "source", "organization"];
const settings = ["one-time", "one-time-plus-updates", "never-ask"];
const operations = ["search", "download", "load", "unload"];
const grantable = [
  ["skill", "one-time"],
  ["skill", "one-time-plus-updates"],
  ...scopes
    .filter((scope) => scope !== "skill")
    .flatMap((scope) => settings.map((setting) => [scope, setting])),
];

function approval(scope, setting, operationList) {
  const scopeId = scope === "skill" ? "skill:writer" : `${scope}:alpha`;
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: Object.freeze([...operationList]),
    ...(setting === "never-ask"
      ? {}
      : { itemId: "skill:writer", approvedVersion: "v1" }),
    ...(setting === "never-ask"
      ? {
          observedVersions: Object.freeze([
            { itemId: "skill:writer", version: "v1" },
          ]),
        }
      : {}),
  });
}

function facts(scope, setting, operation, evidence, overrides = {}) {
  const scopeId = scope === "skill" ? "skill:writer" : `${scope}:alpha`;
  return Object.freeze({
    operation,
    scope,
    scopeId,
    setting,
    ...(operation === "search"
      ? {}
      : {
          itemId: "skill:writer",
          currentVersion: "v1",
          isNewItem: false,
          scan: operation === "download" ? "missing" : "passed",
        }),
    ...(evidence === undefined ? {} : { evidence }),
    ...overrides,
  });
}

function expectedFor(scope, setting, operation, version = "v1") {
  const effective =
    setting === "never-ask" && operation === "download" ? "load" : operation;
  if (effective === "search" || effective === "unload") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  const isUpdated = version !== "v1";
  if (isUpdated && setting === "one-time") {
    return { outcome: "approval-required", requiresHumanApproval: true };
  }
  if (
    isUpdated &&
    (setting === "one-time-plus-updates" || setting === "never-ask")
  ) {
    return { outcome: "soft-warning", requiresHumanApproval: false };
  }
  if (setting === "never-ask" && scope !== "skill") {
    return { outcome: "allowed", requiresHumanApproval: false };
  }
  return { outcome: "allowed", requiresHumanApproval: false };
}

function assertDecision(actual, expected, label) {
  assert.equal(actual.outcome, expected.outcome, `${label}: outcome`);
  assert.equal(
    actual.requiresHumanApproval,
    expected.requiresHumanApproval,
    `${label}: requiresHumanApproval`,
  );
}

test("removing one approved operation changes only that operation's decision", () => {
  for (const [scope, setting] of grantable) {
    const initialOperations =
      setting === "never-ask" ? ["search", "load", "unload"] : operations;
    const grant = approval(scope, setting, initialOperations);
    const originalOperations = [...grant.operations];

    for (const removed of initialOperations) {
      for (const operation of operations) {
        const request = facts(scope, setting, operation, grant);
        const before = decideApproval(request);
        const expectedBefore = expectedFor(scope, setting, operation);
        assertDecision(
          before,
          expectedBefore,
          `${scope}/${setting}/${operation} before`,
        );

        const narrowed = approval(
          scope,
          setting,
          initialOperations.filter((candidate) => candidate !== removed),
        );
        const after = decideApproval(
          facts(scope, setting, operation, narrowed),
        );
        const coveredAfter =
          narrowed.operations.includes(operation) ||
          (setting === "never-ask" &&
            operation === "download" &&
            narrowed.operations.includes("load"));
        const expectedAfter = coveredAfter
          ? expectedBefore
          : { outcome: "approval-required", requiresHumanApproval: true };
        assertDecision(
          after,
          expectedAfter,
          `${scope}/${setting}/${operation} after removing ${removed}`,
        );
      }
    }

    assert.deepEqual(
      grant.operations,
      originalOperations,
      "evidence stays immutable",
    );
    assert.deepEqual(
      initialOperations,
      originalOperations,
      "table input stays immutable",
    );
  }
});

test("item versions and a new belt sibling follow the narrowed operation set", () => {
  for (const [scope, setting] of grantable) {
    for (const removed of operations) {
      const initialOperations =
        setting === "never-ask" ? ["search", "load", "unload"] : operations;
      if (!initialOperations.includes(removed)) continue;
      const narrowed = approval(
        scope,
        setting,
        initialOperations.filter((operation) => operation !== removed),
      );

      for (const operation of ["download", "load"]) {
        for (const version of ["v1", "v2"]) {
          const input = facts(scope, setting, operation, narrowed, {
            currentVersion: version,
          });
          const effectiveCovered =
            narrowed.operations.includes(operation) ||
            (setting === "never-ask" &&
              operation === "download" &&
              narrowed.operations.includes("load"));
          const expected = effectiveCovered
            ? expectedFor(scope, setting, operation, version)
            : { outcome: "approval-required", requiresHumanApproval: true };
          assertDecision(
            decideApproval(input),
            expected,
            `${scope}/${setting}/${operation}/${version}, removed ${removed}`,
          );
        }
      }

      if (scope === "belt") {
        const sibling = facts(scope, setting, "load", narrowed, {
          itemId: "skill:sibling",
          currentVersion: "v9",
          isNewItem: true,
        });
        const coversLoad = narrowed.operations.includes("load");
        const expected =
          coversLoad && setting === "never-ask"
            ? { outcome: "allowed", requiresHumanApproval: false }
            : { outcome: "approval-required", requiresHumanApproval: true };
        assertDecision(
          decideApproval(sibling),
          expected,
          `belt/${setting}/new sibling after removing ${removed}`,
        );
      }
    }
  }
});

test("missing approval evidence independently requires human review", () => {
  for (const [scope, setting] of grantable) {
    for (const operation of operations) {
      const result = decideApproval(
        facts(scope, setting, operation, undefined),
      );
      assert.equal(
        result.outcome,
        "approval-required",
        `${scope}/${setting}/${operation}`,
      );
      assert.equal(
        result.requiresHumanApproval,
        true,
        `${scope}/${setting}/${operation}: requiresHumanApproval`,
      );
    }
  }
});
