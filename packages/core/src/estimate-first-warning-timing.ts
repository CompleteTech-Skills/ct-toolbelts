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

function firstCrossing(
  tokens: readonly number[],
  scoreSettings: FirstWarningTimingInput["score"],
  threshold: number,
): WarningPrefixResult {
  const items: LoadScoreInput["items"][number][] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    items.push({ kind: "tool", tokens: tokens[index], loaded: true });
    const score = calculateLoadScore({ ...scoreSettings, items });
    if (score.display === "unknown") {
      return { status: "unavailable-capacity", firstStep: null };
    }
    if (Number(score.display) >= threshold) {
      return { status: "reached", firstStep: index + 1 };
    }
  }
  return { status: "never-reached", firstStep: null };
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

  const thresholdResults = thresholds.map((threshold) => {
    const estimate = firstCrossing(estimateTokens, input.score, threshold);
    const measured =
      incompleteAtStep === null
        ? firstCrossing(measuredTokens, input.score, threshold)
        : (() => {
            const reached = firstCrossing(
              measuredTokens,
              input.score,
              threshold,
            );
            return reached.status === "reached"
              ? reached
              : {
                  status: "incomplete-prefix" as const,
                  firstStep: null,
                  incompleteAtStep,
                };
          })();
    return {
      threshold,
      estimate,
      measured,
      timing: timingOf(estimate, measured),
    };
  });

  return { pairing, thresholds: thresholdResults };
}
