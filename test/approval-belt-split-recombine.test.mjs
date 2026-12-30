import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "1123456789abcdef0123456789abcdef01234567";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;
const ORIGINAL_SCOPE = "belt:original-mix";
const SPLIT_SCOPE = "belt:split-skills";
const TOOLS_SCOPE = "belt:split-tools";
const RECOMBINED_SCOPE = "belt:recombined-mix";
const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["download", "load"];

const alpha = Object.freeze({
  kind: "skill",
  name: "alpha",
  repo: "github.com/example/skills",
  path: "alpha",
  commit: COMMIT_A,
});
const beta = Object.freeze({
  kind: "skill",
  name: "beta",
  repo: "github.com/example/skills",
  path: "nested/beta",
  commit: COMMIT_B,
});
const toolsA = Object.freeze({
  kind: "tool",
  server: "server-a",
  tools: Object.freeze([Object.freeze({ name: "inspect", fingerprint: FP_A })]),
});
const toolsB = Object.freeze({
  kind: "tool",
  server: "server-b",
  tools: Object.freeze([Object.freeze({ name: "inspect", fingerprint: FP_B })]),
});
const original = Object.freeze({
  items: Object.freeze([alpha, toolsA, beta, toolsB]),
});
const splitSkills = Object.freeze({ items: Object.freeze([alpha, beta]) });
const splitTools = Object.freeze({ items: Object.freeze([toolsA, toolsB]) });
const recombined = Object.freeze({
  items: Object.freeze([alpha, toolsA, beta, toolsB]),
});

const items = Object.freeze([
  Object.freeze({
    id: "github.com/example/skills/alpha",
    version: COMMIT_A,
    kind: "skill",
    repo: alpha.repo,
    path: alpha.path,
  }),
  Object.freeze({
    id: "server-a/inspect",
    version: FP_A,
    kind: "tool",
    server: "server-a",
    name: "inspect",
  }),
  Object.freeze({
    id: "github.com/example/skills/nested/beta",
    version: COMMIT_B,
    kind: "skill",
    repo: beta.repo,
    path: beta.path,
  }),
  Object.freeze({
    id: "server-b/inspect",
    version: FP_B,
    kind: "tool",
    server: "server-b",
    name: "inspect",
  }),
]);

function evidence(scope, scopeId, setting, operation, item) {
  return Object.freeze({
    valid: true,
    scope,
    scopeId,
    setting,
    operations: Object.freeze([operation]),
    ...(setting === "never-ask"
      ? {
          observedVersions: Object.freeze([
            Object.freeze({ itemId: item.id, version: item.version }),
          ]),
        }
      : { itemId: item.id, approvedVersion: item.version }),
  });
}

function factsFor(operation, entries, evidenceScope, evidenceScopeId, setting) {
  return {
    skillFacts: entries
      .filter((item) => item.kind === "skill")
      .map((item) => ({
        repo: item.repo,
        path: item.path,
        commit: item.version,
        isNewItem: false,
        scan: "passed",
        evidence: evidence(
          evidenceScope,
          evidenceScopeId,
          setting,
          operation,
          item,
        ),
      })),
    toolFacts: entries
      .filter((item) => item.kind === "tool")
      .map((item) => ({
        server: item.server,
        name: item.name,
        fingerprint: item.version,
        isNewItem: false,
        scan: "passed",
        evidence: evidence(
          evidenceScope,
          evidenceScopeId,
          setting,
          operation,
          item,
        ),
      })),
  };
}

function decide(
  belt,
  scopeId,
  operation,
  setting,
  entries,
  evidenceScope = "belt",
  evidenceId = scopeId,
) {
  const facts = factsFor(
    operation,
    entries,
    evidenceScope,
    evidenceId,
    setting,
  );
  return decideMixedBelt({
    belt,
    operation,
    scope: "belt",
    scopeId,
    setting,
    ...facts,
  });
}

function summary(rows) {
  return rows.map(({ kind, itemId, version, outcome }) => [
    kind,
    itemId,
    version,
    outcome,
  ]);
}

