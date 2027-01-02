import assert from "node:assert/strict";
import test from "node:test";
import { reviewApprovalEvidenceConflicts } from "../packages/core/src/approval-evidence-conflict-review.ts";
import { explainApprovalOperationGaps } from "../packages/core/src/approval-operation-gaps.ts";
import { decideMixedBelt } from "../packages/core/src/mixed-belt-decisions.ts";

const SETTINGS = ["one-time", "one-time-plus-updates", "never-ask"];
const OPERATIONS = ["search", "download", "load", "unload"];
const SCOPE_ID = "belt:paused-and-unverified-tools";
const TOOL_NAME = "inspect_links";
const ALPHA_SERVER = "alpha";
const BETA_SERVER = "beta";
const ALPHA_ID = `${ALPHA_SERVER}/${TOOL_NAME}`;
const BETA_ID = `${BETA_SERVER}/${TOOL_NAME}`;
const ALPHA_FP = `sha256:${"1".repeat(64)}`;
const BETA_FP = `sha256:${"2".repeat(64)}`;
const BETA_OLD_FP = `sha256:${"3".repeat(64)}`;

function toolEntry(server, fingerprint, name = TOOL_NAME) {
  return { kind: "tool", server, tools: [{ name, fingerprint }] };
}

function toolFact(server, fingerprint, overrides = {}) {
  return {
    server,
    name: TOOL_NAME,
    fingerprint,
    isNewItem: false,
    scan: "passed",
    ...overrides,
  };
}

function evidenceFor(setting, itemId, approvedVersion) {
  return {
    valid: true,
    scope: "belt",
    scopeId: SCOPE_ID,
    setting,
    operations: [...OPERATIONS],
    ...(setting === "never-ask"
      ? {
          observedVersions: [
            { itemId: ALPHA_ID, version: ALPHA_FP },
            { itemId: BETA_ID, version: approvedVersion },
          ],
        }
      : {
          itemId,
          approvedVersion,
        }),
  };
}

function journeySteps(setting, itemId, currentVersion, loadScan, evidence) {
  return [
    {
      operation: "search",
      facts: {
        operation: "search",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        itemId,
        currentVersion,
        evidence,
      },
    },
    {
      operation: "download",
      facts: {
        operation: "download",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        itemId,
        currentVersion,
        isNewItem: false,
        scan: "missing",
        evidence,
      },
    },
    {
      operation: "load",
      facts: {
        operation: "load",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        itemId,
        currentVersion,
        isNewItem: false,
        scan: loadScan,
        evidence,
      },
    },
    {
      operation: "unload",
      facts: {
        operation: "unload",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        itemId,
        currentVersion,
        isNewItem: false,
        scan: "passed",
        evidence,
      },
    },
  ];
}

function decisionByItem(decisions, itemId) {
  const match = decisions.find((entry) => entry.itemId === itemId);
  assert.ok(match, `expected decision for ${itemId}`);
  return match;
}

