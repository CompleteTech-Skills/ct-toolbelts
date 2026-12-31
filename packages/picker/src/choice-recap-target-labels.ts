/** Compose approval recap rows with the stable labels shown on their questions. */

import type { ApprovalChoiceRecapEntry } from "./approval-choice-recap.ts";
import { approvalChoiceRecapSection } from "./approval-choice-recap.ts";
import type {
  ApprovalChoiceDisambiguationComparison,
  ApprovalChoiceDisambiguationEntry,
} from "./approval-choice-subject-disambiguation.ts";
import type { ViewElement } from "./picker-view.ts";

export type ApprovalChoiceRecapTargetEntry = ApprovalChoiceRecapEntry & {
  /** Stable review, scope, and subject identity from approvalTargetKey. */
  readonly targetKey: string;
  /** Original target ID, retained so a removed target remains identifiable. */
  readonly subjectId: string;
};

type RecapTargetLabel = Pick<
  ApprovalChoiceDisambiguationEntry,
  "targetKey" | "scopeLabel" | "subjectName" | "subjectId"
>;

/**
 * Pair proposed choices with the visible question label using target identity.
 * Rows whose targets disappeared remain in the recap and are marked unavailable.
 */
export function approvalChoiceRecapWithTargetLabels(
  disambiguation: ApprovalChoiceDisambiguationComparison,
  entries: readonly ApprovalChoiceRecapTargetEntry[],
): ViewElement {
  if (
    disambiguation === null ||
    typeof disambiguation !== "object" ||
    !Array.isArray(disambiguation.entries)
  ) {
    throw new TypeError("Approval disambiguation comparison is required");
  }
  if (!Array.isArray(entries)) {
    throw new TypeError("Approval recap entries must be an array");
  }

  const labelsByKey = new Map<string, RecapTargetLabel>();
  for (const label of disambiguation.entries as readonly RecapTargetLabel[]) {
    if (
      label === null ||
      typeof label !== "object" ||
      typeof label.targetKey !== "string" ||
      label.targetKey.trim().length === 0
    ) {
      throw new TypeError("Approval disambiguation entry needs a target key");
    }
    if (labelsByKey.has(label.targetKey)) {
      throw new TypeError("Duplicate approval disambiguation target key");
    }
    labelsByKey.set(label.targetKey, label);
  }

  const labeledEntries = entries.map((entry) => {
    if (
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.targetKey !== "string" ||
      entry.targetKey.trim().length === 0
    ) {
      throw new TypeError("Approval recap entry needs a target key");
    }
    const label = labelsByKey.get(entry.targetKey);
    if (label === undefined) {
      return {
        ...entry,
        subjectName: `${entry.subjectName} (${entry.subjectId}; target is no longer available)`,
      };
    }
    return {
      ...entry,
      scopeLabel: label.scopeLabel,
      subjectName: `${label.subjectName} (${label.subjectId})`,
    };
  });

  return approvalChoiceRecapSection(labeledEntries);
}
