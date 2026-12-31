/** Pure validation and explanation of a supplied approval operation history. */

import type { ApprovalFacts, ApprovalOperation } from "./approval-decisions.ts";
import {
  explainApprovalOperationGaps,
  type ApprovalOperationGaps,
  type ApprovalJourneyStepInput,
} from "./approval-operation-gaps.ts";

export interface ApprovalIncompleteStepReportInput {
  readonly itemId: string;
  readonly steps: readonly unknown[];
}

export interface ApprovalIncompleteStepReport {
  readonly itemId: string;
  /** Zero-based positions that cannot be passed safely to the gap explainer. */
  readonly invalidPositions: readonly number[];
  /** True when any step is malformed or requires human approval. */
  readonly unresolved: boolean;
  /** Null when malformed input prevents evaluation of the complete history. */
  readonly gaps: ApprovalOperationGaps | null;
}

const OPERATIONS: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isCompleteStep(value: unknown): value is ApprovalJourneyStepInput {
  if (
    !isRecord(value) ||
    !OPERATIONS.includes(value.operation as ApprovalOperation)
  ) {
    return false;
  }
  if (!isRecord(value.facts)) return false;
  return value.facts.operation === value.operation;
}

/**
 * Validate every history position before calling the existing decision
 * explainer. Invalid histories are returned unresolved as a whole, so valid
 * prefixes cannot be mistaken for a complete sequence.
 */
export function explainApprovalIncompleteStepReport(
  input: ApprovalIncompleteStepReportInput,
): ApprovalIncompleteStepReport {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.itemId !== "string" ||
    input.itemId.trim().length === 0 ||
    !Array.isArray(input.steps)
  ) {
    throw new TypeError("An item identity and ordered steps are required.");
  }

  const invalidPositions: number[] = [];
  for (let index = 0; index < input.steps.length; index += 1) {
    if (
      !Object.hasOwn(input.steps, index) ||
      !isCompleteStep(input.steps[index])
    ) {
      invalidPositions.push(index);
    }
  }

  if (invalidPositions.length > 0) {
    return Object.freeze({
      itemId: input.itemId,
      invalidPositions: Object.freeze(invalidPositions),
      unresolved: true,
      gaps: null,
    });
  }

  const gaps = explainApprovalOperationGaps({
    itemId: input.itemId,
    steps: input.steps as readonly ApprovalJourneyStepInput[],
  });
  return Object.freeze({
    itemId: input.itemId,
    invalidPositions: Object.freeze([]),
    unresolved: gaps.firstUnresolvedStep !== null,
    gaps,
  });
}
