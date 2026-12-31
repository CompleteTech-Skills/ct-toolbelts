/** Pure explanation of approval reason changes after an evidence correction. */

import {
  decideApproval,
  type ApprovalFacts,
  type ApprovalOperation,
} from "./approval-decisions.ts";
import {
  previewApprovalOperationCorrectionDetailed,
  type ApprovalOperationCorrectionPreviewInput,
} from "./approval-operation-correction-preview.ts";

export interface ApprovalOperationCorrectionReasonChange {
  /** Zero-based position in the supplied facts array. */
  readonly inputIndex: number;
  readonly scope: ApprovalFacts["scope"];
  readonly scopeId: string;
  readonly operation: ApprovalOperation;
  readonly itemId: string;
  /** Current row version; undefined for an unversioned search. */
  readonly currentVersion: string | undefined;
  readonly previousReason: string;
  readonly proposedReason: string;
}

/**
 * Return changed decision reasons for every fact row. The detailed preview
 * performs the shared correction validation; reasons are then compared for
 * all rows, including those whose outcome and human-approval flag are stable.
 */
export function explainApprovalOperationCorrection(
  input: ApprovalOperationCorrectionPreviewInput,
): readonly ApprovalOperationCorrectionReasonChange[] {
  previewApprovalOperationCorrectionDetailed(input);
  const replacement = input.evidence;
  const changes: ApprovalOperationCorrectionReasonChange[] = [];

  for (const [inputIndex, facts] of input.facts.entries()) {
    const matches =
      facts.scope === input.scope &&
      facts.scopeId === input.scopeId &&
      (replacement.setting === "never-ask" || facts.itemId === input.identity);
    const previous = decideApproval(facts);
    const proposed = decideApproval(
      matches ? ({ ...facts, evidence: replacement } as ApprovalFacts) : facts,
    );
    if (previous.reason !== proposed.reason) {
      changes.push(
        Object.freeze({
          inputIndex,
          scope: facts.scope,
          scopeId: facts.scopeId,
          operation: facts.operation,
          itemId: facts.itemId ?? input.identity,
          currentVersion: facts.currentVersion,
          previousReason: previous.reason,
          proposedReason: proposed.reason,
        }),
      );
    }
  }
  return Object.freeze(changes);
}
