import {
  addDecimalNumbers,
  calculateLoadScore,
  type LoadItem,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type ScoreJointExpansion = {
  itemIndex: number;
  additionalTokens: number;
};

export type ScoreJointExpansionResult = {
  baseline: LoadScore;
  steps: readonly {
    step: number;
    itemIndex: number;
    additionalTokens: number;
    score: LoadScore;
  }[];
  finalScore: LoadScore;
  firstCrossing: {
    step: number;
    itemIndex: number;
    from: NonNullable<LoadScore["level"]>;
    to: NonNullable<LoadScore["level"]>;
    score: LoadScore;
  } | null;
};

function isCounted(input: LoadScoreInput, index: number): boolean {
  const item = input.items[index];
  if (item.inContext !== undefined || item.residentTokens !== undefined) {
    return (
      item.inContext !== false &&
      Boolean(item.loaded || item.resident || item.inContext) &&
      !(item.kind === "tool" && item.definitionInContext === false)
    );
  }
  return (
    Boolean(item.loaded || item.resident) &&
    !(item.kind === "tool" && item.definitionInContext === false)
  );
}

function isNonNegativeSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function canUseWholeTokenFastPath(
  input: LoadScoreInput,
  expansions: readonly ScoreJointExpansion[],
  baseline: LoadScore,
): boolean {
  if (
    !Number.isSafeInteger(baseline.itemCount) ||
    baseline.itemCount < 1 ||
    !isNonNegativeSafeInteger(baseline.tokensUsed)
  ) {
    return false;
  }
  if (
    baseline.contextCapacity !== null &&
    !isNonNegativeSafeInteger(baseline.contextCapacity)
  ) {
    return false;
  }
  if (
    input.freeContext !== undefined &&
    !isNonNegativeSafeInteger(input.freeContext)
  ) {
    return false;
  }
  if (
    input.totalContext !== undefined &&
    !isNonNegativeSafeInteger(input.totalContext)
  ) {
    return false;
  }
  if (
    input.residentTokens !== undefined &&
    !isNonNegativeSafeInteger(input.residentTokens)
  ) {
    return false;
  }
  for (const item of input.items) {
    const tokens = item.tokens;
    if (!isNonNegativeSafeInteger(tokens)) {
      return false;
    }
    const residentTokens = item.residentTokens;
    if (
      residentTokens !== undefined &&
      !isNonNegativeSafeInteger(residentTokens)
    ) {
      return false;
    }
  }
  let remaining = Number.MAX_SAFE_INTEGER - baseline.tokensUsed;
  for (const expansion of expansions) {
    if (
      !Number.isSafeInteger(expansion.additionalTokens) ||
      expansion.additionalTokens > remaining
    ) {
      return false;
    }
    remaining -= expansion.additionalTokens;
  }
  return true;
}

/**
 * Applies ordered token expansions to distinct counted items while retaining
 * the original context measurement and scoring each prefix with load scoring.
 */
export function calculateScoreJointExpansion(
  input: LoadScoreInput,
  expansions: readonly ScoreJointExpansion[],
): ScoreJointExpansionResult {
  const baseline = calculateLoadScore(input);
  const seen = new Set<number>();
  for (const expansion of expansions) {
    if (
      !Number.isInteger(expansion.itemIndex) ||
      expansion.itemIndex < 0 ||
      expansion.itemIndex >= input.items.length
    ) {
      throw new RangeError("itemIndex must be a valid index into input.items");
    }
    if (seen.has(expansion.itemIndex)) {
      throw new RangeError("Each item may be expanded only once");
    }
    seen.add(expansion.itemIndex);
    if (!isCounted(input, expansion.itemIndex)) {
      throw new RangeError("Expanded items must be currently counted");
    }
    if (
      !Number.isFinite(expansion.additionalTokens) ||
      expansion.additionalTokens < 0
    ) {
      throw new RangeError(
        "additionalTokens must be a finite non-negative number",
      );
    }
  }

  let previousScore = baseline;
  let firstCrossing: ScoreJointExpansionResult["firstCrossing"] = null;
  const steps: ScoreJointExpansionResult["steps"][number][] = [];
  if (expansions.length === 0) {
    return { baseline, steps, finalScore: previousScore, firstCrossing };
  }

  const useFastPath = canUseWholeTokenFastPath(input, expansions, baseline);
  let runningTokens = baseline.tokensUsed;
  const fixedCapacity = baseline.contextCapacity;
  const residentCount = baseline.itemCount - 1;
  let items = useFastPath ? [] : [...input.items];

  for (let index = 0; index < expansions.length; index += 1) {
    const expansion = expansions[index];
    let score: LoadScore;
    if (useFastPath) {
      runningTokens += expansion.additionalTokens;
      const aggregateItem: LoadItem = {
        kind: "skill",
        tokens: runningTokens,
        loaded: true,
      };
      score = calculateLoadScore({
        items: [aggregateItem],
        ...(fixedCapacity !== null ? { totalContext: fixedCapacity } : {}),
        residentCount,
        residentTokens: 0,
        ...(input.multiplier !== undefined
          ? { multiplier: input.multiplier }
          : {}),
      });
    } else {
      items = items.map((current, itemIndex) =>
        itemIndex === expansion.itemIndex
          ? {
              ...current,
              tokens: addDecimalNumbers(
                current.tokens,
                expansion.additionalTokens,
              ),
              ...(current.resident && current.residentTokens === undefined
                ? { residentTokens: current.tokens }
                : {}),
            }
          : current,
      );
      score = calculateLoadScore({ ...input, items });
    }
    steps.push({
      step: index + 1,
      itemIndex: expansion.itemIndex,
      additionalTokens: expansion.additionalTokens,
      score,
    });
    if (
      firstCrossing === null &&
      previousScore.level !== null &&
      score.level !== null &&
      previousScore.level !== score.level
    ) {
      firstCrossing = {
        step: index + 1,
        itemIndex: expansion.itemIndex,
        from: previousScore.level,
        to: score.level,
        score,
      };
    }
    previousScore = score;
  }

  return { baseline, steps, finalScore: previousScore, firstCrossing };
}
