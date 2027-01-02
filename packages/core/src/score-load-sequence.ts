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

function wholeTokenItem(
  item: LoadItem,
  includeResident: boolean,
): { tokens: number; present: boolean; countsAsResident: boolean } | null {
  if (item === null || typeof item !== "object" || "residentTokens" in item) {
    return null;
  }
  const prototype = Object.getPrototypeOf(item);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(item);
  let hasResident = false;
  let hasInContext = false;
  let hasDefinitionInContext = false;
  for (const key of keys) {
    if (typeof key !== "string") return null;
    if (key === "resident") hasResident = true;
    else if (key === "inContext") hasInContext = true;
    else if (key === "definitionInContext") hasDefinitionInContext = true;
    else if (key !== "kind" && key !== "tokens" && key !== "loaded") {
      return null;
    }
    const descriptor = Object.getOwnPropertyDescriptor(item, key);
    if (
      !descriptor ||
      !Object.hasOwn(descriptor, "value") ||
      !descriptor.enumerable
    ) {
      return null;
    }
  }
  if (
    (!hasInContext && "inContext" in item) ||
    (!hasDefinitionInContext && "definitionInContext" in item)
  ) {
    return null;
  }
  const kind = item.kind;
  const tokens = item.tokens;
  const loaded = item.loaded;
  const resident = hasResident ? item.resident : undefined;
  const inContext = hasInContext ? item.inContext : undefined;
  const definitionInContext = hasDefinitionInContext
    ? item.definitionInContext
    : undefined;
  if (
    (kind !== "skill" && kind !== "tool") ||
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    typeof loaded !== "boolean" ||
    (resident !== undefined && typeof resident !== "boolean") ||
    (inContext !== undefined && typeof inContext !== "boolean") ||
    (definitionInContext !== undefined &&
      typeof definitionInContext !== "boolean")
  ) {
    return null;
  }
  const countsAsResidentFlag = includeResident && Boolean(resident);
  const present =
    inContext !== false &&
    Boolean(loaded || countsAsResidentFlag || inContext) &&
    !(kind === "tool" && definitionInContext === false);
  return {
    tokens,
    present,
    countsAsResident: countsAsResidentFlag && present,
  };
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
    const parsed = wholeTokenItem(item, true);
    if (parsed === null) return null;
    if (!parsed.present) continue;
    itemCount += 1;
    tokens += parsed.tokens;
    if (parsed.countsAsResident) residentTokens += parsed.tokens;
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
      const parsed = wholeTokenItem(item, false);
      if (parsed === null) return null;
      // Sequence additions are copied with resident:false before scoring.
      if (!parsed.present) continue;
      groupCount += 1;
      groupTokens += parsed.tokens;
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
