import { estimateItemSize } from "./item-size.ts";

/** One ordered text fragment and its optional separately measured token count. */
export type DefinitionFragmentMeasurement = {
  text: string;
  measuredTokens?: number | null;
};

/** Fragments belonging to one item and captured from one measurement source. */
export type JoinedDefinitionMeasurement = {
  id: string;
  source: string;
  fragments: readonly DefinitionFragmentMeasurement[];
  joinedMeasuredTokens?: number | null;
};

/** Comparison of piecewise measurements with one measurement of their exact concatenation. */
export type JoinedDefinitionError = {
  id: string;
  source: string;
  evidence: "fixture" | "supplied";
  fragmentCount: number;
  measuredFragmentCount: number;
  estimatedJoinedTokens: number;
  /** Sum of piece counts, or null unless every fragment has a supplied count. */
  summedFragmentTokens: number | null;
  /** Measurement of the exact joined text, or null when unavailable. */
  joinedMeasuredTokens: number | null;
  /** Sum of piece counts minus the joined measurement, or null if either is unknown. */
  aggregationDifference: number | null;
  /** Joined estimate minus the joined measurement, or null when unavailable. */
  estimateError: number | null;
};

function validateCount(value: unknown, label: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(
      `${label} must be a non-negative safe integer or null/undefined`,
    );
  }
  return value === 0 ? 0 : value;
}

/**
 * Compare the summed measurements of ordered definition fragments with a
 * measurement of their exact concatenation. Text is used only for estimation
 * and is never included in the returned result. Synthetic sources are fixtures,
 * not evidence for real accuracy claims.
 */
export function compareJoinedDefinitionError(
  measurement: JoinedDefinitionMeasurement,
): JoinedDefinitionError {
  if (typeof measurement !== "object" || measurement === null) {
    throw new TypeError("Measurement must be an object");
  }
  const { id, source, fragments } = measurement;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new TypeError("Measurement id must be a non-empty string");
  }
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new TypeError("Measurement source must be a non-empty string");
  }
  if (!Array.isArray(fragments)) {
    throw new TypeError("Measurement fragments must be an array");
  }

  let joinedText = "";
  let summedFragmentTokens = 0;
  let measuredFragmentCount = 0;
  let everyFragmentMeasured = true;
  for (const fragment of fragments) {
    if (typeof fragment !== "object" || fragment === null) {
      throw new TypeError("Each fragment must be an object");
    }
    if (typeof fragment.text !== "string") {
      throw new TypeError("Fragment text must be a string");
    }
    joinedText += fragment.text;
    const count = validateCount(
      fragment.measuredTokens,
      "Fragment measuredTokens",
    );
    if (count === null) {
      everyFragmentMeasured = false;
    } else {
      measuredFragmentCount += 1;
      summedFragmentTokens += count;
      if (!Number.isSafeInteger(summedFragmentTokens)) {
        throw new RangeError(
          "Summed fragment measurements exceed the safe integer range",
        );
      }
    }
  }

  const joinedMeasuredTokens = validateCount(
    measurement.joinedMeasuredTokens,
    "Joined measuredTokens",
  );
  const estimatedJoinedTokens = estimateItemSize(joinedText);
  const completePieceSum = everyFragmentMeasured ? summedFragmentTokens : null;
  return {
    id,
    source,
    evidence: source.startsWith("synthetic:") ? "fixture" : "supplied",
    fragmentCount: fragments.length,
    measuredFragmentCount,
    estimatedJoinedTokens,
    summedFragmentTokens: completePieceSum,
    joinedMeasuredTokens,
    aggregationDifference:
      completePieceSum === null || joinedMeasuredTokens === null
        ? null
        : completePieceSum - joinedMeasuredTokens,
    estimateError:
      joinedMeasuredTokens === null
        ? null
        : estimatedJoinedTokens - joinedMeasuredTokens,
  };
}
