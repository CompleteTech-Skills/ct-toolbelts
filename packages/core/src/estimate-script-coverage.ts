import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Unicode-script bucket used to group observations without inferring language. */
export type ScriptBucket = "latin" | "han" | "mixed" | "other";

export const SCRIPT_BUCKET_ORDER: readonly ScriptBucket[] = [
  "latin",
  "han",
  "mixed",
  "other",
];

/** Coverage status comparing script buckets inside one source. */
export type ScriptCoverageStatus =
  "comparable" | "unbalanced" | "insufficient" | "absent";

/** Aggregate measurement coverage and error summary for one script bucket. */
export type ScriptBucketCoverage = {
  script: ScriptBucket;
  /** Total observations assigned to this script bucket. */
  totalCount: number;
  /** Number of observations with a known measured token count (including 0). */
  measuredCount: number;
  /** Number of observations with an unknown measured token count (null or undefined). */
  missingCount: number;
  /** Fraction of observations in this bucket with measured token counts, or null when totalCount is 0. */
  measuredShare: number | null;
  /** Sum of (estimatedTokens - measuredTokens) across measured observations. */
  totalSignedError: number;
  /** Sum of |estimatedTokens - measuredTokens| across measured observations. */
  totalAbsoluteError: number;
  /** Mean of (estimatedTokens - measuredTokens) for measured rows, or null without measured rows. */
  meanSignedError: number | null;
  /** Mean of |estimatedTokens - measuredTokens| for measured rows, or null without measured rows. */
  meanAbsoluteError: number | null;
};

/** Per-source script coverage breakdown. */
export type SourceScriptCoverageReport = {
  source: string;
  /** Total observations for this source. */
  totalCount: number;
  /** Measured observations across all script buckets for this source. */
  measuredCount: number;
  /** Missing observations across all script buckets for this source. */
  missingCount: number;
  /** Script buckets with at least one measured observation in this source. */
  measuredScripts: ScriptBucket[];
  /** Script buckets present in this source with zero measured observations. */
  unmeasuredScripts: ScriptBucket[];
  /** Script buckets with zero observations in this source. */
  absentScripts: ScriptBucket[];
  /** Whether measurement coverage is comparable across scripts for this source. */
  coverageStatus: ScriptCoverageStatus;
  /** Always includes all four buckets in deterministic order: latin, han, mixed, other. */
  buckets: ScriptBucketCoverage[];
};

/** Per-observation script classification and comparison result without context text. */
export type EstimateScriptCoverageItem = {
  id: string;
  source: string;
  script: ScriptBucket;
  status: "measured" | "unknown";
  estimatedTokens: number;
  measuredTokens: number | null;
  signedError: number | null;
  absoluteError: number | null;
};

/** Pure report showing whether estimate measurements cover script buckets comparably. */
export type EstimateScriptCoverageReport = {
  /** Describes the Unicode-script grouping without inferring language. */
  groupingBasis: string;
  /** Notes that coverage summaries make no real accuracy claim without genuine paired observations. */
  evidenceNote: string;
  /** Total observations supplied. */
  totalCount: number;
  /** Total measured observations across all sources. */
  measuredCount: number;
  /** Total missing observations across all sources. */
  missingCount: number;
  /** Per-observation results without context text. */
  items: EstimateScriptCoverageItem[];
  /** Per-source coverage reports in deterministic code-unit order. */
  sources: SourceScriptCoverageReport[];
};

const LATIN_SCRIPT = /\p{Script=Latin}/u;
const HAN_SCRIPT = /\p{Script=Han}/u;
const IGNORED_FOR_SCRIPT =
  /[\p{P}\p{Z}\p{White_Space}\p{C}\p{N}\p{S}\p{Script=Common}\p{Script=Inherited}]/u;

const GROUPING_BASIS =
  "Unicode script properties (Script=Latin for latin, Script=Han for han, mixed when multiple scripts appear, and other for remaining or unclassified text such as punctuation alone, digits, symbols, empty text, or other scripts). Neutral punctuation, whitespace, digits, symbols, format characters, and Common/Inherited code points are ignored when identifying a script. Grouping describes characters only and does not infer language.";

const EVIDENCE_NOTE =
  "Coverage summary only: this report makes no real accuracy claim without genuine paired observations.";

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  if (left > right) {
    return 1;
  }
  return 0;
}

type BucketAccumulator = {
  totalCount: number;
  measuredCount: number;
  missingCount: number;
  totalSignedError: number;
  totalAbsoluteError: number;
};

function createEmptyBucketMap(): Map<ScriptBucket, BucketAccumulator> {
  const map = new Map<ScriptBucket, BucketAccumulator>();
  for (const script of SCRIPT_BUCKET_ORDER) {
    map.set(script, {
      totalCount: 0,
      measuredCount: 0,
      missingCount: 0,
      totalSignedError: 0,
      totalAbsoluteError: 0,
    });
  }
  return map;
}

/**
 * Classify text into latin, han, mixed, or other using Unicode script properties.
 * Iterates by code point so supplementary characters are handled accurately.
 * Neutral punctuation, whitespace, digits, symbols, format characters, and
 * Common/Inherited code points are ignored. No language is inferred.
 */
