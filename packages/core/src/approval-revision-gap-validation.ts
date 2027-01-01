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
  /** Null when incomplete input prevents a reliable resolution claim. */
  readonly earlierQuestionResolved: boolean | null;
}

/**
 * Validate each whole history before comparing its first unresolved step.
 * Invalid input on either side blocks every revision claim, including that an
 * earlier question was resolved.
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
  return Object.freeze({
    itemId: previous.itemId,
    previous,
    next,
    review,
    revision,
    earlierQuestionResolved: revision.firstUnresolved.movement === "resolved",
  });
}
