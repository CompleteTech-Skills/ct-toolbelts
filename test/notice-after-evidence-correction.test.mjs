import assert from "node:assert/strict";
import test from "node:test";
import { previewApprovalOperationCorrectionDetailed } from "../packages/core/src/approval-operation-correction-preview.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";

const scope = "belt";
const scopeId = "belt:correction-notice";
const setting = "one-time-plus-updates";

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const commitC = "c".repeat(40);
const commitD = "d".repeat(40);

const fpA = `sha256:${"1".repeat(64)}`;
const fpB = `sha256:${"2".repeat(64)}`;
const fpC = `sha256:${"3".repeat(64)}`;
const fpD = `sha256:${"4".repeat(64)}`;

function makeEvidence(itemId, approvedVersion, overrides = {}) {
  return {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: ["download", "load"],
    itemId,
    approvedVersion,
    ...overrides,
  };
}

function makeFacts(itemId, currentVersion, evidence, overrides = {}) {
  return {
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
    ...overrides,
  };
}

function substitute(facts, replacement) {
  return {
    ...facts,
    evidence: replacement,
  };
}

function clone(value) {
  return structuredClone(value);
}

test("skill correction preview drives notice removal and corrected compare link", () => {
  const targetId = "skill:example-org/notes-skill";
  const targetRepo = "github.com/example-org/notes-skill";
  const namesakeId = "skill:other-org/notes-skill";
  const namesakeRepo = "github.com/other-org/notes-skill";
  const siblingId = "skill:example-org/sibling-skill";
  const siblingRepo = "github.com/example-org/sibling-skill";

  const items = [
    {
      kind: "skill",
      itemId: targetId,
      name: "notes-skill",
      repository: targetRepo,
      currentCommit: commitB,
    },
    {
      kind: "skill",
      itemId: targetId,
      name: "notes-skill",
      repository: targetRepo,
      currentCommit: commitC,
    },
    {
      kind: "skill",
      itemId: namesakeId,
      name: "notes-skill",
      repository: namesakeRepo,
      currentCommit: commitC,
    },
    {
      kind: "skill",
      itemId: siblingId,
      name: "sibling-skill",
      repository: siblingRepo,
      currentCommit: commitD,
    },
  ];

  const facts = [
    makeFacts(targetId, commitB, makeEvidence(targetId, commitA)),
    makeFacts(
      targetId,
      commitC,
      makeEvidence(targetId, commitA, { operations: ["download"] }),
    ),
    makeFacts(namesakeId, commitC, makeEvidence(namesakeId, commitA)),
    makeFacts(siblingId, commitD, makeEvidence(siblingId, commitA)),
  ];

  const replacement = makeEvidence(targetId, commitB);
  const originalFacts = clone(facts);
  const originalItems = clone(items);
  const originalReplacement = clone(replacement);

  const preview = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: targetId,
    evidence: replacement,
  });

  assert.deepEqual(
    preview.map(
      ({
        inputIndex,
        itemId,
        currentVersion,
        previousOutcome,
        proposedOutcome,
      }) => ({
        inputIndex,
        itemId,
        currentVersion,
        previousOutcome,
        proposedOutcome,
      }),
    ),
    [
      {
        inputIndex: 0,
        itemId: targetId,
        currentVersion: commitB,
        previousOutcome: "soft-warning",
        proposedOutcome: "allowed",
      },
      {
        inputIndex: 1,
        itemId: targetId,
        currentVersion: commitC,
        previousOutcome: "approval-required",
        proposedOutcome: "soft-warning",
      },
    ],
  );

  // Compare before and after for the exact changed row positions reported by preview.
  const transitions = new Map();
  for (const change of preview) {
    const rowFacts = facts[change.inputIndex];
    const rowItem = items[change.inputIndex];
    const before = createUpdateNoticeFromEvidence(rowFacts, rowItem);
    const after = createUpdateNoticeFromEvidence(
      substitute(rowFacts, replacement),
      rowItem,
    );

    assert.equal(before.decision.outcome, change.previousOutcome);
    assert.equal(after.decision.outcome, change.proposedOutcome);
    assert.equal(
      before.decision.requiresHumanApproval,
      change.previousRequiresHumanApproval,
    );
    assert.equal(
      after.decision.requiresHumanApproval,
      change.proposedRequiresHumanApproval,
    );

    transitions.set(change.inputIndex, { before, after });
  }

  // Row 0: warning removed because the corrected base matches commitB.
  const removed = transitions.get(0);
  assert.equal(removed.before.notice?.previousVersion, commitA);
  assert.equal(removed.before.notice?.currentVersion, commitB);
  assert.equal(
    removed.before.notice?.changesUrl,
    `https://github.com/example-org/notes-skill/compare/${commitA}...${commitB}`,
  );
  assert.equal(removed.after.previousVersion, null);
  assert.equal(removed.after.versionSource, null);
  assert.equal(removed.after.changedItem, null);
  assert.equal(removed.after.notice, null);

  // Row 1: warning added from corrected base commitB to commitC.
  const updated = transitions.get(1);
  assert.equal(updated.before.previousVersion, null);
  assert.equal(updated.before.versionSource, null);
  assert.equal(updated.before.changedItem, null);
  assert.equal(updated.before.notice, null);
  assert.equal(updated.after.previousVersion, commitB);
  assert.equal(updated.after.currentVersion, commitC);
  assert.equal(updated.after.versionSource, "exact-item");
  assert.equal(updated.after.notice?.previousVersion, commitB);
  assert.equal(updated.after.notice?.currentVersion, commitC);
  assert.equal(
    updated.after.notice?.changesUrl,
    `https://github.com/example-org/notes-skill/compare/${commitB}...${commitC}`,
  );
  assert.match(
    updated.after.notice?.text ?? "",
    new RegExp(
      `https://github\\.com/example-org/notes-skill/compare/${commitB}\\.\\.\\.${commitC}`,
    ),
  );

  // Unrelated namesake (row 2) and unchanged sibling (row 3) stay untouched.
  for (const index of [2, 3]) {
    assert.equal(
      preview.some((change) => change.inputIndex === index),
      false,
    );
    const before = createUpdateNoticeFromEvidence(facts[index], items[index]);
    const after = createUpdateNoticeFromEvidence(facts[index], items[index]);
    assert.deepEqual(after, before);
    assert.equal(after.decision.outcome, "soft-warning");
    assert.equal(after.previousVersion, commitA);
  }
  assert.equal(
    createUpdateNoticeFromEvidence(facts[2], items[2]).notice?.changesUrl,
    `https://github.com/other-org/notes-skill/compare/${commitA}...${commitC}`,
  );
  assert.equal(
    createUpdateNoticeFromEvidence(facts[3], items[3]).notice?.changesUrl,
    `https://github.com/example-org/sibling-skill/compare/${commitA}...${commitD}`,
  );

  assert.deepEqual(facts, originalFacts);
  assert.deepEqual(items, originalItems);
  assert.deepEqual(replacement, originalReplacement);
});

