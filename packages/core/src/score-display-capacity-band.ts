import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type ScoreDisplayCapacityBand =
  | {
      status: "unknown-capacity" | "no-whole-capacity";
      display: string;
      lowerCapacity: null;
      upperCapacity: null;
    }
  | {
      status: "bounded";
      display: string;
      lowerCapacity: number;
      upperCapacity: number;
    }
  | {
      status: "unbounded";
      display: string;
      lowerCapacity: number;
      upperCapacity: null;
    };

const MAX_CAPACITY = Number.MAX_SAFE_INTEGER;

function displayTenths(display: string): bigint {
  const [whole, fractional = "0"] = display.split(".");
  return BigInt(whole) * 10n + BigInt(fractional);
}

/** Find the whole positive capacities that preserve the current displayed score. */
export function calculateScoreDisplayCapacityBand(
  input: LoadScoreInput,
): ScoreDisplayCapacityBand {
  const current = calculateLoadScore(input);
  if (current.display === "unknown") {
    return {
      status:
        input.totalContext === undefined && input.freeContext === undefined
          ? "unknown-capacity"
          : "no-whole-capacity",
      display: current.display,
      lowerCapacity: null,
      upperCapacity: null,
    };
  }

  const target = displayTenths(current.display);
  const scoreAt = (capacity: number): string =>
    calculateLoadScore({
      ...input,
      totalContext: input.freeContext === undefined ? capacity : undefined,
      freeContext: input.freeContext === undefined ? undefined : capacity,
    }).display;
  const valueAt = (capacity: number): bigint =>
    displayTenths(scoreAt(capacity));

  let high = 1;
  while (valueAt(high) > target) {
    if (high === MAX_CAPACITY) {
      throw new RangeError("matching capacity exceeds the safe integer range");
    }
    high = Math.min(high * 2, MAX_CAPACITY);
  }
  let low = 1;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (valueAt(middle) <= target) high = middle;
    else low = middle + 1;
  }
  const lowerCapacity = low;
  if (scoreAt(lowerCapacity) !== current.display) {
    return {
      status: "no-whole-capacity",
      display: current.display,
      lowerCapacity: null,
      upperCapacity: null,
    };
  }

  if (
    current.tokensUsed === 0 ||
    (input.multiplier ?? 5) === 0 ||
    target === BigInt(current.itemCount) * 5n
  ) {
    return {
      status: "unbounded",
      display: current.display,
      lowerCapacity,
      upperCapacity: null,
    };
  }

  let upperSearch = lowerCapacity;
  while (valueAt(upperSearch) >= target) {
    if (upperSearch === MAX_CAPACITY) {
      throw new RangeError("display boundary exceeds the safe integer range");
    }
    upperSearch = Math.min(upperSearch * 2, MAX_CAPACITY);
  }
  let upperLow = lowerCapacity;
  let upperHigh = upperSearch;
  while (upperLow < upperHigh) {
    const middle = upperLow + Math.floor((upperHigh - upperLow) / 2);
    if (valueAt(middle) < target) upperHigh = middle;
    else upperLow = middle + 1;
  }
  const upperCapacity = upperLow - 1;
  if (
    scoreAt(upperCapacity) !== current.display ||
    scoreAt(upperCapacity + 1) === current.display
  ) {
    throw new Error("could not verify the displayed score capacity band");
  }
  return {
    status: "bounded",
    display: current.display,
    lowerCapacity,
    upperCapacity,
  };
}
