import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreLevel,
} from "./load-score.ts";
import type { UncertainLoadSequenceInput } from "./score-uncertain-load-sequence.ts";

export const LOAD_SCORE_LEVELS: readonly LoadScoreLevel[] = [
  "good",
  "warning",
  "slow-down",
  "strong-warning",
];

export const DEFAULT_MAX_UNCERTAIN_ITEMS = 12;

export type RetentionLevelReachabilityInput = UncertainLoadSequenceInput & {
  /**
   * Maximum number of uncertain retained items allowed for exhaustive subset
   * enumeration (2^n subsets per prefix). Defaults to DEFAULT_MAX_UNCERTAIN_ITEMS.
   * Larger sets return incomplete reachability without claiming impossible levels.
   */
  maxUncertainItems?: number;
};

export type LevelWitness = {
  /** Displayed level achieved by this witness subset. */
  level: LoadScoreLevel;
  /** Sorted uncertain item indexes retained in context to achieve this level. */
  retainedItemIndexes: readonly number[];
  /** Score returned by calculateLoadScore for this witness subset. */
  score: LoadScore;
};

export type PrefixReachabilityOutcome =
  "complete" | "incomplete" | "unknown-context";

export type PrefixLevelReachability = {
  /** 0 for the initial snapshot, 1..groups.length for each added group. */
  step: number;
  outcome: PrefixReachabilityOutcome;
  /** True only when all 2^n subsets were evaluated and context capacity is known. */
  complete: boolean;
  uncertainItemCount: number;
  maxUncertainItems: number;
  /** Number of subsets evaluated for this prefix. */
  evaluatedSubsetCount: number;
  noneRetained: LoadScore;
  allRetained: LoadScore;
  endpointLevelsDiffer: boolean;
  /** Displayed levels observed to be reachable, in canonical severity order. */
  reachableLevels: readonly LoadScoreLevel[];
  /** One witness subset per reachable level, in canonical severity order. */
  witnesses: readonly LevelWitness[];
  /**
   * Levels strictly between the endpoint levels proven unreachable.
   * Always empty when outcome is not "complete".
   */
  skippedIntermediateLevels: readonly LoadScoreLevel[];
  /**
   * Levels proven impossible. Always empty when outcome is not "complete"
   * so larger sets never claim impossible levels.
   */
  impossibleLevels: readonly LoadScoreLevel[];
};

export type RetentionLevelReachability = {
  maxUncertainItems: number;
  uncertainItemCount: number;
  /** True when the uncertain set fits the bound and context capacity is known at every prefix. */
  enumerationComplete: boolean;
  /** Whether any prefix had unknown context capacity. */
  hasUnknownContext: boolean;
  initial: PrefixLevelReachability;
  steps: readonly PrefixLevelReachability[];
};

function validateMaxUncertainItems(value: number | undefined): number {
  const limit = value ?? DEFAULT_MAX_UNCERTAIN_ITEMS;
  if (!Number.isInteger(limit) || !Number.isSafeInteger(limit) || limit < 0) {
    throw new RangeError("maxUncertainItems must be a non-negative integer");
  }
  return limit;
}

function validateUncertainIndexes(
  items: readonly LoadItem[],
  indexes: readonly number[] | undefined,
): readonly number[] {
  const raw = indexes ?? [];
  const seen = new Set<number>();

  for (const index of raw) {
    if (!Number.isInteger(index) || index < 0 || index >= items.length) {
      throw new RangeError(
        "uncertain item indexes must identify items in the snapshot",
      );
    }
    if (seen.has(index)) {
      throw new RangeError("uncertain item indexes must be unique");
    }
    seen.add(index);

    const item = items[index];
    if (
      item.loaded ||
      item.inContext === true ||
      (item.resident && item.inContext !== false)
    ) {
      throw new RangeError(
        "uncertain item indexes must identify an unloaded item whose retention is unknown",
      );
    }
  }

  return [...seen].sort((a, b) => a - b);
}

function scoreSubset(
  input: UncertainLoadSequenceInput,
  items: readonly LoadItem[],
  uncertainSet: ReadonlySet<number>,
  retainedSet: ReadonlySet<number>,
): LoadScore {
  return calculateLoadScore({
    ...input.initial,
    items: items.map((item, index) => {
      if (!uncertainSet.has(index)) return item;
      return {
        ...item,
        inContext: retainedSet.has(index),
        // Pin measurement-time resident tokens so releasing or retaining an
        // uncertain resident never changes contextCapacity.
        ...(item.resident && item.residentTokens === undefined
          ? {
              residentTokens:
                item.kind === "tool" && item.definitionInContext === false
                  ? 0
                  : item.tokens,
            }
          : {}),
      };
    }),
  });
}

function recordWitness(
  witnesses: Map<LoadScoreLevel, LevelWitness>,
  retainedItemIndexes: readonly number[],
  score: LoadScore,
): void {
  if (score.level === null || witnesses.has(score.level)) return;
  witnesses.set(score.level, {
    level: score.level,
    retainedItemIndexes,
    score,
  });
}

