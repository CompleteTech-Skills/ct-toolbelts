import {
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type LoadScoreSequenceInput = {
  /** The existing score input and the single measurement used for every step. */
  initial: LoadScoreInput;
  /** Ordered additions. Each group is scored together as one step. */
  groups: readonly (readonly LoadItem[])[];
};

export type LoadScoreSequence = {
  initial: LoadScore;
  steps: readonly {
    /** One-based group index. */
    step: number;
    score: LoadScore;
  }[];
  /** First step at or above each displayed warning threshold; 0 means initial. */
  firstReached: {
    warning: number | null;
    slowDown: number | null;
    strongWarning: number | null;
  };
};

const LEVEL_RANK: Record<NonNullable<LoadScore["level"]>, number> = {
  good: 0,
  warning: 1,
  "slow-down": 2,
  "strong-warning": 3,
};

function wholeTokenItemValue(item: LoadItem): number | null {
  if (
    "definitionInContext" in item ||
    "inContext" in item ||
    "residentTokens" in item
  ) {
    return null;
  }
  const prototype = Object.getPrototypeOf(item);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(item);
  if (
    !keys.every(
      (key) =>
        typeof key === "string" &&
        (key === "kind" ||
          key === "tokens" ||
          key === "loaded" ||
          key === "resident") &&
        Object.hasOwn(
          Object.getOwnPropertyDescriptor(item, key) ?? {},
          "value",
        ),
    )
  ) {
    return null;
  }
  const tokens = item.tokens;
  if (
    (item.kind !== "skill" && item.kind !== "tool") ||
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    typeof item.loaded !== "boolean" ||
    (item.resident !== undefined && typeof item.resident !== "boolean")
  ) {
    return null;
  }
  return tokens;
}

/** Returns null when aggregation could change the original scorer's behavior. */
function scoreWholeTokenSequence(
  input: LoadScoreSequenceInput,
): LoadScoreSequence["steps"] | null {
  const startingItems = input.initial.items;
  const aggregateCount = input.initial.residentCount ?? 0;
  const aggregateTokens = input.initial.residentTokens ?? 0;
  if (
    !Number.isSafeInteger(aggregateCount) ||
    aggregateCount < 0 ||
    !Number.isSafeInteger(aggregateTokens) ||
    aggregateTokens < 0
  ) {
    return null;
  }
  let itemCount = aggregateCount;
  let tokens = aggregateTokens;
  let residentTokens = aggregateTokens;

  for (const item of startingItems) {
    const itemTokens = wholeTokenItemValue(item);
    if (itemTokens === null) return null;
    if (!item.loaded && !item.resident) continue;
    itemCount += 1;
    tokens += itemTokens;
    if (item.resident) residentTokens += itemTokens;
  }

  if (
    !Number.isSafeInteger(itemCount) ||
    !Number.isSafeInteger(tokens) ||
    !Number.isSafeInteger(residentTokens)
  ) {
    return null;
  }

  const totals: { count: number; tokens: number }[] = [];
  for (let groupIndex = 0; groupIndex < input.groups.length; groupIndex += 1) {
    if (
      !(groupIndex in input.groups) ||
      input.groups[groupIndex] === undefined
    ) {
      return null;
    }
    const group = input.groups[groupIndex];
    let groupCount = 0;
    let groupTokens = 0;
    for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
      if (!(itemIndex in group) || group[itemIndex] === undefined) return null;
      const item = group[itemIndex];
      const itemTokens = wholeTokenItemValue(item);
      if (itemTokens === null) return null;
      // Sequence additions are copied with resident:false before scoring.
      if (!item.loaded) continue;
      groupCount += 1;
      groupTokens += itemTokens;
    }
    itemCount += groupCount;
    tokens += groupTokens;
    if (
      !Number.isSafeInteger(itemCount) ||
      !Number.isSafeInteger(tokens) ||
      !Number.isSafeInteger(groupCount) ||
      !Number.isSafeInteger(groupTokens)
    ) {
      return null;
    }
    totals.push({ count: itemCount, tokens });
  }

  return totals.map(({ count, tokens: tokenTotal }, index) => {
    const nonresidentTokens = tokenTotal - residentTokens;
    const scoreInput: LoadScoreInput = {
      items:
        count === 0
          ? []
          : [{ kind: "tool", tokens: nonresidentTokens, loaded: true }],
      freeContext: input.initial.freeContext,
      totalContext: input.initial.totalContext,
      multiplier: input.initial.multiplier,
      ...(count === 0 ? {} : { residentCount: count, residentTokens }),
    };
    // The synthetic item carries the nonresident token total. The adjustment
    // cancels its item count so residentCount supplies the complete count.
    return {
      step: index + 1,
      score: calculateLoadScore(scoreInput, count === 0 ? 0 : -1),
    };
  });
}

/**
 * Scores ordered additions against one fixed context measurement. New groups
 * never become measured residents, even when the measurement uses free space.
 */
export function calculateLoadScoreSequence(
  input: LoadScoreSequenceInput,
): LoadScoreSequence {
  const initial = calculateLoadScore(input.initial);
  const firstReached = {
    warning: null as number | null,
    slowDown: null as number | null,
    strongWarning: null as number | null,
  };
  const recordReached = (level: LoadScore["level"], step: number) => {
    if (level === null) return;
    const rank = LEVEL_RANK[level];
    if (rank >= 1 && firstReached.warning === null) firstReached.warning = step;
    if (rank >= 2 && firstReached.slowDown === null)
      firstReached.slowDown = step;
    if (rank >= 3 && firstReached.strongWarning === null) {
      firstReached.strongWarning = step;
    }
  };

  recordReached(initial.level, 0);
  const linearSteps = scoreWholeTokenSequence(input);
  if (linearSteps !== null) {
    for (const { step, score } of linearSteps) {
      recordReached(score.level, step);
    }
    return { initial, steps: linearSteps, firstReached };
  }

  const items = [...input.initial.items];
  const steps: { step: number; score: LoadScore }[] = [];
  for (let index = 0; index < input.groups.length; index += 1) {
    if (!(index in input.groups) || input.groups[index] === undefined) {
      throw new TypeError(`groups[${index}] is missing`);
    }
    const group = input.groups[index];
    // These are additions after the measurement, so they cannot increase the
    // measured resident portion of freeContext.
    for (let itemIndex = 0; itemIndex < group.length; itemIndex += 1) {
      if (!(itemIndex in group) || group[itemIndex] === undefined) {
        throw new TypeError(`groups[${index}][${itemIndex}] is missing`);
      }
      items.push({ ...group[itemIndex], resident: false });
    }
    const score = calculateLoadScore({ ...input.initial, items });
    recordReached(score.level, index + 1);
    steps.push({ step: index + 1, score });
  }

  return { initial, steps, firstReached };
}
