import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { compareApprovalDownloadLoadStages } from "../packages/core/src/approval-download-load-stages.ts";
import { previewApprovalOperationCorrectionDetailed } from "../packages/core/src/approval-operation-correction-preview.ts";
import { summarizeApprovalRepeatedAttemptAmbiguity } from "../packages/core/src/approval-repeated-attempt-ambiguity.ts";

const VERSION_A = `sha256:${"a".repeat(64)}`;
const VERSION_B = `sha256:${"b".repeat(64)}`;
const TOOL_PRIMARY = "server-alpha/run_task";
const TOOL_NAMESAKE = "server-beta/run_task";
const PROVIDER_SCOPE_ID = "provider:alpha";
const BELT_SCOPE_ID = "belt:alpha";

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const nested of Object.values(value)) {
    deepFreeze(nested);
  }
  return value;
}

function makeEvidence({ scope, scopeId, itemId, approvedVersion, operations }) {
  return deepFreeze({
    valid: true,
    scope,
    scopeId,
    setting: "one-time",
    operations: [...operations],
    itemId,
    approvedVersion,
  });
}

function makeFacts({
  operation,
  scope,
  scopeId,
  itemId,
  version,
  evidence,
  scan = "passed",
}) {
  return deepFreeze({
    operation,
    scope,
    scopeId,
    setting: "one-time",
    itemId,
    currentVersion: version,
    isNewItem: false,
    scan,
    evidence,
  });
}

function applyProviderCorrection(factsList, scopeId, identity, replacement) {
  return deepFreeze(
    factsList.map((facts) =>
      facts.scope === "provider" &&
      facts.scopeId === scopeId &&
      facts.itemId === identity
        ? { ...facts, evidence: replacement }
        : facts,
    ),
  );
}

function buildStageLists(factsList) {
  const download = [];
  const load = [];
  for (const facts of factsList) {
    const item = Object.freeze({
      kind: "tool",
      itemId: facts.itemId,
      version: facts.currentVersion,
      facts,
      decision: decideApproval(facts),
    });
    if (facts.operation === "download") download.push(item);
    else if (facts.operation === "load") load.push(item);
  }
  return Object.freeze({
    download: Object.freeze(download),
    load: Object.freeze(load),
  });
}

function findGroup(groups, itemId, version) {
  return groups.find(
    (group) => group.itemId === itemId && group.version === version,
  );
}

function sortGroups(groups) {
  return [...groups].sort((left, right) => {
    const byItem = left.itemId.localeCompare(right.itemId);
    return byItem !== 0 ? byItem : left.version.localeCompare(right.version);
  });
}

function stripCounts(items) {
  return items.map(({ outcome, attempts, unmatchedAttempts }) => ({
    outcome,
    attempts,
    unmatchedAttempts,
  }));
}

