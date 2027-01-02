import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";
import {
  compareRetentionUncertainty,
  projectRetentionEndpoint,
  validateUncertainItemIndexes,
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

function isWholeSafeNumber(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function canUseIncrementalInitial(
  input: RetentionUncertaintyInput,
  noneInitial: LoadScore,
  allInitial: LoadScore,
): boolean {
  if (
    (input.freeContext !== undefined &&
      !isWholeSafeNumber(input.freeContext)) ||
    (input.totalContext !== undefined &&
      !isWholeSafeNumber(input.totalContext)) ||
    (input.residentTokens !== undefined &&
      !isWholeSafeNumber(input.residentTokens)) ||
    (input.residentCount !== undefined &&
      !isWholeSafeNumber(input.residentCount))
  ) {
    return false;
  }
  if (
    !isWholeSafeNumber(noneInitial.itemCount) ||
    !isWholeSafeNumber(noneInitial.tokensUsed) ||
    (noneInitial.contextCapacity !== null &&
      !isWholeSafeNumber(noneInitial.contextCapacity)) ||
    !isWholeSafeNumber(allInitial.itemCount) ||
    !isWholeSafeNumber(allInitial.tokensUsed) ||
    (allInitial.contextCapacity !== null &&
      !isWholeSafeNumber(allInitial.contextCapacity))
  ) {
    return false;
  }
  for (const item of input.items) {
    if (
      !isWholeSafeNumber(item.tokens) ||
      (item.residentTokens !== undefined &&
        !isWholeSafeNumber(item.residentTokens))
    ) {
      return false;
    }
  }
  return true;
}

function scoreEndpoint(
  itemCount: number,
  tokensUsed: number,
  contextCapacity: number | null,
  multiplier: number | undefined,
): LoadScore {
  const summary: LoadScoreInput = {
    items: [],
    residentCount: itemCount,
    residentTokens: tokensUsed,
    ...(contextCapacity === null ? {} : { totalContext: contextCapacity }),
    ...(multiplier === undefined ? {} : { multiplier }),
  };
  return calculateLoadScore(summary);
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

  const uncertain = validateUncertainItemIndexes(
    input.initial.items,
    input.initial.uncertainItemIndexes ?? [],
  );
  const noneInitial = calculateLoadScore(
    projectRetentionEndpoint(input.initial, uncertain, false),
  );
  const allInitial = calculateLoadScore(
    projectRetentionEndpoint(input.initial, uncertain, true),
  );
  const initial = classifyComparison({
    noneRetained: noneInitial,
    allRetained: allInitial,
    levelsDiffer: noneInitial.level !== allInitial.level,
  });
  record(initial, 0);

  let incremental = canUseIncrementalInitial(
    input.initial,
    noneInitial,
    allInitial,
  );
  let noneCount = noneInitial.itemCount;
  let noneTokens = noneInitial.tokensUsed;
  let allCount = allInitial.itemCount;
  let allTokens = allInitial.tokensUsed;
  const noneCapacity = noneInitial.contextCapacity;
  const allCapacity = allInitial.contextCapacity;
  const multiplier = input.initial.multiplier;

  let prevNone = noneInitial;
  let prevAll = allInitial;
  let fallbackItems: LoadItem[] | null = incremental
    ? null
    : [...input.initial.items];

  const enableFallback = (upToGroupExclusive: number): LoadItem[] => {
    if (fallbackItems === null) {
      fallbackItems = [...input.initial.items];
      for (let g = 0; g < upToGroupExclusive; g += 1) {
        const pastGroup = input.groups[g];
        for (let i = 0; i < pastGroup.length; i += 1) {
          fallbackItems.push({ ...pastGroup[i], resident: false });
        }
      }
    }
    incremental = false;
    return fallbackItems;
  };

  const steps: UncertainLoadSequenceStep[] = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    if (!(index in input.groups) || input.groups[index] === undefined) {
      throw new TypeError(`groups[${index}] is missing`);
    }
    const group = input.groups[index];
    let comparison: UncertainLoadSequenceComparison;

    if (incremental) {
      let groupCount = 0;
      let groupTokens = 0;
      let groupCompatible = true;
      for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
        if (!(itemIndex in group) || group[itemIndex] === undefined) {
          throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
        }
        const rawItem = group[itemIndex];
        const tokens = rawItem.tokens;
        if (!isWholeSafeNumber(tokens)) {
          groupCompatible = false;
          break;
        }
        const present =
          rawItem.inContext !== false &&
          Boolean(rawItem.loaded || rawItem.inContext) &&
          !(rawItem.kind === "tool" && rawItem.definitionInContext === false);
        if (present) {
          groupCount += 1;
          const nextGroupTokens = groupTokens + (tokens === 0 ? 0 : tokens);
          if (
            !Number.isSafeInteger(groupCount) ||
            !Number.isSafeInteger(nextGroupTokens)
          ) {
            groupCompatible = false;
            break;
          }
          groupTokens = nextGroupTokens;
        }
      }

      if (groupCompatible) {
        const nextNoneCount = noneCount + groupCount;
        const nextNoneTokens = noneTokens + groupTokens;
        const nextAllCount = allCount + groupCount;
        const nextAllTokens = allTokens + groupTokens;
        if (
          Number.isSafeInteger(nextNoneCount) &&
          Number.isSafeInteger(nextNoneTokens) &&
          Number.isSafeInteger(nextAllCount) &&
          Number.isSafeInteger(nextAllTokens)
        ) {
          noneCount = nextNoneCount;
          noneTokens = nextNoneTokens;
          allCount = nextAllCount;
          allTokens = nextAllTokens;

          const noneRetained =
            groupCount === 0 && groupTokens === 0
              ? { ...prevNone }
              : scoreEndpoint(noneCount, noneTokens, noneCapacity, multiplier);
          const allRetained =
            groupCount === 0 && groupTokens === 0
              ? { ...prevAll }
              : scoreEndpoint(allCount, allTokens, allCapacity, multiplier);
          prevNone = noneRetained;
          prevAll = allRetained;
          comparison = classifyComparison({
            noneRetained,
            allRetained,
            levelsDiffer: noneRetained.level !== allRetained.level,
          });
        } else {
          groupCompatible = false;
        }
      }

      if (!groupCompatible) {
        const items = enableFallback(index);
        // Additions happen after the fixed measurement, so they never become
        // measured residents even when the snapshot uses freeContext.
        for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
          if (!(itemIndex in group) || group[itemIndex] === undefined) {
            throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
          }
          items.push({ ...group[itemIndex], resident: false });
        }
        comparison = classifyComparison(
          compareRetentionUncertainty({ ...input.initial, items }),
        );
      }
    } else {
      const items = fallbackItems!;
      // Additions happen after the fixed measurement, so they never become
      // measured residents even when the snapshot uses freeContext.
      for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
        if (!(itemIndex in group) || group[itemIndex] === undefined) {
          throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
        }
        items.push({ ...group[itemIndex], resident: false });
      }
      comparison = classifyComparison(
        compareRetentionUncertainty({ ...input.initial, items }),
      );
    }

    const step = index + 1;
    record(comparison!, step);
    steps.push({ step, comparison: comparison! });
  }

  return {
    initial,
    steps,
    firstDisagreementStep,
    hasUnknownContext,
  };
}
