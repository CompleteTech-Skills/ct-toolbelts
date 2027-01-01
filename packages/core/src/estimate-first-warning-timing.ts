import {
  pairEstimateMeasurements,
  type DeliveryObservation,
  type EstimateMeasurementPairingSummary,
  type MeasurementReading,
} from "./estimate-measurement-pairing.ts";
import { calculateLoadScore, type LoadScoreInput } from "./load-score.ts";

export type WarningPrefixResult =
  | { status: "reached"; firstStep: number }
  | { status: "never-reached"; firstStep: null }
  | { status: "unavailable-capacity"; firstStep: null }
  | {
      status: "incomplete-prefix";
      firstStep: null;
      incompleteAtStep: number;
    };

export type WarningTiming = "early" | "late" | "together" | "undetermined";

export type FirstWarningTimingInput = {
  deliveries: readonly DeliveryObservation[];
  measurements: readonly MeasurementReading[];
  /** Fixed supplied capacity and multiplier settings for every prefix. */
  score: Omit<LoadScoreInput, "items"> &
    (
      | { totalContext: number; freeContext?: number }
      | { totalContext?: number; freeContext: number }
    );
  thresholds?: readonly number[];
};

export type FirstWarningTimingResult = {
  pairing: EstimateMeasurementPairingSummary;
  thresholds: Array<{
    threshold: number;
    estimate: WarningPrefixResult;
    measured: WarningPrefixResult;
    timing: WarningTiming;
  }>;
};

type ThresholdGroup = {
  threshold: number;
  indices: number[];
};

function groupThresholdsAscending(
  thresholds: readonly number[],
): ThresholdGroup[] {
  const byThreshold = new Map<number, number[]>();
  for (let index = 0; index < thresholds.length; index += 1) {
    const threshold = thresholds[index];
    const indices = byThreshold.get(threshold);
    if (indices) {
      indices.push(index);
    } else {
      byThreshold.set(threshold, [index]);
    }
  }
  return [...byThreshold.entries()]
    .map(([threshold, indices]) => ({ threshold, indices }))
    .sort((left, right) => left.threshold - right.threshold);
}

function unresolvedResult(
  incompleteAtStep: number | null,
): WarningPrefixResult {
  return incompleteAtStep === null
    ? { status: "never-reached", firstStep: null }
    : { status: "incomplete-prefix", firstStep: null, incompleteAtStep };
}

function firstCrossings(
  tokens: readonly number[],
  scoreSettings: FirstWarningTimingInput["score"],
  sortedThresholds: readonly ThresholdGroup[],
  incompleteAtStep: number | null,
  thresholdCount: number,
): WarningPrefixResult[] {
  const results = new Array<WarningPrefixResult>(thresholdCount);
  if (sortedThresholds.length === 0) {
    return results;
  }

  let nextThresholdIndex = 0;
  const items: LoadScoreInput["items"][number][] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    items.push({ kind: "tool", tokens: tokens[index], loaded: true });
    const score = calculateLoadScore({ ...scoreSettings, items });
    if (score.display === "unknown") {
      for (
        let groupIndex = nextThresholdIndex;
        groupIndex < sortedThresholds.length;
        groupIndex += 1
      ) {
        for (const originalIndex of sortedThresholds[groupIndex].indices) {
          results[originalIndex] = {
            status: "unavailable-capacity",
            firstStep: null,
          };
        }
      }
      return results;
    }

    const displayed = Number(score.display);
    while (
      nextThresholdIndex < sortedThresholds.length &&
      displayed >= sortedThresholds[nextThresholdIndex].threshold
    ) {
      const firstStep = index + 1;
      for (const originalIndex of sortedThresholds[nextThresholdIndex]
        .indices) {
        results[originalIndex] = { status: "reached", firstStep };
      }
      nextThresholdIndex += 1;
    }
    if (nextThresholdIndex === sortedThresholds.length) {
      break;
    }
  }

  for (
    let groupIndex = nextThresholdIndex;
    groupIndex < sortedThresholds.length;
    groupIndex += 1
  ) {
    for (const originalIndex of sortedThresholds[groupIndex].indices) {
      results[originalIndex] = unresolvedResult(incompleteAtStep);
    }
  }
  return results;
}

function timingOf(
  estimate: WarningPrefixResult,
  measured: WarningPrefixResult,
): WarningTiming {
  if (
    estimate.status === "incomplete-prefix" ||
    measured.status === "incomplete-prefix" ||
    estimate.status === "unavailable-capacity" ||
    measured.status === "unavailable-capacity"
  ) {
    return "undetermined";
  }
  if (estimate.status === "never-reached") {
    return measured.status === "never-reached" ? "together" : "late";
  }
  if (measured.status === "never-reached") return "early";
  if (estimate.firstStep === measured.firstStep) return "together";
  return estimate.firstStep < measured.firstStep ? "early" : "late";
}

/** Compare estimated and measured first warning steps across paired additions. */
export function compareFirstWarningTiming(
  input: FirstWarningTimingInput,
): FirstWarningTimingResult {
  if (typeof input !== "object" || input === null) {
    throw new TypeError("Input must be an object");
  }
  const thresholds = input.thresholds ?? [25, 50, 75];
  if (!Array.isArray(thresholds)) {
    throw new TypeError("Thresholds must be an array");
  }
  for (const threshold of thresholds) {
    if (
      typeof threshold !== "number" ||
      !Number.isFinite(threshold) ||
      threshold < 0
    ) {
      throw new RangeError(
        "Each threshold must be a finite non-negative number",
      );
    }
  }

  const pairing = pairEstimateMeasurements(
    input.deliveries,
    input.measurements,
  );
  const estimateTokens = pairing.items.map((item) => item.estimatedTokens);
  const measuredTokens: number[] = [];
  let incompleteAtStep: number | null = null;
  for (const [index, item] of pairing.items.entries()) {
    if (item.status !== "paired") {
      incompleteAtStep = index + 1;
      break;
    }
    measuredTokens.push(item.measuredTokens);
  }

  const sortedThresholds = groupThresholdsAscending(thresholds);
  const estimateResults = firstCrossings(
    estimateTokens,
    input.score,
    sortedThresholds,
    null,
    thresholds.length,
  );
  const measuredResults = firstCrossings(
    measuredTokens,
    input.score,
    sortedThresholds,
    incompleteAtStep,
    thresholds.length,
  );
  const thresholdResults = thresholds.map((threshold, index) => ({
    threshold,
    estimate: estimateResults[index],
    measured: measuredResults[index],
    timing: timingOf(estimateResults[index], measuredResults[index]),
  }));

  return { pairing, thresholds: thresholdResults };
}
