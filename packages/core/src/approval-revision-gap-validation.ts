/** Fail-closed comparison of two supplied approval histories. */

import {
  compareApprovalFirstUnresolvedRevision,
  type ApprovalFirstUnresolvedRevision,
} from "./approval-first-unresolved-revision.ts";
import type { ApprovalJourneyStepInput } from "./approval-operation-gaps.ts";
import {
  explainApprovalIncompleteStepReport,
  type ApprovalIncompleteStepReport,
  type ApprovalIncompleteStepReportInput,
} from "./approval-incomplete-step-report.ts";

export interface ApprovalRevisionGapValidation {
  readonly itemId: string;
  readonly previous: ApprovalIncompleteStepReport;
  readonly next: ApprovalIncompleteStepReport;
  /** Original input positions that need correction on each side. */
  readonly review: Readonly<{
    previous: readonly number[];
    next: readonly number[];
  }>;
  /** Null until both complete histories can be compared. */
  readonly revision: ApprovalFirstUnresolvedRevision | null;
  /**
   * Null when incomplete input or a removed, substituted, or ambiguous step
   * prevents a reliable resolution claim.
   */
  readonly earlierQuestionResolved: boolean | null;
}

const VALID_SCOPES: ReadonlySet<string> = new Set([
  "skill",
  "belt",
  "provider",
  "source",
  "organization",
]);

function isNonblankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function sameNonblankOrBothAbsent(
  previous: unknown,
  next: unknown,
  required: boolean,
): boolean {
  if (!required && previous === undefined && next === undefined) {
    return true;
  }
  return (
    isNonblankString(previous) && isNonblankString(next) && previous === next
  );
}

function hasMatchingQuestionIdentity(
  previousStep: ApprovalJourneyStepInput | undefined,
  nextStep: ApprovalJourneyStepInput | undefined,
  itemId: string,
): boolean {
  if (previousStep === undefined || nextStep === undefined) {
    return false;
  }
  const previousFacts = previousStep.facts;
  const nextFacts = nextStep.facts;
  if (previousFacts === undefined || nextFacts === undefined) {
    return false;
  }
  if (
    previousStep.operation !== nextStep.operation ||
    previousFacts.operation !== nextFacts.operation
  ) {
    return false;
  }
  if (
    !VALID_SCOPES.has(previousFacts.scope) ||
    previousFacts.scope !== nextFacts.scope
  ) {
    return false;
  }
  if (
    !sameNonblankOrBothAbsent(previousFacts.scopeId, nextFacts.scopeId, true)
  ) {
    return false;
  }

  const isSearch = previousFacts.operation === "search";
  if (
    !sameNonblankOrBothAbsent(previousFacts.itemId, nextFacts.itemId, !isSearch)
  ) {
    return false;
  }
  if (previousFacts.itemId !== undefined && previousFacts.itemId !== itemId) {
    return false;
  }

  const isVersioned =
    previousFacts.operation === "download" ||
    previousFacts.operation === "load";
  return sameNonblankOrBothAbsent(
    previousFacts.currentVersion,
    nextFacts.currentVersion,
    isVersioned,
  );
}

/**
 * Validate each whole history before comparing its first unresolved step.
 * Invalid input on either side blocks every revision claim, including that an
 * earlier question was resolved. A resolution claim also requires the same
 * item, operation, scope, and applicable version at the compared position.
 */
export function compareApprovalRevisionGapValidation(
  previousInput: ApprovalIncompleteStepReportInput,
  nextInput: ApprovalIncompleteStepReportInput,
): ApprovalRevisionGapValidation {
  const previous = explainApprovalIncompleteStepReport(previousInput);
  const next = explainApprovalIncompleteStepReport(nextInput);
  if (previous.itemId !== next.itemId) {
    throw new TypeError(
      "Cannot compare operation journeys for different items.",
    );
  }

  const review = Object.freeze({
    previous: previous.invalidPositions,
    next: next.invalidPositions,
  });
  if (previous.gaps === null || next.gaps === null) {
    return Object.freeze({
      itemId: previous.itemId,
      previous,
      next,
      review,
      revision: null,
      earlierQuestionResolved: null,
    });
  }

  const revision = compareApprovalFirstUnresolvedRevision(
    {
      itemId: previous.itemId,
      steps: previousInput.steps as readonly ApprovalJourneyStepInput[],
    },
    {
      itemId: next.itemId,
      steps: nextInput.steps as readonly ApprovalJourneyStepInput[],
    },
  );
  let earlierQuestionResolved: boolean | null = false;
  if (revision.firstUnresolved.movement === "resolved") {
    const index = revision.firstUnresolved.previousIndex!;
    const previousStep = previousInput.steps[index] as ApprovalJourneyStepInput;
    const nextStep = Object.hasOwn(nextInput.steps, index)
      ? (nextInput.steps[index] as ApprovalJourneyStepInput)
      : undefined;
    earlierQuestionResolved = hasMatchingQuestionIdentity(
      previousStep,
      nextStep,
      previous.itemId,
    )
      ? true
      : null;
  }

  return Object.freeze({
    itemId: previous.itemId,
    previous,
    next,
    review,
    revision,
    earlierQuestionResolved,
  });
}