test("provider evidence correction converges ambiguous load repeats and reversal restores ambiguity", () => {
  const providerInitialEvidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download"],
  });
  const providerCorrectedEvidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download", "load"],
  });
  const beltPrimaryEvidence = makeEvidence({
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download", "load"],
  });
  const beltVersionBEvidence = makeEvidence({
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_B,
    operations: ["download", "load"],
  });
  const namesakeProviderEvidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_NAMESAKE,
    approvedVersion: VERSION_A,
    operations: ["download"],
  });

  // Primary item has 3 downloads and 2 loads (1 unmatched attempt);
  // provider and belt scopes disagree on the load outcome.
  const initialFacts = deepFreeze([
    makeFacts({
      operation: "download",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
    makeFacts({
      operation: "download",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: beltPrimaryEvidence,
    }),
    makeFacts({
      operation: "download",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: beltPrimaryEvidence,
    }),
    // Control 1: second version of the same tool under belt scope.
    makeFacts({
      operation: "download",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_B,
      evidence: beltVersionBEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_B,
      evidence: beltVersionBEvidence,
    }),
    // Control 2: same-named tool under another server in the same provider scope.
    makeFacts({
      operation: "download",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_NAMESAKE,
      version: VERSION_A,
      evidence: namesakeProviderEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_NAMESAKE,
      version: VERSION_A,
      evidence: namesakeProviderEvidence,
    }),
  ]);

  const initialStages = buildStageLists(initialFacts);
  const initialSummary =
    summarizeApprovalRepeatedAttemptAmbiguity(initialStages);
  assert.equal(initialSummary.length, 3);

  const initialPrimary = findGroup(initialSummary, TOOL_PRIMARY, VERSION_A);
  assert.equal(initialPrimary.classification, "ambiguous-repeats");
  assert.equal(initialPrimary.unmatchedAttempts, 1);
  assert.deepEqual(stripCounts(initialPrimary.download), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: null },
  ]);
  assert.deepEqual(stripCounts(initialPrimary.load), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
  ]);

  const initialVersionB = findGroup(initialSummary, TOOL_PRIMARY, VERSION_B);
  assert.equal(initialVersionB.classification, "unique-pair");
  assert.equal(initialVersionB.unmatchedAttempts, 0);
  assert.deepEqual(stripCounts(initialVersionB.download), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
  ]);
  assert.deepEqual(stripCounts(initialVersionB.load), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
  ]);

  const initialNamesake = findGroup(initialSummary, TOOL_NAMESAKE, VERSION_A);
  assert.equal(initialNamesake.classification, "unique-pair");
  assert.equal(initialNamesake.unmatchedAttempts, 0);
  assert.deepEqual(stripCounts(initialNamesake.download), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: 0 },
  ]);
  assert.deepEqual(stripCounts(initialNamesake.load), [
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: 0 },
  ]);

  // Every rebuilt stage item agrees with decideApproval directly.
  const initialComparison = compareApprovalDownloadLoadStages(initialStages);
  assert.ok(
    initialComparison.every(
      (row) =>
        row.downloadDecisionMatchesRule !== false &&
        row.loadDecisionMatchesRule !== false,
    ),
  );

  // Preview correcting only the provider evidence for the primary item.
  const forwardPreview = previewApprovalOperationCorrectionDetailed({
    facts: initialFacts,
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    identity: TOOL_PRIMARY,
    evidence: providerCorrectedEvidence,
  });
  assert.deepEqual(forwardPreview, [
    {
      inputIndex: 3,
      currentVersion: VERSION_A,
      operation: "load",
      itemId: TOOL_PRIMARY,
      previousOutcome: "approval-required",
      proposedOutcome: "allowed",
      previousRequiresHumanApproval: true,
      proposedRequiresHumanApproval: false,
    },
  ]);

  const correctedFacts = applyProviderCorrection(
    initialFacts,
    PROVIDER_SCOPE_ID,
    TOOL_PRIMARY,
    providerCorrectedEvidence,
  );
  const correctedStages = buildStageLists(correctedFacts);
  const correctedSummary =
    summarizeApprovalRepeatedAttemptAmbiguity(correctedStages);

  const correctedPrimary = findGroup(correctedSummary, TOOL_PRIMARY, VERSION_A);
  assert.equal(correctedPrimary.classification, "interchangeable-repeats");
  assert.equal(correctedPrimary.unmatchedAttempts, 1);
  assert.deepEqual(stripCounts(correctedPrimary.download), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: 1 },
  ]);
  assert.deepEqual(stripCounts(correctedPrimary.load), [
    { outcome: "allowed", attempts: 2, unmatchedAttempts: 0 },
  ]);

  // Both controls remain unaffected after provider correction.
  assert.deepEqual(
    findGroup(correctedSummary, TOOL_PRIMARY, VERSION_B),
    initialVersionB,
  );
  assert.deepEqual(
    findGroup(correctedSummary, TOOL_NAMESAKE, VERSION_A),
    initialNamesake,
  );

  // Reversing the provider edit flips only inputIndex 3 back.
  const reversePreview = previewApprovalOperationCorrectionDetailed({
    facts: correctedFacts,
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    identity: TOOL_PRIMARY,
    evidence: providerInitialEvidence,
  });
  assert.deepEqual(reversePreview, [
    {
      inputIndex: 3,
      currentVersion: VERSION_A,
      operation: "load",
      itemId: TOOL_PRIMARY,
      previousOutcome: "allowed",
      proposedOutcome: "approval-required",
      previousRequiresHumanApproval: false,
      proposedRequiresHumanApproval: true,
    },
  ]);

  const reversedFacts = applyProviderCorrection(
    correctedFacts,
    PROVIDER_SCOPE_ID,
    TOOL_PRIMARY,
    providerInitialEvidence,
  );
  const reversedStages = buildStageLists(reversedFacts);
  const reversedSummary =
    summarizeApprovalRepeatedAttemptAmbiguity(reversedStages);

  assert.deepEqual(sortGroups(reversedSummary), sortGroups(initialSummary));

  // Reversing stage-list order does not change summary output.
  const permutedSummary = summarizeApprovalRepeatedAttemptAmbiguity({
    download: [...reversedStages.download].reverse(),
    load: [...reversedStages.load].reverse(),
  });
  assert.deepEqual(sortGroups(permutedSummary), sortGroups(initialSummary));
});

