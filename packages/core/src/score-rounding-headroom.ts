import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type ScoreRoundingHeadroom =
  | { status: "unknown" }
  | { status: "constant"; display: string }
  | {
      status: "finite";
      minimumTokens: number;
      maximumTokens: number;
      display: string;
    };

/** Find whole token counts for one item that keep the current displayed score. */
export function calculateScoreRoundingHeadroom(
  input: LoadScoreInput,
  currentTextItemIndex: number,
): ScoreRoundingHeadroom {
  if (
    !Number.isInteger(currentTextItemIndex) ||
    currentTextItemIndex < 0 ||
    currentTextItemIndex >= input.items.length
  ) {
    throw new RangeError("current text item index is out of range");
  }

  const current = calculateLoadScore(input);
  if (current.contextCapacity === null || current.contextCapacity === 0) {
    return { status: "unknown" };
  }

  const measuredItems =
    input.freeContext === undefined
      ? input.items
      : input.items.map((item) =>
          item.resident &&
          (item.residentTokens !== undefined ||
            (item.inContext !== false &&
              !(item.kind === "tool" && item.definitionInContext === false)))
            ? { ...item, residentTokens: item.residentTokens ?? item.tokens }
            : item,
        );
  const at = (tokens: number): string => {
    const items = measuredItems.map((item, index) =>
      index === currentTextItemIndex ? { ...item, tokens } : item,
    );
    return calculateLoadScore({
      ...input,
      items,
    }).display;
  };

  const target = current.display;
  const targetTenths = displayTenths(target);
  const maximumSafeTokens = Number.MAX_SAFE_INTEGER;
  if (at(0) === target && at(maximumSafeTokens) === target) {
    return { status: "constant", display: target };
  }

  const firstMatching = firstTrue(maximumSafeTokens, (tokens) => {
    const score = at(tokens);
    return score !== "unknown" && displayTenths(score) >= targetTenths;
  });
  const afterMatching = firstTrue(maximumSafeTokens, (tokens) => {
    const score = at(tokens);
    return score !== "unknown" && displayTenths(score) > targetTenths;
  });

  if (firstMatching === null || at(firstMatching) !== target) {
    throw new RangeError("current display has no whole-token interval");
  }
  if (afterMatching === null) {
    throw new RangeError("upper whole-token interval exceeds safe integers");
  }
  const minimumTokens = firstMatching;
  const maximumTokens = afterMatching - 1;
  return {
    status: "finite",
    minimumTokens,
    maximumTokens,
    display: target,
  };
}

function displayTenths(display: string): bigint {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

function firstTrue(
  maximum: number,
  predicate: (value: number) => boolean,
): number | null {
  if (!predicate(maximum)) return null;
  let low = 0;
  let high = maximum;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (predicate(middle)) high = middle;
    else low = middle + 1;
  }
  return low;
}
