import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type UniformDefinitionCapResult =
  | { status: "unknown-capacity" }
  | { status: "already-below"; currentScore: LoadScore }
  | {
      status: "impossible-at-zero";
      currentScore: LoadScore;
      scoreAtZero: LoadScore;
    }
  | {
      status: "limited";
      cap: number;
      currentScore: LoadScore;
      scoreAtCap: LoadScore;
      scoreAtNextToken: LoadScore;
    };

/** Finds the greatest common whole-token cap below a displayed score boundary. */
export function calculateUniformDefinitionCap(
  input: LoadScoreInput,
  warningBoundary: number,
): UniformDefinitionCapResult {
  if (!Number.isFinite(warningBoundary) || warningBoundary <= 0) {
    throw new RangeError("warningBoundary must be a finite positive number");
  }

  const currentScore = calculateLoadScore(input);
  if (
    currentScore.contextCapacity === null ||
    currentScore.display === "unknown"
  ) {
    return { status: "unknown-capacity" };
  }

  const scoreAtCap = (cap: number): LoadScore =>
    calculateLoadScore({
      ...input,
      items: input.items.map((item) =>
        item.kind === "tool" && isCounted(item)
          ? {
              ...item,
              ...(item.resident && item.residentTokens === undefined
                ? { residentTokens: item.tokens }
                : {}),
              tokens: Math.min(item.tokens, cap),
            }
          : item,
      ),
    });

  if (Number(currentScore.display) < warningBoundary) {
    return { status: "already-below", currentScore };
  }

  const zeroScore = scoreAtCap(0);
  if (Number(zeroScore.display) >= warningBoundary) {
    return {
      status: "impossible-at-zero",
      currentScore,
      scoreAtZero: zeroScore,
    };
  }

  let high = 0;
  for (const item of input.items) {
    if (item.kind === "tool" && isCounted(item)) {
      high = Math.max(high, Math.ceil(item.tokens));
    }
  }
  let low = 0;
  // high is the unchanged proposal and therefore fails after the current-score check.
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (Number(scoreAtCap(middle).display) < warningBoundary) low = middle;
    else high = middle;
  }

  return {
    status: "limited",
    cap: low,
    currentScore,
    scoreAtCap: scoreAtCap(low),
    scoreAtNextToken: scoreAtCap(low + 1),
  };
}

function isCounted(item: LoadScoreInput["items"][number]): boolean {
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