function evaluatePrefix(
  step: number,
  input: UncertainLoadSequenceInput,
  items: readonly LoadItem[],
  sortedUncertain: readonly number[],
  uncertainSet: ReadonlySet<number>,
  maxUncertainItems: number,
): PrefixLevelReachability {
  const uncertainItemCount = sortedUncertain.length;
  const emptyRetained = new Set<number>();
  const allRetainedSet = new Set<number>(sortedUncertain);

  const noneRetained = scoreSubset(input, items, uncertainSet, emptyRetained);
  const allRetained =
    uncertainItemCount === 0
      ? noneRetained
      : scoreSubset(input, items, uncertainSet, allRetainedSet);

  const endpointLevelsDiffer = noneRetained.level !== allRetained.level;

  if (noneRetained.level === null || allRetained.level === null) {
    return {
      step,
      outcome: "unknown-context",
      complete: false,
      uncertainItemCount,
      maxUncertainItems,
      evaluatedSubsetCount: uncertainItemCount === 0 ? 1 : 2,
      noneRetained,
      allRetained,
      endpointLevelsDiffer: false,
      reachableLevels: [],
      witnesses: [],
      skippedIntermediateLevels: [],
      impossibleLevels: [],
    };
  }

  const witnessMap = new Map<LoadScoreLevel, LevelWitness>();

  if (uncertainItemCount > maxUncertainItems) {
    recordWitness(witnessMap, [], noneRetained);
    recordWitness(witnessMap, [...sortedUncertain], allRetained);
    const orderedLevels = LOAD_SCORE_LEVELS.filter((level) =>
      witnessMap.has(level),
    );
    return {
      step,
      outcome: "incomplete",
      complete: false,
      uncertainItemCount,
      maxUncertainItems,
      evaluatedSubsetCount: 2,
      noneRetained,
      allRetained,
      endpointLevelsDiffer,
      reachableLevels: orderedLevels,
      witnesses: orderedLevels.map((level) => witnessMap.get(level)!),
      skippedIntermediateLevels: [],
      impossibleLevels: [],
    };
  }

  const subsetCount = 1 << uncertainItemCount;
  recordWitness(witnessMap, [], noneRetained);

  for (let mask = 1; mask < subsetCount - 1; mask += 1) {
    const retainedIndexes: number[] = [];
    const retainedSet = new Set<number>();
    for (let bit = 0; bit < uncertainItemCount; bit += 1) {
      if ((mask & (1 << bit)) !== 0) {
        const itemIndex = sortedUncertain[bit];
        retainedIndexes.push(itemIndex);
        retainedSet.add(itemIndex);
      }
    }
    const score = scoreSubset(input, items, uncertainSet, retainedSet);
    recordWitness(witnessMap, retainedIndexes, score);
  }

  if (uncertainItemCount > 0) {
    recordWitness(witnessMap, [...sortedUncertain], allRetained);
  }

  const reachableLevels = LOAD_SCORE_LEVELS.filter((level) =>
    witnessMap.has(level),
  );
  const witnesses = reachableLevels.map((level) => witnessMap.get(level)!);

  const lowIndex = LOAD_SCORE_LEVELS.indexOf(noneRetained.level);
  const highIndex = LOAD_SCORE_LEVELS.indexOf(allRetained.level);
  const minIndex = Math.min(lowIndex, highIndex);
  const maxIndex = Math.max(lowIndex, highIndex);

  const skippedIntermediateLevels = LOAD_SCORE_LEVELS.filter(
    (level, index) =>
      index > minIndex && index < maxIndex && !witnessMap.has(level),
  );
  const impossibleLevels = LOAD_SCORE_LEVELS.filter(
    (level) => !witnessMap.has(level),
  );

  return {
    step,
    outcome: "complete",
    complete: true,
    uncertainItemCount,
    maxUncertainItems,
    evaluatedSubsetCount: subsetCount,
    noneRetained,
    allRetained,
    endpointLevelsDiffer,
    reachableLevels,
    witnesses,
    skippedIntermediateLevels,
    impossibleLevels,
  };
}

/**
 * Pure companion to scoreUncertainLoadSequence that enumerates subsets of a
 * bounded set of uncertain retained items to report which displayed load-score
 * levels are actually attainable (with one witness subset per level) at each
 * prefix, without altering the multiplier, warning policy, or measured capacity.
 */
export function scoreRetentionLevelReachability(
  input: RetentionLevelReachabilityInput,
): RetentionLevelReachability {
  const maxUncertainItems = validateMaxUncertainItems(input.maxUncertainItems);
  const sortedUncertain = validateUncertainIndexes(
    input.initial.items,
    input.initial.uncertainItemIndexes,
  );
  const uncertainSet = new Set<number>(sortedUncertain);

  const initial = evaluatePrefix(
    0,
    input,
    input.initial.items,
    sortedUncertain,
    uncertainSet,
    maxUncertainItems,
  );

  let hasUnknownContext = initial.outcome === "unknown-context";
  const items: LoadItem[] = [...input.initial.items];
  const steps: PrefixLevelReachability[] = [];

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
    const prefix = evaluatePrefix(
      index + 1,
      input,
      items,
      sortedUncertain,
      uncertainSet,
      maxUncertainItems,
    );
    if (prefix.outcome === "unknown-context") {
      hasUnknownContext = true;
    }
    steps.push(prefix);
  }

  return {
    maxUncertainItems,
    uncertainItemCount: sortedUncertain.length,
    enumerationComplete:
      sortedUncertain.length <= maxUncertainItems && !hasUnknownContext,
    hasUnknownContext,
    initial,
    steps,
  };
}