test("tool correction preview never fabricates links and clears removed warnings", () => {
  const targetId = "tool:server-alpha:search";
  const namesakeId = "tool:server-beta:search";
  const siblingId = "tool:server-alpha:fetch";

  const items = [
    {
      kind: "tool",
      itemId: targetId,
      name: "search",
      server: "server-alpha",
      currentFingerprint: fpB,
      changedFields: ["description"],
    },
    {
      kind: "tool",
      itemId: targetId,
      name: "search",
      server: "server-alpha",
      currentFingerprint: fpC,
      changedFields: ["inputSchema"],
    },
    {
      kind: "tool",
      itemId: namesakeId,
      name: "search",
      server: "server-beta",
      currentFingerprint: fpC,
    },
    {
      kind: "tool",
      itemId: siblingId,
      name: "fetch",
      server: "server-alpha",
      currentFingerprint: fpD,
    },
  ];

  const facts = [
    makeFacts(targetId, fpB, makeEvidence(targetId, fpA)),
    makeFacts(
      targetId,
      fpC,
      makeEvidence(targetId, fpA, { operations: ["download"] }),
    ),
    makeFacts(namesakeId, fpC, makeEvidence(namesakeId, fpA)),
    makeFacts(siblingId, fpD, makeEvidence(siblingId, fpA)),
  ];

  const replacement = makeEvidence(targetId, fpB);

  const preview = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: targetId,
    evidence: replacement,
  });

  assert.deepEqual(
    preview.map(
      ({ inputIndex, currentVersion, previousOutcome, proposedOutcome }) => ({
        inputIndex,
        currentVersion,
        previousOutcome,
        proposedOutcome,
      }),
    ),
    [
      {
        inputIndex: 0,
        currentVersion: fpB,
        previousOutcome: "soft-warning",
        proposedOutcome: "allowed",
      },
      {
        inputIndex: 1,
        currentVersion: fpC,
        previousOutcome: "approval-required",
        proposedOutcome: "soft-warning",
      },
    ],
  );

  // Row 0: warning removed.
  const removedBefore = createUpdateNoticeFromEvidence(facts[0], items[0]);
  const removedAfter = createUpdateNoticeFromEvidence(
    substitute(facts[0], replacement),
    items[0],
  );
  assert.equal(removedBefore.decision.outcome, "soft-warning");
  assert.equal(removedBefore.notice?.changesUrl, null);
  assert.equal(removedAfter.decision.outcome, "allowed");
  assert.equal(removedAfter.previousVersion, null);
  assert.equal(removedAfter.versionSource, null);
  assert.equal(removedAfter.changedItem, null);
  assert.equal(removedAfter.notice, null);

  // Row 1: warning added with old/new fingerprints and no fabricated link.
  const updatedBefore = createUpdateNoticeFromEvidence(facts[1], items[1]);
  const updatedAfter = createUpdateNoticeFromEvidence(
    substitute(facts[1], replacement),
    items[1],
  );
  assert.equal(updatedBefore.decision.outcome, "approval-required");
  assert.equal(updatedBefore.previousVersion, null);
  assert.equal(updatedBefore.notice, null);

  assert.equal(updatedAfter.decision.outcome, "soft-warning");
  assert.equal(updatedAfter.repository, null);
  assert.equal(updatedAfter.server, "server-alpha");
  assert.equal(updatedAfter.previousVersion, fpB);
  assert.equal(updatedAfter.currentVersion, fpC);
  assert.equal(updatedAfter.versionSource, "exact-item");
  assert.equal(updatedAfter.notice?.previousVersion, fpB);
  assert.equal(updatedAfter.notice?.currentVersion, fpC);
  assert.equal(updatedAfter.notice?.changesUrl, null);
  assert.doesNotMatch(updatedAfter.notice?.text ?? "", /https?:\/\//i);
  assert.match(
    updatedAfter.notice?.text ?? "",
    /search on server server-alpha/,
  );
  assert.match(updatedAfter.notice?.text ?? "", /inputSchema/);

  // Namesake on server-beta and unchanged sibling on server-alpha stay untouched.
  for (const index of [2, 3]) {
    assert.equal(
      preview.some((change) => change.inputIndex === index),
      false,
    );
    const result = createUpdateNoticeFromEvidence(facts[index], items[index]);
    assert.equal(result.decision.outcome, "soft-warning");
    assert.equal(result.notice?.changesUrl, null);
    assert.doesNotMatch(result.notice?.text ?? "", /https?:\/\//i);
  }
});

