import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATION = "load";
const BELT_A = "belt:shared-provider-a";
const BELT_B = "belt:shared-provider-b";
const PROVIDER = "github.com/example/shared-skills";
const SKILL_V1 = "0123456789abcdef0123456789abcdef01234567";
const SKILL_V2 = "1123456789abcdef0123456789abcdef01234567";
const TOOL_V1 = `sha256:${"a".repeat(64)}`;
const TOOL_V2 = `sha256:${"b".repeat(64)}`;

function freezeDeep(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

function grant(scopeId, setting, operations, versions) {
  return freezeDeep({
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [...operations],
    ...(setting === "never-ask"
      ? {
          observedVersions: versions.map(([itemId, version]) => ({
            itemId,
            version,
          })),
        }
      : {}),
  });
}

function makeBelt(skillCommit, toolFingerprint, includeNew = false) {
  const items = [
    {
      kind: "skill",
      name: "shared-skill",
      repo: PROVIDER,
      path: "shared-skill",
      commit: skillCommit,
    },
    {
      kind: "tool",
      server: "shared-provider",
      tools: [{ name: "inspect", fingerprint: toolFingerprint }],
    },
  ];
  if (includeNew) {
    items.push({
      kind: "skill",
      name: "new-skill",
      repo: PROVIDER,
      path: "new-skill",
      commit: SKILL_V1,
    });
  }
  return freezeDeep({ items });
}

function identities(belt) {
  return belt.items.flatMap((item) =>
    item.kind === "skill"
      ? [
          {
            kind: "skill",
            id: `${item.repo}/${item.path}`,
            version: item.commit,
            repo: item.repo,
            path: item.path,
            isNewItem: item.path === "new-skill",
          },
        ]
      : item.tools.map((tool) => ({
          kind: "tool",
          id: `${item.server}/${tool.name}`,
          version: tool.fingerprint,
          server: item.server,
          name: tool.name,
          isNewItem: false,
        })),
  );
}

function evidenceForItem(setting, scopeId, operation, item, approvedVersion) {
  return freezeDeep({
    valid: true,
    scope: "belt",
    scopeId,
    setting,
    operations: [operation],
    ...(setting === "never-ask"
      ? {
          observedVersions: [{ itemId: item.id, version: approvedVersion }],
        }
      : { itemId: item.id, approvedVersion }),
  });
}

function mixedFacts(items, evidence, failedIds = []) {
  return {
    skillFacts: items
      .filter((item) => item.kind === "skill")
      .map((item) => ({
        repo: item.repo,
        path: item.path,
        commit: item.version,
        isNewItem: item.isNewItem,
        scan: failedIds.includes(item.id) ? "failed" : "passed",
        evidence: evidence(item),
      })),
    toolFacts: items
      .filter((item) => item.kind === "tool")
      .map((item) => ({
        server: item.server,
        name: item.name,
        fingerprint: item.version,
        isNewItem: item.isNewItem,
        scan: failedIds.includes(item.id) ? "failed" : "passed",
        evidence: evidence(item),
      })),
  };
}

function directDecisions(items, scopeId, setting, evidence, failedIds = []) {
  return items.map((item) =>
    decideApproval({
      operation: OPERATION,
      scope: "belt",
      scopeId,
      setting,
      itemId: item.id,
      currentVersion: item.version,
      isNewItem: item.isNewItem,
      scan: failedIds.includes(item.id) ? "failed" : "passed",
      ...(evidence(item) === undefined ? {} : { evidence: evidence(item) }),
    }),
  );
}

function assertMatchesDirect(belt, scopeId, setting, evidence, failedIds = []) {
  const items = identities(belt);
  const input = freezeDeep({
    belt,
    operation: OPERATION,
    scope: "belt",
    scopeId,
    setting,
    ...mixedFacts(items, evidence, failedIds),
  });
  const before = structuredClone(input);
  const mixed = decideMixedBelt(input);
  assert.deepEqual(
    input,
    before,
    "mixed decision leaves supplied inputs unchanged",
  );
  const direct = directDecisions(items, scopeId, setting, evidence, failedIds);
  assert.deepEqual(
    mixed.map(({ outcome, reason, requiresHumanApproval }) => ({
      outcome,
      reason,
      requiresHumanApproval,
    })),
    direct,
  );
  return mixed;
}

test("moving a skill and named tool between shared-provider belts preserves only scope-matched approval history", () => {
  for (const setting of SETTINGS) {
    const originalBelt = makeBelt(SKILL_V1, TOOL_V1);
    const movedBelt = makeBelt(SKILL_V1, TOOL_V1);
    const originalItems = identities(originalBelt);
    const originalVersions = originalItems.map((item) => [
      item.id,
      item.version,
    ]);
    const beltAHistory = grant(BELT_A, setting, ["load"], originalVersions);
    const beltBHistory = grant(BELT_B, setting, ["download"], originalVersions);

    const originalInput = freezeDeep({
      belt: originalBelt,
      evidence: beltAHistory,
      facts: mixedFacts(originalItems, () => beltAHistory),
    });
    const originalSnapshot = structuredClone(originalInput);
    const originalRows = assertMatchesDirect(
      originalInput.belt,
      BELT_A,
      setting,
      (item) =>
        setting === "never-ask"
          ? originalInput.evidence
          : evidenceForItem(setting, BELT_A, "load", item, item.version),
    );
    assert.deepEqual(
      originalRows.map((row) => row.outcome),
      ["allowed", "allowed"],
    );
    assert.deepEqual(
      originalInput,
      originalSnapshot,
      "original decision leaves inputs unchanged",
    );

    const movedItems = identities(movedBelt);
    const moveSnapshot = structuredClone({
      movedBelt,
      beltBHistory,
      movedItems,
    });
    const movedRows = assertMatchesDirect(movedBelt, BELT_B, setting, (item) =>
      setting === "never-ask"
        ? beltAHistory
        : evidenceForItem(setting, BELT_A, "load", item, item.version),
    );
    assert.deepEqual(
      movedRows.map((row) => row.outcome),
      ["approval-required", "approval-required"],
      "history for the former belt cannot establish coverage in the destination belt",
    );
    assert.deepEqual({ movedBelt, beltBHistory, movedItems }, moveSnapshot);

    const destinationRows = assertMatchesDirect(
      movedBelt,
      BELT_B,
      setting,
      (item) =>
        setting === "never-ask"
          ? beltBHistory
          : evidenceForItem(setting, BELT_B, "download", item, item.version),
    );
    assert.deepEqual(
      destinationRows.map((row) => row.outcome),
      ["approval-required", "approval-required"],
      "destination history for another operation does not cover load",
    );

    const updatedBelt = makeBelt(SKILL_V2, TOOL_V2);
    const updatedItems = identities(updatedBelt);
    const returnRows = assertMatchesDirect(
      updatedBelt,
      BELT_A,
      setting,
      (item) =>
        evidenceForItem(
          setting,
          BELT_A,
          "load",
          item,
          item.id.includes("shared-provider/") ? TOOL_V1 : SKILL_V1,
        ),
    );
    assert.deepEqual(
      returnRows.map((row) => row.outcome),
      setting === "one-time"
        ? ["approval-required", "approval-required"]
        : ["soft-warning", "soft-warning"],
      "returning after an update follows the documented version policy",
    );
    assert.equal(updatedItems.length, 2);
  }
});

test("new members follow the belt setting and failed checks pause loads in every belt state", () => {
  for (const setting of SETTINGS) {
    const belt = makeBelt(SKILL_V1, TOOL_V1, true);
    const items = identities(belt);
    const versions = items
      .filter((item) => !item.isNewItem)
      .map((item) => [item.id, item.version]);
    const history = grant(BELT_A, setting, ["load"], versions);
    const itemEvidence = (item) => {
      if (setting === "never-ask") return history;
      const approvedItem = item.isNewItem ? items[0] : item;
      return evidenceForItem(
        setting,
        BELT_A,
        "load",
        approvedItem,
        approvedItem.version,
      );
    };
    const base = assertMatchesDirect(belt, BELT_A, setting, itemEvidence);
    assert.deepEqual(
      base.map((row) => row.outcome),
      setting === "never-ask"
        ? ["allowed", "allowed", "allowed"]
        : ["allowed", "allowed", "approval-required"],
    );

    const failed = assertMatchesDirect(belt, BELT_A, setting, itemEvidence, [
      items[0].id,
      items[1].id,
      items[2].id,
    ]);
    assert.deepEqual(
      failed.map((row) => row.outcome),
      ["paused", "paused", "paused"],
    );
  }
});
