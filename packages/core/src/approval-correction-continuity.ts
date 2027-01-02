/** Separate approval-record repair from download-to-load version continuity. */

import {
  explainApprovalJourneyVersionDiscontinuity,
  type ApprovalJourneyVersionDiscontinuity,
} from "./approval-journey-version-discontinuity.ts";
import type { ApprovalOperationGapsInput } from "./approval-operation-gaps.ts";
import {
  compareApprovalRevisionGapValidation,
  type ApprovalRevisionGapValidation,
} from "./approval-revision-gap-validation.ts";

export interface ApprovalCorrectionContinuity {
  /** Approval record comparison, including original malformed positions. */
  readonly correction: ApprovalRevisionGapValidation;
  /** Null means malformed input prevented a whole-history version report. */
  readonly previousContinuity: ApprovalJourneyVersionDiscontinuity | null;
  /** Null means malformed input prevented a whole-history version report. */
  readonly nextContinuity: ApprovalJourneyVersionDiscontinuity | null;
  /** Load positions in the next history whose latest prior download differs. */
  readonly nextDiscontinuousLoadPositions: readonly number[] | null;
}

/**
 * Compare approval-history corrections and version continuity independently.
 * A repaired approval field can change a decision report, but never establishes
 * that a load's version matches the preceding download or grants permission.
 */
export function compareApprovalCorrectionContinuity(
  previous: ApprovalOperationGapsInput & { readonly steps: readonly unknown[] },
  next: ApprovalOperationGapsInput & { readonly steps: readonly unknown[] },
): ApprovalCorrectionContinuity {
  const correction = compareApprovalRevisionGapValidation(previous, next);
  const previousContinuity =
    correction.previous.gaps === null
      ? null
      : explainApprovalJourneyVersionDiscontinuity(previous);
  const nextContinuity =
    correction.next.gaps === null
      ? null
      : explainApprovalJourneyVersionDiscontinuity(next);

  return Object.freeze({
    correction,
    previousContinuity,
    nextContinuity,
    nextDiscontinuousLoadPositions:
      nextContinuity === null
        ? null
        : Object.freeze(
            nextContinuity.comparisons
              .filter((comparison) => comparison.status === "discontinuous")
              .map((comparison) => comparison.loadStepIndex),
          ),
  });
}
