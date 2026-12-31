import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const REPO = "github.com/example-org/shared-skills";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const SCOPE_ID = "belt:identical-version-owners";
const SERVER_A = "server-a";
const SERVER_B = "server-b";
const TOOL_NAME = "run_task";
const OWNERS = [
  {
    id: `${REPO}/one`,
    toolId: `${SERVER_A}/${TOOL_NAME}`,
    path: "one",
    server: SERVER_A,
    history: ["load"],
  },
  {
    id: `${REPO}/two`,
    toolId: `${SERVER_B}/${TOOL_NAME}`,
    path: "two",
    server: SERVER_B,
    history: ["download", "load"],
  },
];

function evidence(itemId, operations, version = COMMIT) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    operations,
    observedVersions: [{ itemId, version }],
  };
}

function belt() {
  return {
    items: [
      ...OWNERS.map((owner) => ({
        kind: "skill",
        name: owner.path,
        repo: REPO,
        path: owner.path,
        commit: COMMIT,
      })),
      ...OWNERS.map((owner) => ({
        kind: "tool",
        server: owner.server,
        package: `npm:@example/${owner.server}@1.0.0`,
        tools: [{ name: TOOL_NAME, fingerprint: FINGERPRINT }],
      })),
    ],
  };
}

function factsFor(
  owners,
  evidenceByItem,
  { failedOwner, operation = "load" } = {},
) {
  return {
    belt: belt(),
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    skillFacts: owners.map((owner) => ({
      repo: REPO,
      path: owner.path,
      commit: COMMIT,
      isNewItem: false,
      scan: owner.id === failedOwner ? "failed" : "passed",
      evidence: evidenceByItem[owner.id],
    })),
    toolFacts: owners.map((owner) => ({
      server: owner.server,
      name: TOOL_NAME,
      fingerprint: FINGERPRINT,
      isNewItem: false,
      scan: owner.id === failedOwner ? "failed" : "passed",
      evidence: evidenceByItem[owner.toolId],
    })),
  };
}

function expectedIndividual(
  itemId,
  evidenceValue,
  { scan = "passed", operation = "load" } = {},
) {
  return decideApproval({
    operation,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "never-ask",
    itemId,
    currentVersion:
      itemId.includes("/") && itemId.startsWith("server-")
        ? FINGERPRINT
        : COMMIT,
    isNewItem: false,
    scan,
    evidence: evidenceValue,
  });
}

function assertMatchesIndividual(decision, expected, label) {
  assert.equal(decision.outcome, expected.outcome, label);
  assert.equal(
    decision.requiresHumanApproval,
    expected.requiresHumanApproval,
    label,
  );
}

test("identical versions keep approval evidence with its exact belt member", () => {
  const [ownerA, ownerB] = OWNERS;
  const evidenceA = evidence(ownerA.id, ownerA.history);
  const evidenceB = evidence(ownerB.id, ownerB.history);
  const toolEvidenceA = evidence(ownerA.toolId, ownerA.history, FINGERPRINT);
  const toolEvidenceB = evidence(ownerB.toolId, ownerB.history, FINGERPRINT);
  const keyed = {
    [ownerA.id]: evidenceA,
    [ownerB.id]: evidenceB,
    [ownerA.toolId]: toolEvidenceA,
    [ownerB.toolId]: toolEvidenceB,
  };

  const initial = decideMixedBelt(factsFor(OWNERS, keyed));
  assert.deepEqual(
    initial.map(({ itemId, outcome }) => [itemId, outcome]),
    [
      [ownerA.id, "allowed"],
      [ownerB.id, "allowed"],
      [`${SERVER_A}/${TOOL_NAME}`, "allowed"],
      [`${SERVER_B}/${TOOL_NAME}`, "allowed"],
    ],
  );
  for (const decision of initial) {
    assertMatchesIndividual(
      decision,
      expectedIndividual(decision.itemId, keyed[decision.itemId]),
      `initial ${decision.itemId}`,
    );
  }

  // Swap only the evidence values; the four definitions and their versions stay fixed.
  const rotated = {
    [ownerA.id]: evidenceB,
    [ownerB.id]: evidenceA,
    [ownerA.toolId]: toolEvidenceB,
    [ownerB.toolId]: toolEvidenceA,
  };
  const afterRotation = decideMixedBelt(factsFor(OWNERS, rotated));
  assert.deepEqual(
    afterRotation.map(({ outcome }) => outcome),
    ["unverified", "unverified", "unverified", "unverified"],
  );
  for (const decision of afterRotation) {
    assertMatchesIndividual(
      decision,
      expectedIndividual(decision.itemId, rotated[decision.itemId]),
      `rotated ${decision.itemId}`,
    );
  }

  // A sibling's observation at the same version cannot fill this owner's missing entry.
  const missingA = {
    ...evidenceA,
    observedVersions: [{ itemId: ownerB.id, version: COMMIT }],
  };
  const missingToolA = {
    ...toolEvidenceA,
    observedVersions: [{ itemId: ownerB.toolId, version: FINGERPRINT }],
  };
  const missingExact = {
    ...keyed,
    [ownerA.id]: missingA,
    [ownerA.toolId]: missingToolA,
  };
  const withoutExactMatch = decideMixedBelt(factsFor(OWNERS, missingExact));
  assert.equal(withoutExactMatch[0].outcome, "unverified");
  assert.equal(withoutExactMatch[2].outcome, "unverified");
  assert.equal(withoutExactMatch[1].outcome, "allowed");
  assert.equal(withoutExactMatch[3].outcome, "allowed");

  // Restore A's exact evidence and confirm B remains unchanged.
  const restored = decideMixedBelt(factsFor(OWNERS, keyed));
  assert.equal(restored[0].outcome, "allowed");
  assert.equal(restored[1].outcome, "allowed");
  assert.equal(restored[2].outcome, "allowed");
  assert.equal(restored[3].outcome, "allowed");

  const paused = decideMixedBelt(
    factsFor(OWNERS, keyed, { failedOwner: ownerA.id }),
  );
  assert.equal(paused[0].outcome, "paused");
  assert.equal(paused[2].outcome, "paused");
  assert.equal(paused[1].outcome, "allowed");
  assert.equal(paused[3].outcome, "allowed");

  const unanswered = decideMixedBelt(
    factsFor(OWNERS, keyed, { operation: "unload" }),
  );
  assert.ok(unanswered.every(({ outcome }) => outcome === "approval-required"));
});
