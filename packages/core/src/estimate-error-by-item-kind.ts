import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

export const ITEM_KINDS = ["skill", "tool"] as const;

/** Explicit kind of a supplied item observation. */
export type EstimateItemKind = (typeof ITEM_KINDS)[number];

/** Supplied observation with an explicit item kind. */
export type ItemKindObservation = ItemSizeObservation & {
  kind: EstimateItemKind;
};

/** Per-item comparison result annotated with its supplied item kind. */
export type ItemKindEstimateComparison = ItemEstimateComparison & {
  kind: EstimateItemKind;
};

/** Aggregate estimation error metrics for one kind, one source, or overall. */
export type ItemKindErrorSummary = {
  /** Number of observations with a known measured token count (including 0). */
  sampleCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  unknownCount: number;
  /** Sum of (estimatedTokens - measuredTokens) across measured observations. */
  totalSignedError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured observations. */
  totalAbsoluteError: number;
  /**
   * totalAbsoluteError - |totalSignedError|.
   * Zero when all measured errors share a sign; positive when opposite errors cancel.
   */
  cancellationGap: number;
  /** Sum of positive per-item signed errors. */
  overestimatedTokens: number;
  /** Magnitude of the sum of negative per-item signed errors. */
  underestimatedTokens: number;
  /** Mean signed error (signed bias): totalSignedError / sampleCount, or null without samples. */
  meanSignedError: number | null;
  /** Mean absolute error: totalAbsoluteError / sampleCount, or null without samples. */
  meanAbsoluteError: number | null;
};

/** Per-kind aggregate of item estimate errors. */
export type ItemKindErrorGroup = ItemKindErrorSummary & {
  kind: EstimateItemKind;
};

/** Per-source aggregate with skill and tool breakdowns and pooling metrics. */
export type SourceItemKindErrorReport = ItemKindErrorSummary & {
  source: string;
  /**
   * |skill.totalSignedError| + |tool.totalSignedError| - |skill.totalSignedError + tool.totalSignedError|.
   * Measures net error hidden specifically when pooling skill and tool totals together.
   */
  crossKindCancellation: number;
  /** True when skill and tool net errors have opposite signs and cancel when pooled. */
  poolsOppositeKindErrors: boolean;
  kinds: {
    skill: ItemKindErrorGroup;
    tool: ItemKindErrorGroup;
  };
};

/**
 * Offline report breaking item estimation errors down by explicit item kind
 * within each measurement source and overall.
 */
export type EstimateErrorByItemKindReport = ItemKindErrorSummary & {
  items: ItemKindEstimateComparison[];
  /**
   * |skill.totalSignedError| + |tool.totalSignedError| - |skill.totalSignedError + tool.totalSignedError|.
   * Measures net error hidden specifically when pooling skill and tool totals overall.
   */
  crossKindCancellation: number;
  /** True when overall skill and tool net errors have opposite signs and cancel when pooled. */
  poolsOppositeKindErrors: boolean;
  kinds: {
    skill: ItemKindErrorGroup;
    tool: ItemKindErrorGroup;
  };
  sources: SourceItemKindErrorReport[];
};

type ErrorAccumulator = {
  sampleCount: number;
  unknownCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
  overestimatedTokens: number;
  underestimatedTokens: number;
};

type KindBuckets = {
  totals: ErrorAccumulator;
  skill: ErrorAccumulator;
  tool: ErrorAccumulator;
};

