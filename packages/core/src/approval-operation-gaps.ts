/** Read-only explanation of the approval decisions in a proposed item journey. */

import {
  decideApproval,
  type ApprovalDecision,
  type ApprovalFacts,
  type ApprovalOperation,
} from "./approval-decisions.ts";

/** One requested operation and its independently supplied approval facts. */
export interface ApprovalJourneyStepInput {
  readonly operation: ApprovalOperation;
  readonly facts?: ApprovalFacts;
}

/** Facts for one proposed item's ordered operations. */
export interface ApprovalOperationGapsInput {
  readonly itemId: string;
  readonly steps: readonly ApprovalJourneyStepInput[];
}

export type ApprovalJourneyStepStatus =
  "completed" | "unresolved" | "hypothetical";

/** A decision for one operation, retaining decideApproval's outcome and reason. */
export interface ApprovalJourneyStep extends ApprovalDecision {
  readonly index: number;
  readonly operation: ApprovalOperation;
  readonly status: ApprovalJourneyStepStatus;
}

/** Ordered decisions and the first step that still requires human resolution. */
export interface ApprovalOperationGaps {
  readonly itemId: string;
  readonly firstUnresolvedStep: number | null;
  readonly steps: readonly ApprovalJourneyStep[];
}

const validOperations: readonly ApprovalOperation[] = [
  "search",
  "download",
  "load",
  "unload",
];

function isApprovalOperation(value: unknown): value is ApprovalOperation {
  return validOperations.some((operation) => operation === value);
}

function unresolved(reason: string): ApprovalDecision {
  return Object.freeze({
    outcome: "unverified",
    reason,
    requiresHumanApproval: true,
  });
}

/**
 * Explain which requested operations are resolved using only caller-supplied
 * facts. Each operation is decided independently. Once a step needs a person,
 * later decisions remain visible but are marked hypothetical.
 */
export function explainApprovalOperationGaps(
  input: ApprovalOperationGapsInput,
): ApprovalOperationGaps {
  if (
    input === null ||
    typeof input !== "object" ||
    typeof input.itemId !== "string" ||
    input.itemId.trim().length === 0 ||
    !Array.isArray(input.steps)
  ) {
    throw new TypeError("An item identity and ordered steps are required.");
  }

  let firstUnresolvedStep: number | null = null;
  const steps: ApprovalJourneyStep[] = [];
  for (let index = 0; index < input.steps.length; index += 1) {
    if (!Object.hasOwn(input.steps, index)) {
      throw new TypeError(`Journey step ${index} is missing.`);
    }
    const step = input.steps[index];
    if (
      step === null ||
      typeof step !== "object" ||
      !isApprovalOperation(step.operation)
    ) {
      throw new TypeError(
        `Journey step ${index} is missing a recognized operation.`,
      );
    }

    let result: ApprovalDecision;
    if (
      step.facts === undefined ||
      step.facts === null ||
      typeof step.facts !== "object"
    ) {
      result = unresolved(
        `Facts for the requested ${step.operation} operation are missing.`,
      );
    } else if (step.facts.operation !== step.operation) {
      result = unresolved(
        "Supplied facts do not match the requested operation.",
      );
    } else if (
      step.facts.operation !== "search" &&
      step.facts.itemId !== input.itemId
    ) {
      result = unresolved("Supplied facts identify a different item.");
    } else if (
      step.facts.operation === "search" &&
      step.facts.itemId !== undefined &&
      step.facts.itemId !== input.itemId
    ) {
      result = unresolved("Supplied facts identify a different item.");
    } else {
      result = decideApproval(step.facts);
    }

    const unresolvedHere = result.requiresHumanApproval;
    if (unresolvedHere && firstUnresolvedStep === null) {
      firstUnresolvedStep = index;
    }
    const status: ApprovalJourneyStepStatus =
      firstUnresolvedStep !== null && index > firstUnresolvedStep
        ? "hypothetical"
        : unresolvedHere
          ? "unresolved"
          : "completed";
    steps.push(
      Object.freeze({
        index,
        operation: step.operation,
        ...result,
        status,
      }),
    );
  }

  return Object.freeze({
    itemId: input.itemId,
    firstUnresolvedStep,
    steps: Object.freeze(steps),
  });
}