test("paused tool and conflicting namesake sibling explain independently across settings and member orders", async (t) => {
  for (const setting of SETTINGS) {
    for (const order of ["forward", "reversed"]) {
      await t.test(`${setting} (${order} member order)`, () => {
        const alphaEvidence = evidenceFor(setting, ALPHA_ID, ALPHA_FP);
        const betaEvidence = evidenceFor(setting, BETA_ID, BETA_FP);
        const alphaItem = toolEntry(ALPHA_SERVER, ALPHA_FP);
        const betaItem = toolEntry(BETA_SERVER, BETA_FP);
        const items =
          order === "forward" ? [alphaItem, betaItem] : [betaItem, alphaItem];

        const alphaFailedFact = toolFact(ALPHA_SERVER, ALPHA_FP, {
          scan: "failed",
          evidence: alphaEvidence,
        });
        const betaConflictingFacts = [
          toolFact(BETA_SERVER, BETA_FP, {
            isNewItem: false,
            scan: "passed",
            evidence: betaEvidence,
          }),
          toolFact(BETA_SERVER, BETA_FP, {
            isNewItem: true,
            scan: "passed",
            evidence: betaEvidence,
          }),
        ];

        const ambiguousInput = {
          belt: { items },
          operation: "load",
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          toolFacts:
            order === "forward"
              ? [alphaFailedFact, ...betaConflictingFacts]
              : [...betaConflictingFacts, alphaFailedFact],
          skillFacts: [],
        };
        const ambiguousSnapshot = structuredClone(ambiguousInput);

        const ambiguousReview = reviewApprovalEvidenceConflicts(ambiguousInput);
        const directAmbiguous = decideMixedBelt(ambiguousInput);
        assert.deepStrictEqual(ambiguousReview.decisions, directAmbiguous);
        assert.deepStrictEqual(ambiguousInput, ambiguousSnapshot);

        assert.deepStrictEqual(
          ambiguousReview.decisions.map((entry) => entry.itemId),
          order === "forward" ? [ALPHA_ID, BETA_ID] : [BETA_ID, ALPHA_ID],
        );

        const pausedDecision = decisionByItem(
          ambiguousReview.decisions,
          ALPHA_ID,
        );
        assert.equal(pausedDecision.server, ALPHA_SERVER);
        assert.equal(pausedDecision.name, TOOL_NAME);
        assert.equal(pausedDecision.version, ALPHA_FP);
        assert.equal(pausedDecision.outcome, "paused");
        assert.equal(pausedDecision.requiresHumanApproval, true);
        assert.equal(
          pausedDecision.reason,
          "The security scan failed; the item is paused.",
        );

        const unverifiedDecision = decisionByItem(
          ambiguousReview.decisions,
          BETA_ID,
        );
        assert.equal(unverifiedDecision.server, BETA_SERVER);
        assert.equal(unverifiedDecision.name, TOOL_NAME);
        assert.equal(unverifiedDecision.version, BETA_FP);
        assert.equal(unverifiedDecision.outcome, "unverified");
        assert.equal(unverifiedDecision.requiresHumanApproval, true);
        assert.equal(
          unverifiedDecision.reason,
          "More than one tool fact matches this server and tool.",
        );

        assert.equal(ambiguousReview.unresolved.length, 1);
        const conflict = ambiguousReview.unresolved[0];
        assert.equal(conflict.itemId, BETA_ID);
        assert.equal(conflict.server, BETA_SERVER);
        assert.equal(conflict.name, TOOL_NAME);
        assert.equal(conflict.version, BETA_FP);
        assert.equal(conflict.outcome, "unverified");
        assert.equal(conflict.requiresHumanApproval, true);
        assert.equal(conflict.cause, "conflicting-facts");
        assert.equal(conflict.factSource, "toolFacts");
        assert.equal(conflict.competingFactCount, 2);
        assert.deepStrictEqual(conflict.disagreeingFields, ["isNewItem"]);
        assert.equal(conflict.hasContradiction, true);
        assert.deepStrictEqual(
          conflict.factPositions,
          order === "forward" ? [1, 2] : [0, 1],
        );
        assert.deepStrictEqual(ambiguousReview.counts, {
          totalMembers: 2,
          unresolved: 1,
          missingEvidence: 0,
          conflictingFacts: 1,
          identicalDuplicateFacts: 0,
          versionMismatch: 0,
          unknown: 0,
        });

        const alphaGapInput = {
          itemId: ALPHA_ID,
          steps: journeySteps(
            setting,
            ALPHA_ID,
            ALPHA_FP,
            "failed",
            alphaEvidence,
          ),
        };
        const alphaGapSnapshot = structuredClone(alphaGapInput);
        const alphaGaps = explainApprovalOperationGaps(alphaGapInput);
        assert.deepStrictEqual(alphaGapInput, alphaGapSnapshot);
        assert.equal(alphaGaps.itemId, ALPHA_ID);
        assert.equal(alphaGaps.firstUnresolvedStep, 2);
        assert.deepStrictEqual(
          alphaGaps.steps.map(
            ({ operation, outcome, status, requiresHumanApproval }) => [
              operation,
              outcome,
              status,
              requiresHumanApproval,
            ],
          ),
          [
            ["search", "allowed", "completed", false],
            ["download", "allowed", "completed", false],
            ["load", "paused", "unresolved", true],
            ["unload", "allowed", "hypothetical", false],
          ],
        );
        assert.equal(alphaGaps.steps[2].reason, pausedDecision.reason);

        const betaAmbiguousGapInput = {
          itemId: BETA_ID,
          steps: journeySteps(
            setting,
            BETA_ID,
            BETA_FP,
            "ambiguous",
            betaEvidence,
          ),
        };
        const betaAmbiguousGaps = explainApprovalOperationGaps(
          betaAmbiguousGapInput,
        );
        assert.equal(betaAmbiguousGaps.firstUnresolvedStep, 2);
        assert.deepStrictEqual(
          betaAmbiguousGaps.steps.map(
            ({ operation, outcome, status, requiresHumanApproval }) => [
              operation,
              outcome,
              status,
              requiresHumanApproval,
            ],
          ),
          [
            ["search", "allowed", "completed", false],
            ["download", "allowed", "completed", false],
            ["load", "unverified", "unresolved", true],
            ["unload", "allowed", "hypothetical", false],
          ],
        );
        assert.equal(
          betaAmbiguousGaps.steps[2].reason,
          "Scan evidence is missing, ambiguous, or invalid.",
        );

        // Correct only the ambiguous member while the paused sibling still fails scan at load.
        const correctedFact = toolFact(BETA_SERVER, BETA_FP, {
          isNewItem: false,
          scan: "passed",
          evidence: betaEvidence,
        });
        const correctedInput = {
          belt: { items },
          operation: "load",
          scope: "belt",
          scopeId: SCOPE_ID,
          setting,
          toolFacts:
            order === "forward"
              ? [alphaFailedFact, correctedFact]
              : [correctedFact, alphaFailedFact],
          skillFacts: [],
        };
        const correctedSnapshot = structuredClone(correctedInput);
        const correctedReview = reviewApprovalEvidenceConflicts(correctedInput);
        assert.deepStrictEqual(
          correctedReview.decisions,
          decideMixedBelt(correctedInput),
        );
        assert.deepStrictEqual(correctedInput, correctedSnapshot);
        assert.equal(correctedReview.unresolved.length, 0);
        assert.deepStrictEqual(correctedReview.counts, {
          totalMembers: 2,
          unresolved: 0,
          missingEvidence: 0,
          conflictingFacts: 0,
          identicalDuplicateFacts: 0,
          versionMismatch: 0,
          unknown: 0,
        });

        const alphaStillPaused = decisionByItem(
          correctedReview.decisions,
          ALPHA_ID,
        );
        assert.equal(alphaStillPaused.version, ALPHA_FP);
        assert.equal(alphaStillPaused.outcome, "paused");
        assert.equal(alphaStillPaused.requiresHumanApproval, true);
        assert.equal(
          alphaStillPaused.reason,
          "The security scan failed; the item is paused.",
        );

        const betaNowAllowed = decisionByItem(
          correctedReview.decisions,
          BETA_ID,
        );
        assert.equal(betaNowAllowed.version, BETA_FP);
        assert.equal(betaNowAllowed.outcome, "allowed");
        assert.equal(betaNowAllowed.requiresHumanApproval, false);
        assert.equal(
          betaNowAllowed.reason,
          "The exact approved version matches.",
        );

        const betaCorrectedGaps = explainApprovalOperationGaps({
          itemId: BETA_ID,
          steps: journeySteps(
            setting,
            BETA_ID,
            BETA_FP,
            "passed",
            betaEvidence,
          ),
        });
        assert.equal(betaCorrectedGaps.firstUnresolvedStep, null);
        assert.deepStrictEqual(
          betaCorrectedGaps.steps.map(({ operation, outcome, status }) => [
            operation,
            outcome,
            status,
          ]),
          [
            ["search", "allowed", "completed"],
            ["download", "allowed", "completed"],
            ["load", "allowed", "completed"],
            ["unload", "allowed", "completed"],
          ],
        );

        const alphaStillGapped = explainApprovalOperationGaps(alphaGapInput);
        assert.equal(alphaStillGapped.firstUnresolvedStep, 2);
        assert.equal(alphaStillGapped.steps[2].outcome, "paused");
        assert.equal(alphaStillGapped.steps[2].status, "unresolved");
        assert.equal(alphaStillGapped.steps[3].status, "hypothetical");
      });
    }
  }
});

