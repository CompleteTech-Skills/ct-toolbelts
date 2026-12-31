/** Pure preview of approval decisions affected by one evidence correction. */

import {
  decideApproval,
  type ApprovalEvidence,
  type ApprovalFacts,
  type ApprovalOperation,
  type ApprovalOutcome,
} from "./approval-decisions.ts";

export interface ApprovalOperationCorrectionPreviewInput {
  readonly facts: readonly ApprovalFacts[];
  readonly scope: ApprovalEvidence["scope"];
  readonly scopeId: string;
  readonly identity: string;
  readonly evidence: ApprovalEvidence;
}

export interface ApprovalOperationCorrectionChange {
  readonly operation: ApprovalOperation;
  readonly itemId: string;
  readonly previousOutcome: ApprovalOutcome;
  readonly proposedOutcome: ApprovalOutcome;
  readonly previousRequiresHumanApproval: boolean;
  readonly proposedRequiresHumanApproval: boolean;
}

export interface ApprovalOperationCorrectionDetailedChange extends ApprovalOperationCorrectionChange {
  /** Zero-based position in the supplied facts array. */
  readonly inputIndex: number;
  /** Current row version; undefined for an unversioned search. */
  readonly currentVersion: string | undefined;
}

/**
 * Evaluate the same ordered facts before and after substituting evidence for
 * the exact scope, scope id, and item identity. No decisions are persisted.
 */
export function previewApprovalOperationCorrection(
  input: ApprovalOperationCorrectionPreviewInput,
): readonly ApprovalOperationCorrectionChange[] {
  return Object.freeze(
    previewApprovalOperationCorrectionDetailed(input).map(
      ({
        inputIndex: _inputIndex,
        currentVersion: _currentVersion,
        ...change
      }) => change,
    ),
  );
}

/** Evaluate a correction and retain each changed row's input identity. */
export function previewApprovalOperationCorrectionDetailed(
  input: ApprovalOperationCorrectionPreviewInput,
): readonly ApprovalOperationCorrectionDetailedChange[] {
  if (
    input === null ||
    typeof input !== "object" ||
    !Array.isArray(input.facts) ||
    typeof input.scopeId !== "string" ||
    input.scopeId.trim().length === 0 ||
    typeof input.identity !== "string" ||
    input.identity.trim().length === 0 ||
    input.evidence === null ||
    typeof input.evidence !== "object"
  ) {
    throw new TypeError(
      "Valid facts and a scoped replacement identity are required.",
    );
  }

  const replacement = input.evidence;
  const validScopes = new Set([
    "skill",
    "belt",
    "provider",
    "source",
    "organization",
  ]);
  const validSettings = new Set([
    "one-time",
    "one-time-plus-updates",
    "never-ask",
  ]);
  if (
    replacement.valid !== true ||
    !validScopes.has(input.scope) ||
    !validScopes.has(replacement.scope) ||
    !validSettings.has(replacement.setting) ||
    replacement.scope !== input.scope ||
    replacement.scopeId !== input.scopeId ||
    !Array.isArray(replacement.operations) ||
    (replacement.setting !== "never-ask" &&
      replacement.itemId !== input.identity)
  ) {
    throw new TypeError(
      "Replacement evidence does not match the correction scope and identity.",
    );
  }

  const replacementOperations = new Set<ApprovalOperation>([
    "search",
    "download",
    "load",
    "unload",
  ]);
  if (
    !replacement.operations.every((operation) =>
      replacementOperations.has(operation),
    )
  ) {
    throw new TypeError("Replacement evidence contains an invalid operation.");
  }

  const changes: ApprovalOperationCorrectionDetailedChange[] = [];
  for (const [inputIndex, facts] of input.facts.entries()) {
    if (facts === null || typeof facts !== "object") {
      throw new TypeError("Approval facts must be objects.");
    }
    const matches =
      facts.scope === input.scope &&
      facts.scopeId === input.scopeId &&
      (replacement.setting === "never-ask" || facts.itemId === input.identity);
    if (matches && facts.setting !== replacement.setting) {
      throw new TypeError(
        "Replacement evidence setting conflicts with matching facts.",
      );
    }

    const previous = decideApproval(facts);
    const proposed = decideApproval(
      matches ? ({ ...facts, evidence: replacement } as ApprovalFacts) : facts,
    );
    if (
      previous.outcome !== proposed.outcome ||
      previous.requiresHumanApproval !== proposed.requiresHumanApproval
    ) {
      changes.push(
        Object.freeze({
          inputIndex,
          currentVersion: facts.currentVersion,
          operation: facts.operation,
          itemId: facts.itemId ?? input.identity,
          previousOutcome: previous.outcome,
          proposedOutcome: proposed.outcome,
          previousRequiresHumanApproval: previous.requiresHumanApproval,
          proposedRequiresHumanApproval: proposed.requiresHumanApproval,
        }),
      );
    }
  }
  return Object.freeze(changes);
}
