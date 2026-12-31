import {
  compareFirstWarningTiming,
  type FirstWarningTimingInput,
  type WarningPrefixResult,
} from "./estimate-first-warning-timing.ts";
import {
  analyzeEstimateReadingWithdrawals,
  type EstimateReadingWithdrawalReport,
} from "./estimate-reading-withdrawals.ts";
import type {
  DeliveryObservation,
  MeasurementReading,
  PairedEstimateItem,
} from "./estimate-measurement-pairing.ts";

export type EvidenceRevision = {
  source: string;
  id: string;
  revision: string;
  observationId: string;
  deliveryIndex: number;
  previousStatus: PairedEstimateItem["status"];
  nextStatus: PairedEstimateItem["status"];
  estimatedTokens: number;
  previousMeasuredTokens: number | null;
  nextMeasuredTokens: number | null;
};

export type WarningEvidenceChange =
  | "unchanged"
  | "became-indeterminate"
  | "moved"
  | "supportable-again"
  | "crossing-lost"
  | "became-unreached"
  | "crossing-appeared";

export type EstimateWarningEvidenceRevisionsInput = Pick<
  FirstWarningTimingInput,
  "score" | "thresholds"
> & {
  deliveries: readonly DeliveryObservation[];
  previousReadings: readonly MeasurementReading[];
  nextReadings: readonly MeasurementReading[];
};

export type EstimateWarningEvidenceRevisionsReport = {
  withdrawalAnalysis: EstimateReadingWithdrawalReport;
  revisions: EvidenceRevision[];
  thresholds: Array<{
    threshold: number;
    estimate: WarningPrefixResult;
    measuredBefore: WarningPrefixResult;
    measuredAfter: WarningPrefixResult;
    change: WarningEvidenceChange;
    revisions: Array<
      EvidenceRevision & { relevance: "up-to-crossing" | "after-crossing" }
    >;
  }>;
  syntheticNote: string;
};

function measuredChange(
  before: WarningPrefixResult,
  after: WarningPrefixResult,
): WarningEvidenceChange {
  if (before.status === "incomplete-prefix" && after.status === "reached") {
    return "supportable-again";
  }
  if (
    before.status === "incomplete-prefix" &&
    after.status === "never-reached"
  ) {
    return "became-unreached";
  }
  if (before.status === "reached" && after.status === "never-reached") {
    return "crossing-lost";
  }
  if (before.status === "never-reached" && after.status === "reached") {
    return "crossing-appeared";
  }
  if (
    before.status !== "incomplete-prefix" &&
    after.status === "incomplete-prefix"
  ) {
    return "became-indeterminate";
  }
  if (
    before.status === "reached" &&
    after.status === "reached" &&
    before.firstStep !== after.firstStep
  ) {
    return "moved";
  }
  return "unchanged";
}

function crossingExtent(
  deliveryCount: number,
  ...results: WarningPrefixResult[]
): number {
  return results.reduce((extent, result) => {
    if (result.status === "reached") return Math.max(extent, result.firstStep);
    if (result.status === "incomplete-prefix") {
      return Math.max(extent, result.incompleteAtStep);
    }
    if (result.status === "never-reached") return deliveryCount;
    return extent;
  }, 0);
}

/** Compare reading revisions against one fixed, ordered delivery sequence. */
export function analyzeEstimateWarningEvidenceRevisions(
  input: EstimateWarningEvidenceRevisionsInput,
): EstimateWarningEvidenceRevisionsReport {
  const withdrawalAnalysis = analyzeEstimateReadingWithdrawals(
    input.deliveries,
    input.previousReadings,
    input.nextReadings,
  );
  const shared = {
    deliveries: input.deliveries,
    score: input.score,
    thresholds: input.thresholds,
  };
  const before = compareFirstWarningTiming({
    ...shared,
    measurements: input.previousReadings,
  });
  const after = compareFirstWarningTiming({
    ...shared,
    measurements: input.nextReadings,
  });
  const revisions: EvidenceRevision[] = [];

  for (const [index, previous] of before.pairing.items.entries()) {
    const next = after.pairing.items[index];
    if (
      previous.status === next.status &&
      previous.measuredTokens === next.measuredTokens
    ) {
      continue;
    }
    revisions.push({
      source: previous.source,
      id: previous.id,
      revision: previous.revision,
      observationId: previous.observationId,
      deliveryIndex: index + 1,
      previousStatus: previous.status,
      nextStatus: next.status,
      estimatedTokens: previous.estimatedTokens,
      previousMeasuredTokens:
        previous.status === "paired" ? previous.measuredTokens : null,
      nextMeasuredTokens: next.status === "paired" ? next.measuredTokens : null,
    });
  }

  const thresholds = before.thresholds.map((item, index) => {
    const measuredBefore = item.measured;
    const measuredAfter = after.thresholds[index].measured;
    const extent = crossingExtent(
      input.deliveries.length,
      item.estimate,
      measuredBefore,
      measuredAfter,
    );
    return {
      threshold: item.threshold,
      estimate: item.estimate,
      measuredBefore,
      measuredAfter,
      change: measuredChange(measuredBefore, measuredAfter),
      revisions: revisions.map((revision) => ({
        ...revision,
        relevance:
          revision.deliveryIndex <= extent
            ? ("up-to-crossing" as const)
            : ("after-crossing" as const),
      })),
    };
  });

  return {
    withdrawalAnalysis,
    revisions,
    thresholds,
    syntheticNote: withdrawalAnalysis.syntheticNote,
  };
}