test("corrected namesake tool keeps exact version rules while failed-scan sibling stays paused", async (t) => {
  for (const [setting, expectedOutcome, expectedRequiresHuman] of [
    ["one-time", "approval-required", true],
    ["one-time-plus-updates", "soft-warning", false],
    ["never-ask", "soft-warning", false],
  ]) {
    await t.test(setting, () => {
      const alphaEvidence = evidenceFor(setting, ALPHA_ID, ALPHA_FP);
      const betaOldEvidence = evidenceFor(setting, BETA_ID, BETA_OLD_FP);
      const review = reviewApprovalEvidenceConflicts({
        belt: {
          items: [
            toolEntry(ALPHA_SERVER, ALPHA_FP),
            toolEntry(BETA_SERVER, BETA_FP),
          ],
        },
        operation: "load",
        scope: "belt",
        scopeId: SCOPE_ID,
        setting,
        toolFacts: [
          toolFact(ALPHA_SERVER, ALPHA_FP, {
            scan: "failed",
            evidence: alphaEvidence,
          }),
          toolFact(BETA_SERVER, BETA_FP, {
            isNewItem: false,
            scan: "passed",
            evidence: betaOldEvidence,
          }),
        ],
        skillFacts: [],
      });

      const alphaDecision = decisionByItem(review.decisions, ALPHA_ID);
      assert.equal(alphaDecision.version, ALPHA_FP);
      assert.equal(alphaDecision.outcome, "paused");
      assert.equal(alphaDecision.requiresHumanApproval, true);
      assert.equal(
        alphaDecision.reason,
        "The security scan failed; the item is paused.",
      );

      const betaDecision = decisionByItem(review.decisions, BETA_ID);
      assert.equal(betaDecision.version, BETA_FP);
      assert.equal(betaDecision.outcome, expectedOutcome);
      assert.equal(betaDecision.requiresHumanApproval, expectedRequiresHuman);
      assert.equal(review.unresolved.length, 0);

      const betaGaps = explainApprovalOperationGaps({
        itemId: BETA_ID,
        steps: journeySteps(
          setting,
          BETA_ID,
          BETA_FP,
          "passed",
          betaOldEvidence,
        ),
      });
      assert.equal(betaGaps.steps[1].outcome, expectedOutcome);
      assert.equal(
        betaGaps.steps[1].status,
        expectedRequiresHuman ? "unresolved" : "completed",
      );
      assert.equal(betaGaps.steps[2].outcome, expectedOutcome);
      assert.equal(
        betaGaps.steps[2].status,
        expectedRequiresHuman ? "hypothetical" : "completed",
      );
      assert.equal(
        betaGaps.steps[3].status,
        expectedRequiresHuman ? "hypothetical" : "completed",
      );
      assert.equal(
        betaGaps.firstUnresolvedStep,
        expectedRequiresHuman ? 1 : null,
      );
    });
  }
});
