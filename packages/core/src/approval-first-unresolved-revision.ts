/** Pure comparison of two operation journeys for the same item. */

import {
  explainApprovalOperationGaps,
  type ApprovalJourneyStep,
  type ApprovalOperationGaps,
  type ApprovalOperationGapsInput,
} from "./approval-operation-gaps.ts";

export type FirstUnresolvedMovement =
  "unchanged" | "resolved" | "introduced" | "moved-earlier" | "moved-later";

export type JourneyStepPresence = "paired" | "added" | "removed";

export type HypotheticalTransition =
  "unchanged" | "became-hypothetical" | "stopped-being-hypothetical";

export interface FirstUnresolvedTransition {
  readonly previousIndex: number | null;
  readonly nextIndex: number | null;
  readonly movement: FirstUnresolvedMovement;
  readonly previousStep: ApprovalJourneyStep | null;
  readonly nextStep: ApprovalJourneyStep | null;
}

export interface ApprovalJourneyStepRevision {
  readonly index: number;
  readonly presence: JourneyStepPresence;
  readonly previous: ApprovalJourneyStep | null;
  readonly next: ApprovalJourneyStep | null;
  readonly operationChanged: boolean;
  readonly outcomeChanged: boolean;
  readonly statusChanged: boolean;
  readonly requiresHumanApprovalChanged: boolean;
  readonly reasonChanged: boolean;
  readonly hypotheticalTransition: HypotheticalTransition;
}

export interface ApprovalFirstUnresolvedRevision {
  readonly itemId: string;
  readonly previous: ApprovalOperationGaps;
  readonly next: ApprovalOperationGaps;
  readonly firstUnresolved: FirstUnresolvedTransition;
  readonly steps: readonly ApprovalJourneyStepRevision[];
  readonly becameHypothetical: readonly ApprovalJourneyStepRevision[];
  readonly stoppedBeingHypothetical: readonly ApprovalJourneyStepRevision[];
}

function classifyMovement(
  previousIndex: number | null,
  nextIndex: number | null,
): FirstUnresolvedMovement {
  if (previousIndex === nextIndex) {
    return "unchanged";
  }
  if (previousIndex !== null && nextIndex === null) {
    return "resolved";
  }
  if (previousIndex === null && nextIndex !== null) {
    return "introduced";
  }
  return nextIndex! < previousIndex! ? "moved-earlier" : "moved-later";
}

function stepAt(
  gaps: ApprovalOperationGaps,
  index: number | null,
): ApprovalJourneyStep | null {
  return index === null ? null : (gaps.steps[index] ?? null);
}

/**
 * Compare two proposed operation journeys for the same item using
 * explainApprovalOperationGaps. Steps are aligned strictly by supplied
 * position so repeated attempts at the same operation remain distinct.
 * Unresolved evidence is preserved verbatim and never rewritten.
 */
export function compareApprovalFirstUnresolvedRevision(
  previous: ApprovalOperationGapsInput,
  next: ApprovalOperationGapsInput,
): ApprovalFirstUnresolvedRevision {
  const previousGaps = explainApprovalOperationGaps(previous);
  const nextGaps = explainApprovalOperationGaps(next);

  if (previousGaps.itemId !== nextGaps.itemId) {
    throw new TypeError(
      "Cannot compare operation journeys for different items.",
    );
  }

  const firstUnresolved: FirstUnresolvedTransition = Object.freeze({
    previousIndex: previousGaps.firstUnresolvedStep,
    nextIndex: nextGaps.firstUnresolvedStep,
    movement: classifyMovement(
      previousGaps.firstUnresolvedStep,
      nextGaps.firstUnresolvedStep,
    ),
    previousStep: stepAt(previousGaps, previousGaps.firstUnresolvedStep),
    nextStep: stepAt(nextGaps, nextGaps.firstUnresolvedStep),
  });

  const stepCount = Math.max(previousGaps.steps.length, nextGaps.steps.length);
  const steps: ApprovalJourneyStepRevision[] = [];
  const becameHypothetical: ApprovalJourneyStepRevision[] = [];
  const stoppedBeingHypothetical: ApprovalJourneyStepRevision[] = [];

  for (let index = 0; index < stepCount; index += 1) {
    const prevStep = stepAt(previousGaps, index);
    const nextStep = stepAt(nextGaps, index);
    const presence: JourneyStepPresence =
      prevStep !== null && nextStep !== null
        ? "paired"
        : prevStep === null
          ? "added"
          : "removed";

    let hypotheticalTransition: HypotheticalTransition = "unchanged";
    if (prevStep !== null && nextStep !== null) {
      if (
        prevStep.status !== "hypothetical" &&
        nextStep.status === "hypothetical"
      ) {
        hypotheticalTransition = "became-hypothetical";
      } else if (
        prevStep.status === "hypothetical" &&
        nextStep.status !== "hypothetical"
      ) {
        hypotheticalTransition = "stopped-being-hypothetical";
      }
    }

    const revision: ApprovalJourneyStepRevision = Object.freeze({
      index,
      presence,
      previous: prevStep,
      next: nextStep,
      operationChanged:
        prevStep !== null && nextStep !== null
          ? prevStep.operation !== nextStep.operation
          : false,
      outcomeChanged:
        prevStep !== null && nextStep !== null
          ? prevStep.outcome !== nextStep.outcome
          : false,
      statusChanged:
        prevStep !== null && nextStep !== null
          ? prevStep.status !== nextStep.status
          : false,
      requiresHumanApprovalChanged:
        prevStep !== null && nextStep !== null
          ? prevStep.requiresHumanApproval !== nextStep.requiresHumanApproval
          : false,
      reasonChanged:
        prevStep !== null && nextStep !== null
          ? prevStep.reason !== nextStep.reason
          : false,
      hypotheticalTransition,
    });

    steps.push(revision);
    if (hypotheticalTransition === "became-hypothetical") {
      becameHypothetical.push(revision);
    } else if (hypotheticalTransition === "stopped-being-hypothetical") {
      stoppedBeingHypothetical.push(revision);
    }
  }

  return Object.freeze({
    itemId: previousGaps.itemId,
    previous: previousGaps,
    next: nextGaps,
    firstUnresolved,
    steps: Object.freeze(steps),
    becameHypothetical: Object.freeze(becameHypothetical),
    stoppedBeingHypothetical: Object.freeze(stoppedBeingHypothetical),
  });
}