test("download-side disagreement keeps an unmatched load attempt unassigned until convergence", () => {
  const providerInitialEvidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["load"],
  });
  const providerCorrectedEvidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download", "load"],
  });
  const beltEvidence = makeEvidence({
    scope: "belt",
    scopeId: BELT_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download", "load"],
  });

  // 2 downloads (disagreeing across scopes) and 3 loads (1 unmatched load).
  const initialFacts = deepFreeze([
    makeFacts({
      operation: "download",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
    makeFacts({
      operation: "download",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: beltEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "belt",
      scopeId: BELT_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: beltEvidence,
    }),
    makeFacts({
      operation: "load",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence: providerInitialEvidence,
    }),
  ]);

  const initialSummary = summarizeApprovalRepeatedAttemptAmbiguity(
    buildStageLists(initialFacts),
  );
  const initialGroup = findGroup(initialSummary, TOOL_PRIMARY, VERSION_A);
  assert.equal(initialGroup.classification, "ambiguous-repeats");
  assert.equal(initialGroup.unmatchedAttempts, 1);
  assert.deepEqual(stripCounts(initialGroup.download), [
    { outcome: "allowed", attempts: 1, unmatchedAttempts: null },
    { outcome: "approval-required", attempts: 1, unmatchedAttempts: null },
  ]);
  assert.deepEqual(stripCounts(initialGroup.load), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: null },
  ]);

  const forwardPreview = previewApprovalOperationCorrectionDetailed({
    facts: initialFacts,
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    identity: TOOL_PRIMARY,
    evidence: providerCorrectedEvidence,
  });
  assert.deepEqual(forwardPreview, [
    {
      inputIndex: 0,
      currentVersion: VERSION_A,
      operation: "download",
      itemId: TOOL_PRIMARY,
      previousOutcome: "approval-required",
      proposedOutcome: "allowed",
      previousRequiresHumanApproval: true,
      proposedRequiresHumanApproval: false,
    },
  ]);

  const correctedFacts = applyProviderCorrection(
    initialFacts,
    PROVIDER_SCOPE_ID,
    TOOL_PRIMARY,
    providerCorrectedEvidence,
  );
  const correctedGroup = findGroup(
    summarizeApprovalRepeatedAttemptAmbiguity(buildStageLists(correctedFacts)),
    TOOL_PRIMARY,
    VERSION_A,
  );
  assert.equal(correctedGroup.classification, "interchangeable-repeats");
  assert.equal(correctedGroup.unmatchedAttempts, 1);
  assert.deepEqual(stripCounts(correctedGroup.download), [
    { outcome: "allowed", attempts: 2, unmatchedAttempts: 0 },
  ]);
  assert.deepEqual(stripCounts(correctedGroup.load), [
    { outcome: "allowed", attempts: 3, unmatchedAttempts: 1 },
  ]);

  const reversedFacts = applyProviderCorrection(
    correctedFacts,
    PROVIDER_SCOPE_ID,
    TOOL_PRIMARY,
    providerInitialEvidence,
  );
  assert.deepEqual(
    summarizeApprovalRepeatedAttemptAmbiguity(buildStageLists(reversedFacts)),
    initialSummary,
  );
});

test("mismatched replacement identity or scope is refused without modifying facts", () => {
  const evidence = makeEvidence({
    scope: "provider",
    scopeId: PROVIDER_SCOPE_ID,
    itemId: TOOL_PRIMARY,
    approvedVersion: VERSION_A,
    operations: ["download"],
  });
  const facts = deepFreeze([
    makeFacts({
      operation: "download",
      scope: "provider",
      scopeId: PROVIDER_SCOPE_ID,
      itemId: TOOL_PRIMARY,
      version: VERSION_A,
      evidence,
    }),
  ]);
  const snapshot = structuredClone(facts);

  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts,
        scope: "provider",
        scopeId: PROVIDER_SCOPE_ID,
        identity: TOOL_NAMESAKE,
        evidence,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      previewApprovalOperationCorrectionDetailed({
        facts,
        scope: "belt",
        scopeId: BELT_SCOPE_ID,
        identity: TOOL_PRIMARY,
        evidence,
      }),
    TypeError,
  );
  assert.deepEqual(facts, snapshot);
});