function isEstimateItemKind(value: unknown): value is EstimateItemKind {
  return value === "skill" || value === "tool";
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareCodeUnits(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

function createAccumulator(): ErrorAccumulator {
  return {
    sampleCount: 0,
    unknownCount: 0,
    totalSignedError: 0,
    totalAbsoluteError: 0,
    overestimatedTokens: 0,
    underestimatedTokens: 0,
  };
}

function createKindBuckets(): KindBuckets {
  return {
    totals: createAccumulator(),
    skill: createAccumulator(),
    tool: createAccumulator(),
  };
}

function recordItem(
  accumulator: ErrorAccumulator,
  item: ItemEstimateComparison,
): void {
  if (item.status === "unknown") {
    accumulator.unknownCount += 1;
    return;
  }

  accumulator.sampleCount += 1;
  accumulator.totalSignedError += item.signedError;
  accumulator.totalAbsoluteError += item.absoluteError;
  if (item.signedError > 0) {
    accumulator.overestimatedTokens += item.signedError;
  } else if (item.signedError < 0) {
    accumulator.underestimatedTokens += -item.signedError;
  }
}

function finalizeAccumulator(
  accumulator: ErrorAccumulator,
): ItemKindErrorSummary {
  const totalSignedError = normalizeZero(accumulator.totalSignedError);
  const totalAbsoluteError = normalizeZero(accumulator.totalAbsoluteError);
  const cancellationGap = normalizeZero(
    totalAbsoluteError - Math.abs(totalSignedError),
  );
  const overestimatedTokens = normalizeZero(accumulator.overestimatedTokens);
  const underestimatedTokens = normalizeZero(accumulator.underestimatedTokens);

  return {
    sampleCount: accumulator.sampleCount,
    unknownCount: accumulator.unknownCount,
    totalSignedError,
    totalAbsoluteError,
    cancellationGap,
    overestimatedTokens,
    underestimatedTokens,
    meanSignedError:
      accumulator.sampleCount === 0
        ? null
        : normalizeZero(totalSignedError / accumulator.sampleCount),
    meanAbsoluteError:
      accumulator.sampleCount === 0
        ? null
        : normalizeZero(totalAbsoluteError / accumulator.sampleCount),
  };
}

function finalizeKindBuckets(buckets: KindBuckets): {
  summary: ItemKindErrorSummary;
  crossKindCancellation: number;
  poolsOppositeKindErrors: boolean;
  kinds: {
    skill: ItemKindErrorGroup;
    tool: ItemKindErrorGroup;
  };
} {
  const summary = finalizeAccumulator(buckets.totals);
  const skillSummary = finalizeAccumulator(buckets.skill);
  const toolSummary = finalizeAccumulator(buckets.tool);
  const crossKindCancellation = normalizeZero(
    Math.abs(skillSummary.totalSignedError) +
      Math.abs(toolSummary.totalSignedError) -
      Math.abs(skillSummary.totalSignedError + toolSummary.totalSignedError),
  );

  return {
    summary,
    crossKindCancellation,
    poolsOppositeKindErrors: crossKindCancellation > 0,
    kinds: {
      skill: { kind: "skill", ...skillSummary },
      tool: { kind: "tool", ...toolSummary },
    },
  };
}

/**
 * Reuse compareItemEstimates and break down estimation errors by explicit
 * item kind ("skill" or "tool") within each measurement source and overall.
 *
 * Exposes both within-group cancellationGap (totalAbsoluteError - |totalSignedError|)
 * and crossKindCancellation to show whether pooling skills and tools hides
 * opposite estimation errors. Never emits context text in results or errors.
 */
export function reportEstimateErrorByItemKind(
  observations: readonly ItemKindObservation[],
): EstimateErrorByItemKindReport {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const baseObservations: ItemSizeObservation[] = [];
  const kinds: EstimateItemKind[] = [];

  for (const observation of observations) {
    if (typeof observation !== "object" || observation === null) {
      throw new TypeError("Each observation must be an object");
    }

    const { id, context, measuredTokens, source, kind } = observation;
    if (!isEstimateItemKind(kind)) {
      throw new TypeError('Observation kind must be "skill" or "tool"');
    }

    kinds.push(kind);
    baseObservations.push({ id, context, measuredTokens, source });
  }

  const comparison = compareItemEstimates(baseObservations);
  const overall = createKindBuckets();
  const bySource = new Map<string, KindBuckets>();

  const items: ItemKindEstimateComparison[] = comparison.items.map(
    (item, index) => {
      const kind = kinds[index];

      recordItem(overall.totals, item);
      recordItem(overall[kind], item);

      let sourceBucket = bySource.get(item.source);
      if (!sourceBucket) {
        sourceBucket = createKindBuckets();
        bySource.set(item.source, sourceBucket);
      }

      recordItem(sourceBucket.totals, item);
      recordItem(sourceBucket[kind], item);

      return {
        ...item,
        kind,
      };
    },
  );

  const sources: SourceItemKindErrorReport[] = [...bySource.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([source, buckets]) => {
      const finalized = finalizeKindBuckets(buckets);
      return {
        source,
        ...finalized.summary,
        crossKindCancellation: finalized.crossKindCancellation,
        poolsOppositeKindErrors: finalized.poolsOppositeKindErrors,
        kinds: finalized.kinds,
      };
    });

  const finalizedOverall = finalizeKindBuckets(overall);

  return {
    items,
    ...finalizedOverall.summary,
    crossKindCancellation: finalizedOverall.crossKindCancellation,
    poolsOppositeKindErrors: finalizedOverall.poolsOppositeKindErrors,
    kinds: finalizedOverall.kinds,
    sources,
  };
}
