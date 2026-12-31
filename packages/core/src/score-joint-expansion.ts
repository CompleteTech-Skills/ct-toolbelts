import {
  addDecimalNumbers,
  calculateLoadScore,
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

  let items = [...input.items];
  let previousScore = baseline;
  let firstCrossing: ScoreJointExpansionResult["firstCrossing"] = null;
  const steps: ScoreJointExpansionResult["steps"][number][] = [];
  for (let index = 0; index < expansions.length; index += 1) {
    const expansion = expansions[index];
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
    const score = calculateLoadScore({ ...input, items });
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