test("only soft warnings emit version pairs even when a base shift keeps the outcome", () => {
  const targetId = "skill:example-org/runner";
  const targetRepo = "github.com/example-org/runner";

  const itemB = {
    kind: "skill",
    itemId: targetId,
    name: "runner",
    repository: targetRepo,
    currentCommit: commitB,
  };
  const itemC = {
    kind: "skill",
    itemId: targetId,
    name: "runner",
    repository: targetRepo,
    currentCommit: commitC,
  };

  const facts = [
    makeFacts(targetId, commitB, makeEvidence(targetId, commitA)),
    makeFacts(targetId, commitC, makeEvidence(targetId, commitA)),
    makeFacts(targetId, commitC, makeEvidence(targetId, commitA), {
      scan: "failed",
    }),
  ];

  const replacement = makeEvidence(targetId, commitB);
  const preview = previewApprovalOperationCorrectionDetailed({
    facts,
    scope,
    scopeId,
    identity: targetId,
    evidence: replacement,
  });

  // Only row 0 changes outcome (soft-warning -> allowed).
  // Row 1 stays soft-warning, and row 2 stays paused.
  assert.deepEqual(
    preview.map(({ inputIndex, previousOutcome, proposedOutcome }) => ({
      inputIndex,
      previousOutcome,
      proposedOutcome,
    })),
    [
      {
        inputIndex: 0,
        previousOutcome: "soft-warning",
        proposedOutcome: "allowed",
      },
    ],
  );

  // Row 0 no longer emits old/new versions after substitution.
  const row0After = createUpdateNoticeFromEvidence(
    substitute(facts[0], replacement),
    itemB,
  );
  assert.equal(row0After.decision.outcome, "allowed");
  assert.equal(row0After.previousVersion, null);
  assert.equal(row0After.notice, null);

  // Row 1 still emits a soft warning, now linking from the corrected base commitB to commitC.
  const row1Before = createUpdateNoticeFromEvidence(facts[1], itemC);
  const row1After = createUpdateNoticeFromEvidence(
    substitute(facts[1], replacement),
    itemC,
  );
  assert.equal(row1Before.decision.outcome, "soft-warning");
  assert.equal(
    row1Before.notice?.changesUrl,
    `https://github.com/example-org/runner/compare/${commitA}...${commitC}`,
  );
  assert.equal(row1After.decision.outcome, "soft-warning");
  assert.equal(
    row1After.notice?.changesUrl,
    `https://github.com/example-org/runner/compare/${commitB}...${commitC}`,
  );

  // Row 2 remains paused and never emits old/new versions or a link.
  const row2After = createUpdateNoticeFromEvidence(
    substitute(facts[2], replacement),
    itemC,
  );
  assert.equal(row2After.decision.outcome, "paused");
  assert.equal(row2After.previousVersion, null);
  assert.equal(row2After.versionSource, null);
  assert.equal(row2After.changedItem, null);
  assert.equal(row2After.notice, null);
});