export function classifyScriptBucket(context: string): ScriptBucket {
  if (typeof context !== "string") {
    throw new TypeError("Context must be a string");
  }

  let hasLatin = false;
  let hasHan = false;
  let hasOtherScript = false;

  for (const char of context) {
    if (LATIN_SCRIPT.test(char)) {
      hasLatin = true;
    } else if (HAN_SCRIPT.test(char)) {
      hasHan = true;
    } else if (IGNORED_FOR_SCRIPT.test(char)) {
      continue;
    } else {
      hasOtherScript = true;
    }

    const scriptCount =
      (hasLatin ? 1 : 0) + (hasHan ? 1 : 0) + (hasOtherScript ? 1 : 0);
    if (scriptCount > 1) {
      return "mixed";
    }
  }

  if (hasLatin) {
    return "latin";
  }
  if (hasHan) {
    return "han";
  }
  return "other";
}

/**
 * Reuse compareItemEstimates to report script measurement coverage per source.
 * Context text is never included in the returned report.
 */
export function reportEstimateScriptCoverage(
  observations: readonly ItemSizeObservation[],
): EstimateScriptCoverageReport {
  const comparison = compareItemEstimates(observations);
  const items: EstimateScriptCoverageItem[] = [];
  const sourceBuckets = new Map<string, Map<ScriptBucket, BucketAccumulator>>();

  for (let index = 0; index < comparison.items.length; index += 1) {
    const compared = comparison.items[index];
    const script = classifyScriptBucket(observations[index].context);

    items.push({
      id: compared.id,
      source: compared.source,
      script,
      status: compared.status,
      estimatedTokens: compared.estimatedTokens,
      measuredTokens: compared.measuredTokens,
      signedError: compared.signedError,
      absoluteError: compared.absoluteError,
    });

    let bucketMap = sourceBuckets.get(compared.source);
    if (!bucketMap) {
      bucketMap = createEmptyBucketMap();
      sourceBuckets.set(compared.source, bucketMap);
    }

    const accumulator = bucketMap.get(script);
    if (!accumulator) {
      continue;
    }

    accumulator.totalCount += 1;
    if (compared.status === "unknown") {
      accumulator.missingCount += 1;
    } else {
      accumulator.measuredCount += 1;
      accumulator.totalSignedError += compared.signedError;
      accumulator.totalAbsoluteError += compared.absoluteError;
    }
  }

  const sources: SourceScriptCoverageReport[] = [...sourceBuckets.entries()]
    .sort(([left], [right]) => compareStrings(left, right))
    .map(([source, bucketMap]) => {
      let totalCount = 0;
      let measuredCount = 0;
      let missingCount = 0;
      const measuredScripts: ScriptBucket[] = [];
      const unmeasuredScripts: ScriptBucket[] = [];
      const absentScripts: ScriptBucket[] = [];
      const buckets: ScriptBucketCoverage[] = [];

      for (const script of SCRIPT_BUCKET_ORDER) {
        const accumulator = bucketMap.get(script)!;
        totalCount += accumulator.totalCount;
        measuredCount += accumulator.measuredCount;
        missingCount += accumulator.missingCount;

        if (accumulator.totalCount === 0) {
          absentScripts.push(script);
        } else if (accumulator.measuredCount === 0) {
          unmeasuredScripts.push(script);
        } else {
          measuredScripts.push(script);
        }

        const totalSignedError = normalizeZero(accumulator.totalSignedError);
        const totalAbsoluteError = normalizeZero(
          accumulator.totalAbsoluteError,
        );

        buckets.push({
          script,
          totalCount: accumulator.totalCount,
          measuredCount: accumulator.measuredCount,
          missingCount: accumulator.missingCount,
          measuredShare:
            accumulator.totalCount === 0
              ? null
              : normalizeZero(
                  accumulator.measuredCount / accumulator.totalCount,
                ),
          totalSignedError,
          totalAbsoluteError,
          meanSignedError:
            accumulator.measuredCount === 0
              ? null
              : normalizeZero(totalSignedError / accumulator.measuredCount),
          meanAbsoluteError:
            accumulator.measuredCount === 0
              ? null
              : normalizeZero(totalAbsoluteError / accumulator.measuredCount),
        });
      }

      let coverageStatus: ScriptCoverageStatus;
      if (measuredCount === 0) {
        coverageStatus = "absent";
      } else if (measuredScripts.length < 2) {
        coverageStatus = "insufficient";
      } else if (unmeasuredScripts.length > 0) {
        coverageStatus = "unbalanced";
      } else {
        coverageStatus = "comparable";
      }

      return {
        source,
        totalCount,
        measuredCount,
        missingCount,
        measuredScripts,
        unmeasuredScripts,
        absentScripts,
        coverageStatus,
        buckets,
      };
    });

  return {
    groupingBasis: GROUPING_BASIS,
    evidenceNote: EVIDENCE_NOTE,
    totalCount: comparison.sampleCount + comparison.unknownCount,
    measuredCount: comparison.sampleCount,
    missingCount: comparison.unknownCount,
    items,
    sources,
  };
}