test("split and recombine preserves exact identities, versions, and original decisions", async (t) => {
  for (const operation of OPERATIONS) {
    await t.test(operation, () => {
      for (const setting of SETTINGS) {
        const originalRows = decide(
          original,
          ORIGINAL_SCOPE,
          operation,
          setting,
          items,
        );
        assert.deepEqual(
          originalRows.map((row) => row.outcome),
          items.map(() => "allowed"),
        );

        const transferred = decide(
          splitSkills,
          SPLIT_SCOPE,
          operation,
          setting,
          items.filter((item) => item.kind === "skill"),
          "belt",
          ORIGINAL_SCOPE,
        );
        assert.deepEqual(
          transferred.map((row) => row.outcome),
          ["approval-required", "approval-required"],
          "membership transfer does not grant access in a new belt scope",
        );

        const splitSkillEvidence = items
          .filter((item) => item.kind === "skill")
          .map(
            (item) =>
              decideApproval({
                operation,
                scope: "skill",
                scopeId: item.id,
                setting: setting === "never-ask" ? "one-time" : setting,
                itemId: item.id,
                currentVersion: item.version,
                isNewItem: false,
                scan: "passed",
                evidence: evidence(
                  "skill",
                  item.id,
                  setting === "never-ask" ? "one-time" : setting,
                  operation,
                  item,
                ),
              }).outcome,
          );
        assert.deepEqual(
          splitSkillEvidence,
          ["allowed", "allowed"],
          "single-skill evidence is evaluated in its own scope",
        );

        const conflictingScope = decide(
          splitTools,
          TOOLS_SCOPE,
          operation,
          setting,
          items.filter((item) => item.kind === "tool"),
          "belt",
          ORIGINAL_SCOPE,
        );
        assert.deepEqual(
          conflictingScope.map((row) => row.outcome),
          ["approval-required", "approval-required"],
        );

        const returned = decide(
          recombined,
          ORIGINAL_SCOPE,
          operation,
          setting,
          items,
        );
        assert.deepEqual(
          summary(returned),
          summary(originalRows),
          "recombined original scope repeats the same decisions",
        );
        assert.deepEqual(
          returned.map((row) => [row.itemId, row.version]),
          items.map(({ id, version }) => [id, version]),
        );

        const newlyNamed = decide(
          recombined,
          RECOMBINED_SCOPE,
          operation,
          setting,
          items,
          "belt",
          ORIGINAL_SCOPE,
        );
        assert.deepEqual(
          newlyNamed.map((row) => row.outcome),
          items.map(() => "approval-required"),
          "recombination under a new belt name requires review",
        );
      }
    });
  }
});

test("missing and conflicting facts require review, and a failed scan pauses its item", () => {
  const missing = decideMixedBelt({
    belt: original,
    operation: "load",
    scope: "belt",
    scopeId: ORIGINAL_SCOPE,
    setting: "never-ask",
    skillFacts: [],
    toolFacts: [],
  });
  assert.deepEqual(
    missing.map((row) => row.outcome),
    ["unverified", "unverified", "unverified", "unverified"],
  );

  const complete = factsFor("load", items, "belt", ORIGINAL_SCOPE, "one-time");
  const conflict = decideMixedBelt({
    belt: original,
    operation: "load",
    scope: "belt",
    scopeId: ORIGINAL_SCOPE,
    setting: "one-time",
    ...complete,
    skillFacts: [...complete.skillFacts, { ...complete.skillFacts[0] }],
  });
  assert.equal(
    conflict.find((row) => row.itemId === items[0].id).outcome,
    "unverified",
  );

  const neverAskFacts = factsFor(
    "load",
    items,
    "belt",
    ORIGINAL_SCOPE,
    "never-ask",
  );
  const failed = decideMixedBelt({
    belt: original,
    operation: "load",
    scope: "belt",
    scopeId: ORIGINAL_SCOPE,
    setting: "never-ask",
    skillFacts: neverAskFacts.skillFacts.map((fact) =>
      fact.path === alpha.path ? { ...fact, scan: "failed" } : fact,
    ),
    toolFacts: neverAskFacts.toolFacts,
  });
  assert.equal(
    failed.find((row) => row.itemId === items[0].id).outcome,
    "paused",
  );
  assert.deepEqual(
    failed
      .filter((row) => row.itemId !== items[0].id)
      .map((row) => row.outcome),
    ["allowed", "allowed", "allowed"],
  );
});
