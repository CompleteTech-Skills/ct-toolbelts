import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const commit = (letter) => letter.repeat(40);
const fingerprint = (letter) => `sha256:${letter.repeat(64)}`;
const reason =
  "The approved item changed; updates remain covered with a soft warning.";

function change(identity, previousVersion, currentVersion, item) {
  const itemId =
    identity.kind === "skill"
      ? `${identity.repo}/${identity.path}`
      : `${identity.server}/${identity.name}`;
  const facts = {
    operation: "load",
    scope: "belt",
    scopeId: "belt:review-fixture",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:review-fixture",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: previousVersion,
    },
  };
  return { identity, facts, item };
}

function row(identity, name, version, decision) {
  return {
    id: JSON.stringify(
      identity.kind === "skill"
        ? ["skill", identity.repo, identity.path]
        : ["tool", identity.server, identity.name],
    ),
    kind: identity.kind,
    name,
    version,
    provider: "Synthetic provider",
    trust: "Community",
    flags: [],
    decision,
  };
}

function render(rows, evidence) {
  return renderNodes(
    beltApprovalView(
      { requestId: "synthetic-review", belt: "synthetic-belt", items: rows },
      [],
      { operation: "load", evidence },
    ).body,
  );
}

test("partial review evidence keeps only unique mixed-item comparisons bound", () => {
  const skillA = {
    kind: "skill",
    repo: "github.com/example/review-skills",
    path: "alpha",
  };
  const skillB = {
    kind: "skill",
    repo: "github.com/example/review-skills",
    path: "beta",
  };
  const toolA = { kind: "tool", server: "alpha-server", name: "lookup" };
  const toolB = { kind: "tool", server: "beta-server", name: "lookup" };

  const changes = {
    skillA: change(skillA, commit("a"), commit("b"), {
      kind: "skill",
      itemId: "github.com/example/review-skills/alpha",
      name: "Alpha skill",
      repository: skillA.repo,
      currentCommit: commit("b"),
    }),
    skillB: change(skillB, commit("c"), commit("d"), {
      kind: "skill",
      itemId: "github.com/example/review-skills/beta",
      name: "Beta skill",
      repository: skillB.repo,
      currentCommit: commit("d"),
    }),
    toolA: change(toolA, fingerprint("1"), fingerprint("2"), {
      kind: "tool",
      itemId: "alpha-server/lookup",
      name: "lookup",
      server: toolA.server,
      currentFingerprint: fingerprint("2"),
      changedFields: ["description"],
    }),
    toolB: change(toolB, fingerprint("3"), fingerprint("4"), {
      kind: "tool",
      itemId: "beta-server/lookup",
      name: "lookup",
      server: toolB.server,
      currentFingerprint: fingerprint("4"),
      changedFields: ["inputSchema"],
    }),
  };
  const decisions = Object.fromEntries(
    Object.entries(changes).map(([key, evidence]) => [
      key,
      decideApproval(evidence.facts),
    ]),
  );
  for (const decision of Object.values(decisions)) {
    assert.deepEqual(decision, {
      outcome: "soft-warning",
      reason,
      requiresHumanApproval: false,
    });
  }

  // The review order differs from evidence order; beta skill evidence is absent,
  // while alpha tool evidence is duplicated and therefore ambiguous.
  const rows = [
    row(toolB, "lookup", fingerprint("4"), decisions.toolB),
    row(skillA, "Alpha skill", commit("b"), decisions.skillA),
    row(toolA, "lookup", fingerprint("2"), decisions.toolA),
    row(skillB, "Beta skill", commit("d"), decisions.skillB),
  ];
  const partialEvidence = [
    changes.toolB,
    changes.skillA,
    changes.toolA,
    { ...changes.toolA },
  ];
  const partialHtml = render(rows, partialEvidence);

  assert.equal((partialHtml.match(/<a href=/g) ?? []).length, 1);
  assert.match(
    partialHtml,
    new RegExp(
      `lookup on server beta-server changed from sha256:${"3".repeat(12)} to sha256:${"4".repeat(12)}`,
    ),
  );
  assert.match(partialHtml, /compare\/a{40}\.\.\.b{40}/);
  assert.doesNotMatch(partialHtml, /compare\/c{40}\.\.\.d{40}/);
  assert.doesNotMatch(
    partialHtml,
    /lookup on server alpha-server changed from/,
  );
  assert.match(partialHtml, /Alpha skill: The approved item changed/);
  assert.match(partialHtml, /Beta skill: The approved item changed/);
  assert.match(partialHtml, /lookup: The approved item changed/);

  const completeHtml = render(rows, [
    changes.skillB,
    changes.toolA,
    changes.toolB,
    changes.skillA,
  ]);
  assert.equal((completeHtml.match(/<a href=/g) ?? []).length, 2);
  for (const version of [commit("a"), commit("b"), commit("c"), commit("d")]) {
    assert.ok(completeHtml.includes(version));
  }
  for (const version of [fingerprint("2"), fingerprint("4")]) {
    assert.ok(completeHtml.includes(version));
  }
  for (const [previous, current] of [
    ["1", "2"],
    ["3", "4"],
  ]) {
    assert.ok(
      completeHtml.includes(
        `changed from sha256:${previous.repeat(12)} to sha256:${current.repeat(12)}`,
      ),
    );
  }
  assert.match(
    completeHtml,
    new RegExp(`compare/${commit("a")}\\.\\.\\.${commit("b")}`),
  );
  assert.match(
    completeHtml,
    new RegExp(`compare/${commit("c")}\\.\\.\\.${commit("d")}`),
  );
  assert.match(
    completeHtml,
    new RegExp(
      `lookup on server alpha-server changed from sha256:${"1".repeat(12)} to sha256:${"2".repeat(12)}`,
    ),
  );
  assert.match(
    completeHtml,
    new RegExp(
      `lookup on server beta-server changed from sha256:${"3".repeat(12)} to sha256:${"4".repeat(12)}`,
    ),
  );
});
