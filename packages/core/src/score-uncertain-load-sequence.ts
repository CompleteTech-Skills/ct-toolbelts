import type { LoadItem } from "./load-score.ts";
import {
  compareRetentionUncertainty,
  type RetentionUncertaintyComparison,
  type RetentionUncertaintyInput,
} from "./score-retention-uncertainty.ts";

export type UncertainLoadSequenceInput = {
  /** Initial snapshot, fixed measurement, and uncertain unloaded item indexes. */
  initial: RetentionUncertaintyInput;
  /** Ordered additions. Each group is scored together as one step. */
  groups: readonly (readonly LoadItem[])[];
};

export type RetentionComparisonOutcome =
  "agree" | "disagree" | "unknown-context";

export type UncertainLoadSequenceComparison = RetentionUncertaintyComparison & {
  /** Distinguishes unknown context capacity from endpoint level agreement. */
  outcome: RetentionComparisonOutcome;
};

export type UncertainLoadSequenceStep = {
  /** One-based group index. */
  step: number;
  comparison: UncertainLoadSequenceComparison;
};

export type UncertainLoadSequence = {
  initial: UncertainLoadSequenceComparison;
  steps: readonly UncertainLoadSequenceStep[];
  /** First step where the endpoint levels disagree; 0 means initial. */
  firstDisagreementStep: number | null;
  /** Whether any prefix had unknown context capacity. */
  hasUnknownContext: boolean;
};

function classifyComparison(
  comparison: RetentionUncertaintyComparison,
): UncertainLoadSequenceComparison {
  const outcome: RetentionComparisonOutcome =
    comparison.noneRetained.level === null ||
    comparison.allRetained.level === null
      ? "unknown-context"
      : comparison.levelsDiffer
        ? "disagree"
        : "agree";
  return { ...comparison, outcome };
}

/**
 * Evaluates retention uncertainty across ordered additions against one fixed
 * context measurement without altering the scoring formula or deciding loads.
 */
export function scoreUncertainLoadSequence(
  input: UncertainLoadSequenceInput,
): UncertainLoadSequence {
  let firstDisagreementStep: number | null = null;
  let hasUnknownContext = false;

  const record = (
    comparison: UncertainLoadSequenceComparison,
    step: number,
  ) => {
    if (comparison.outcome === "unknown-context") {
      hasUnknownContext = true;
    } else if (
      comparison.outcome === "disagree" &&
      firstDisagreementStep === null
    ) {
      firstDisagreementStep = step;
    }
  };

  const initial = classifyComparison(
    compareRetentionUncertainty(input.initial),
  );
  record(initial, 0);

  const items: LoadItem[] = [...input.initial.items];
  const steps: UncertainLoadSequenceStep[] = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    if (!(index in input.groups) || input.groups[index] === undefined) {
      throw new TypeError(`groups[${index}] is missing`);
    }
    const group = input.groups[index];
    // Additions happen after the fixed measurement, so they never become
    // measured residents even when the snapshot uses freeContext.
    for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
      if (!(itemIndex in group) || group[itemIndex] === undefined) {
        throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
      }
      items.push({ ...group[itemIndex], resident: false });
    }
    const comparison = classifyComparison(
      compareRetentionUncertainty({ ...input.initial, items }),
    );
    const step = index + 1;
    record(comparison, step);
    steps.push({ step, comparison });
  }

  return {
    initial,
    steps,
    firstDisagreementStep,
    hasUnknownContext,
  };
}
