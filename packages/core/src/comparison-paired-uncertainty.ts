import type {
  PairedSearchReport,
  PairedSearchResult,
} from "./paired-search-report.ts";

export type PairedUncertaintyOptions = {
  /** Number of bootstrap resamples over complete pairs. Must be at least 2. Defaults to 1000. */
  resamples?: number;
  /** Two-sided interval confidence level in (0, 1). Defaults to 0.95. */
  confidenceLevel?: number;
  /** Unsigned 32-bit seed for reproducible resampling. Defaults to 20261229. */
  seed?: number;
  /** Complete-pair threshold below which the sample is labeled small. Defaults to 10. */
  smallSampleThreshold?: number;
};

export type PairedUncertaintySampleStatus =
  "no-complete-pairs" | "single-pair" | "small-sample" | "ok";

export type PairedBootstrapInterval = {
  method: "paired-cluster-bootstrap-percentile";
  confidenceLevel: number;
  resamples: number;
  seed: number;
  lower: number;
  upper: number;
};

export type PairedUncertaintyMetric = {
  status: PairedUncertaintySampleStatus;
  /** Mean across complete pairs (indexed minus plain). Null when no complete pairs exist. */
  mean: number | null;
  /** Observed minimum pair difference across complete pairs. Null when no complete pairs exist. */
  min: number | null;
  /** Observed maximum pair difference across complete pairs. Null when no complete pairs exist. */
  max: number | null;
  /** Reproducible paired-cluster bootstrap interval. Null when no complete pairs exist. */
  interval: PairedBootstrapInterval | null;
};

export type PairedUncertaintyPairSummary = {
  pairId: string;
  originalJobId: string;
  paraphraseJobId: string;
  indexHitRate: number;
  plainHitRate: number;
  /** Index hit rate minus plain hit rate for this pair (positive favors index). */
  hitRateDiff: number;
  indexMeanTokens: number;
  plainMeanTokens: number;
  /** Index mean estimated tokens minus plain mean estimated tokens (negative favors index). */
  tokenCostDiff: number;
  indexParaphraseRegression: boolean;
  plainParaphraseRegression: boolean;
};

export type IncompleteUncertaintyPair = {
  pairId: string;
  missing: "original" | "paraphrase" | "both";
};

export type PairedUncertaintyRegressions = {
  /** Complete pair IDs where indexed hit rate is strictly lower than plain hit rate. */
  indexHitRateWorsePairIds: string[];
  /** Complete pair IDs where indexed estimated token cost is strictly higher than plain. */
  indexTokenCostHigherPairIds: string[];
  /** Complete pair IDs where indexed search hit original wording and missed paraphrase. */
  indexParaphraseRegressionPairIds: string[];
  /** Complete pair IDs where plain search hit original wording and missed paraphrase. */
  plainParaphraseRegressionPairIds: string[];
  /** Individual wording job IDs (in complete pairs) where plain hit and index missed. */
  indexWorseThanPlainJobIds: string[];
};

export type PairedUncertaintyReport = {
  /** Sampling unit used for estimation and resampling. */
  samplingUnit: "complete-job-pair";
  /** Complete pairs kept together as resampling units. */
  completePairCount: number;
  /** Wordings represented by complete pairs (always 2 * completePairCount). */
  completeWordingCount: number;
  /** Incomplete pairs reported separately and excluded from resampling. */
  incompletePairCount: number;
  sampleStatus: PairedUncertaintySampleStatus;
  smallSampleThreshold: number;
  isSmallSample: boolean;
  resamples: number;
  confidenceLevel: number;
  seed: number;
  /** Hit-rate difference (indexed minus plain) across complete pairs. */
  hitRateDiff: PairedUncertaintyMetric;
  /** Estimated token-cost difference per wording (indexed minus plain) across complete pairs. */
  tokenCostDiff: PairedUncertaintyMetric;
  pairs: PairedUncertaintyPairSummary[];
  incompletePairs: IncompleteUncertaintyPair[];
  regressions: PairedUncertaintyRegressions;
  warnings: string[];
};

const DEFAULT_RESAMPLES = 1000;
const DEFAULT_CONFIDENCE_LEVEL = 0.95;
const DEFAULT_SEED = 20261229;
const DEFAULT_SMALL_SAMPLE_THRESHOLD = 10;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateWording(
  wording: unknown,
  label: string,
): { id: string; hit: boolean; tokens: number } {
  if (
    wording === null ||
    typeof wording !== "object" ||
    Array.isArray(wording)
  ) {
    throw new TypeError(`${label} must be an object`);
  }
  const entry = wording as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id.trim().length === 0) {
    throw new Error(`${label}.id must not be blank`);
  }
  if (typeof entry.hit !== "boolean") {
    throw new TypeError(`${label}.hit must be a boolean`);
  }
  if (
    typeof entry.tokens !== "number" ||
    !Number.isFinite(entry.tokens) ||
    entry.tokens < 0
  ) {
    throw new RangeError(
      `${label}.tokens must be a finite non-negative number`,
    );
  }
  return { id: entry.id, hit: entry.hit, tokens: entry.tokens };
}

function validateReport(report: PairedSearchReport): void {
  if (report === null || typeof report !== "object" || Array.isArray(report)) {
    throw new TypeError("report must be an object");
  }
  if (!Array.isArray(report.pairs)) {
    throw new TypeError("report.pairs must be an array");
  }
  const seenPairIds = new Set<string>();
  for (const pair of report.pairs) {
    if (pair === null || typeof pair !== "object" || Array.isArray(pair)) {
      throw new TypeError("each pair must be an object");
    }
    if (typeof pair.pairId !== "string" || pair.pairId.trim().length === 0) {
      throw new Error("pairId must not be blank");
    }
    if (seenPairIds.has(pair.pairId)) {
      throw new Error(`repeated pairId: ${pair.pairId}`);
    }
    seenPairIds.add(pair.pairId);
    if (pair.original !== undefined) {
      validateWording(pair.original.index, `${pair.pairId}.original.index`);
      validateWording(pair.original.plain, `${pair.pairId}.original.plain`);
    }
    if (pair.paraphrase !== undefined) {
      validateWording(pair.paraphrase.index, `${pair.pairId}.paraphrase.index`);
      validateWording(pair.paraphrase.plain, `${pair.pairId}.paraphrase.plain`);
    }
  }
}

function normalizeOptions(options: PairedUncertaintyOptions | undefined): {
  resamples: number;
  confidenceLevel: number;
  seed: number;
  smallSampleThreshold: number;
} {
  const resamples = options?.resamples ?? DEFAULT_RESAMPLES;
  const confidenceLevel = options?.confidenceLevel ?? DEFAULT_CONFIDENCE_LEVEL;
  const seedInput = options?.seed ?? DEFAULT_SEED;
  const smallSampleThreshold =
    options?.smallSampleThreshold ?? DEFAULT_SMALL_SAMPLE_THRESHOLD;

  if (!Number.isInteger(resamples) || resamples < 2) {
    throw new RangeError("resamples must be an integer of at least 2");
  }
  if (
    typeof confidenceLevel !== "number" ||
    !Number.isFinite(confidenceLevel) ||
    confidenceLevel <= 0 ||
    confidenceLevel >= 1
  ) {
    throw new RangeError("confidenceLevel must be strictly between 0 and 1");
  }
  if (!Number.isFinite(seedInput) || !Number.isInteger(seedInput)) {
    throw new RangeError("seed must be a finite integer");
  }
  if (!Number.isInteger(smallSampleThreshold) || smallSampleThreshold < 1) {
    throw new RangeError("smallSampleThreshold must be a positive integer");
  }

  return {
    resamples,
    confidenceLevel,
    seed: seedInput >>> 0,
    smallSampleThreshold,
  };
}

/** Mulberry32 deterministic PRNG returning values in [0, 1). */
function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type BootstrapTail = {
  offset: number;
  outerWeight: bigint;
  innerWeight: bigint;
  places: number;
  tooFewDraws: boolean;
};

// Express the shortest round-trip decimal as an integer times 10^-places.
function decimalParts(value: number): { digits: bigint; places: number } {
  const [coefficient, exponent] = Math.abs(value).toExponential().split("e");
  const digits = coefficient.replace(".", "");
  return {
    digits: BigInt(digits) * (value < 0 ? -1n : 1n),
    places: digits.length - 1 - Number(exponent),
  };
}

function bootstrapTail(
  resamples: number,
  confidenceLevel: number,
): BootstrapTail {
  // Subtracting 0.95 in binary can push an exact rank of 25 past a tie.
  const { digits, places } = decimalParts(confidenceLevel);
  const unit = 10n ** BigInt(places);

  // Divide by two as 5/10 so both weights stay exact through interpolation.
  const tail = (unit - digits) * 5n;
  const scale = unit * 10n;
  const rank = BigInt(resamples - 1) * tail;
  const remainder = rank % scale;
  return {
    offset: Number(rank / scale),
    outerWeight: scale - remainder,
    innerWeight: remainder,
    places: places + 1,
    tooFewDraws: BigInt(resamples) * tail < scale,
  };
}

function quantile(
  outerSum: number,
  innerSum: number,
  count: number,
  tail: BootstrapTail,
): number {
  const { outerWeight, innerWeight, places } = tail;
  if (innerWeight === 0n || outerSum === innerSum) return outerSum / count;

  if ((outerSum < 0 && innerSum > 0) || (innerSum < 0 && outerSum > 0)) {
    // Opposite signs can cancel exactly. Align the draw totals (including
    // half hits or tokens per pair) before rounding either weighted term.
    const a = decimalParts(outerSum);
    const b = decimalParts(innerSum);
    const common = Math.max(a.places, b.places);
    const weighted =
      a.digits * 10n ** BigInt(common - a.places) * outerWeight +
      b.digits * 10n ** BigInt(common - b.places) * innerWeight;
    return Number(`${weighted}e${-common - places}`) / count;
  }

  // Interpolate from the value closer to zero in both search directions
  // so rounding cannot reverse nearby percentiles.
  const outer = outerSum / count;
  const inner = innerSum / count;
  const [near, far, weight] =
    Math.abs(outer) < Math.abs(inner)
      ? [outer, inner, innerWeight]
      : [inner, outer, outerWeight];
  const estimate = near + (far - near) * Number(`${weight}e-${places}`);
  // A rounded difference can overshoot the far endpoint when weight rounds to one.
  return far > 0 ? Math.min(estimate, far) : Math.max(estimate, far);
}

function sampleStatusFor(
  count: number,
  smallSampleThreshold: number,
): PairedUncertaintySampleStatus {
  if (count === 0) return "no-complete-pairs";
  if (count === 1) return "single-pair";
  if (count < smallSampleThreshold) return "small-sample";
  return "ok";
}

function summarizeMetric(
  values: readonly number[],
  status: PairedUncertaintySampleStatus,
  resamples: number,
  confidenceLevel: number,
  seed: number,
  tail: BootstrapTail,
): PairedUncertaintyMetric {
  if (values.length === 0) {
    return { status, mean: null, min: null, max: null, interval: null };
  }

  let sum = 0;
  let min = values[0]!;
  let max = values[0]!;
  for (const value of values) {
    sum += value;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const mean = sum / values.length;

  const draw = createPrng(seed);
  const bootstrapSums = new Array<number>(resamples);
  for (let r = 0; r < resamples; r += 1) {
    let sampleSum = 0;
    for (let i = 0; i < values.length; i += 1) {
      const idx = Math.floor(draw() * values.length);
      sampleSum += values[idx]!;
    }
    bootstrapSums[r] = sampleSum;
  }
  bootstrapSums.sort((a, b) => a - b);

  const first = tail.offset;
  const last = resamples - 1 - tail.offset;
  const lower = quantile(
    bootstrapSums[first]!,
    bootstrapSums[first + 1]!,
    values.length,
    tail,
  );
  const upper = quantile(
    bootstrapSums[last]!,
    bootstrapSums[last - 1]!,
    values.length,
    tail,
  );

  return {
    status,
    mean,
    min,
    max,
    interval: {
      method: "paired-cluster-bootstrap-percentile",
      confidenceLevel,
      resamples,
      seed,
      lower,
      upper,
    },
  };
}

function summarizePair(pair: PairedSearchResult): PairedUncertaintyPairSummary {
  const original = pair.original!;
  const paraphrase = pair.paraphrase!;
  const indexHitRate =
    ((original.index.hit ? 1 : 0) + (paraphrase.index.hit ? 1 : 0)) / 2;
  const plainHitRate =
    ((original.plain.hit ? 1 : 0) + (paraphrase.plain.hit ? 1 : 0)) / 2;
  const indexMeanTokens = (original.index.tokens + paraphrase.index.tokens) / 2;
  const plainMeanTokens = (original.plain.tokens + paraphrase.plain.tokens) / 2;

  return {
    pairId: pair.pairId,
    originalJobId: original.index.id,
    paraphraseJobId: paraphrase.index.id,
    indexHitRate,
    plainHitRate,
    hitRateDiff: indexHitRate - plainHitRate,
    indexMeanTokens,
    plainMeanTokens,
    tokenCostDiff: indexMeanTokens - plainMeanTokens,
    indexParaphraseRegression: original.index.hit && !paraphrase.index.hit,
    plainParaphraseRegression: original.plain.hit && !paraphrase.plain.hit,
  };
}

/**
 * Add paired-cluster uncertainty intervals to an existing PairedSearchReport.
 * Each complete job pair (original + paraphrase) is kept together as a single
 * sampling unit so correlated paraphrases are not counted as independent jobs.
 * Incomplete pairs are reported separately and excluded from resampling.
 */
export function computePairedUncertainty(
  report: PairedSearchReport,
  options?: PairedUncertaintyOptions,
): PairedUncertaintyReport {
  validateReport(report);
  const { resamples, confidenceLevel, seed, smallSampleThreshold } =
    normalizeOptions(options);

  const completePairs: PairedSearchResult[] = [];
  const incompletePairs: IncompleteUncertaintyPair[] = [];

  for (const pair of report.pairs) {
    if (!pair.original || !pair.paraphrase) {
      const missing: IncompleteUncertaintyPair["missing"] =
        !pair.original && !pair.paraphrase
          ? "both"
          : !pair.original
            ? "original"
            : "paraphrase";
      incompletePairs.push({ pairId: pair.pairId, missing });
    } else {
      completePairs.push(pair);
    }
  }

  // Sort canonically so point estimates, ID lists, and resamples are
  // deterministic regardless of input array order.
  completePairs.sort((left, right) => compareText(left.pairId, right.pairId));
  incompletePairs.sort((left, right) => compareText(left.pairId, right.pairId));

  const pairs = completePairs.map(summarizePair);
  const indexWorseThanPlainJobIds: string[] = [];
  for (const pair of completePairs) {
    const original = pair.original!;
    const paraphrase = pair.paraphrase!;
    if (!original.index.hit && original.plain.hit) {
      indexWorseThanPlainJobIds.push(original.index.id);
    }
    if (!paraphrase.index.hit && paraphrase.plain.hit) {
      indexWorseThanPlainJobIds.push(paraphrase.index.id);
    }
  }
  indexWorseThanPlainJobIds.sort(compareText);

  const sampleStatus = sampleStatusFor(pairs.length, smallSampleThreshold);
  const isSmallSample = pairs.length < smallSampleThreshold;

  const tail = bootstrapTail(resamples, confidenceLevel);
  const hitRateDiff = summarizeMetric(
    pairs.map((pair) => pair.hitRateDiff),
    sampleStatus,
    resamples,
    confidenceLevel,
    seed,
    tail,
  );
  const tokenCostDiff = summarizeMetric(
    pairs.map((pair) => pair.tokenCostDiff),
    sampleStatus,
    resamples,
    confidenceLevel,
    seed,
    tail,
  );

  const warnings: string[] = [];
  if (sampleStatus === "no-complete-pairs") {
    warnings.push(
      "No complete pairs available; paired uncertainty intervals are omitted.",
    );
  } else if (sampleStatus === "single-pair") {
    warnings.push(
      "Only 1 complete pair; resampling repeats the same pair and produces a degenerate interval.",
    );
  } else if (sampleStatus === "small-sample") {
    warnings.push(
      `Small sample (${pairs.length} complete pairs < ${smallSampleThreshold}); bootstrap interval is unstable and should not be read as conclusive evidence.`,
    );
  }
  if (pairs.length > 0 && tail.tooFewDraws) {
    warnings.push(
      `Too few bootstrap resamples (${resamples}) for ${confidencePercent.format(confidenceLevel)} intervals. Expect fewer than one draw per tail, so both intervals may be misleading.`,
    );
  }
  if (incompletePairs.length > 0) {
    warnings.push(
      `${incompletePairs.length} incomplete pair(s) excluded from paired estimates and resampling.`,
    );
  }

  return {
    samplingUnit: "complete-job-pair",
    completePairCount: pairs.length,
    completeWordingCount: pairs.length * 2,
    incompletePairCount: incompletePairs.length,
    sampleStatus,
    smallSampleThreshold,
    isSmallSample,
    resamples,
    confidenceLevel,
    seed,
    hitRateDiff,
    tokenCostDiff,
    pairs,
    incompletePairs,
    regressions: {
      indexHitRateWorsePairIds: pairs
        .filter((pair) => pair.hitRateDiff < 0)
        .map((pair) => pair.pairId),
      indexTokenCostHigherPairIds: pairs
        .filter((pair) => pair.tokenCostDiff > 0)
        .map((pair) => pair.pairId),
      indexParaphraseRegressionPairIds: pairs
        .filter((pair) => pair.indexParaphraseRegression)
        .map((pair) => pair.pairId),
      plainParaphraseRegressionPairIds: pairs
        .filter((pair) => pair.plainParaphraseRegression)
        .map((pair) => pair.pairId),
      indexWorseThanPlainJobIds,
    },
    warnings,
  };
}

function formatNumber(value: number | null): string {
  if (value === null) return "—";
  // Use the shortest round-trip decimal so a nonzero difference stays visible.
  return value.toString();
}

function formatId(id: string): string {
  const quoted = JSON.stringify(id).replace(
    /[\u0085\u2028\u2029]/g,
    (character) =>
      "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"),
  );
  // A longer code span delimiter keeps even embedded backticks literal.
  let width = 1;
  for (const [run] of quoted.matchAll(/`+/g)) {
    width = Math.max(width, run.length + 1);
  }
  const delimiter = "`".repeat(width);
  return delimiter + quoted + delimiter;
}

function formatIdList(ids: readonly string[]): string {
  return ids.length === 0 ? "None" : ids.map(formatId).join(", ");
}

const confidencePercent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumSignificantDigits: 17,
});

export function pairedUncertaintyMarkdown(
  report: PairedUncertaintyReport,
): string {
  const formatInterval = (metric: PairedUncertaintyMetric): string => {
    if (!metric.interval) return "—";
    return `[${formatNumber(metric.interval.lower)}, ${formatNumber(metric.interval.upper)}]`;
  };
  const formatRange = (metric: PairedUncertaintyMetric): string => {
    if (metric.min === null || metric.max === null) return "—";
    return `[${formatNumber(metric.min)}, ${formatNumber(metric.max)}]`;
  };

  const lines = [
    "# Paired search uncertainty report",
    "",
    "HOLD pending #186, #83. Offline top-five comparison using complete job pairs (original + paraphrase kept together) as resampling units. Values are indexed minus plain. Synthetic or small-sample intervals do not establish real-world superiority.",
    "",
    `- Complete pairs: ${report.completePairCount} (${report.completeWordingCount} wordings)`,
    `- Incomplete pairs (excluded): ${report.incompletePairCount}`,
    `- Sample status: ${report.sampleStatus}${report.isSmallSample ? ` (small sample threshold: ${report.smallSampleThreshold})` : ""}`,
    `- Resampling: paired-cluster bootstrap percentile, ${report.resamples} resamples, ${confidencePercent.format(report.confidenceLevel)} interval, seed ${report.seed}`,
    "",
    "| Metric (indexed - plain) | Mean | Pair range | Interval | Sample status |",
    "| --- | ---: | ---: | ---: | --- |",
    `| Hit rate | ${formatNumber(report.hitRateDiff.mean)} | ${formatRange(report.hitRateDiff)} | ${formatInterval(report.hitRateDiff)} | ${report.hitRateDiff.status} |`,
    `| Estimated tokens per wording | ${formatNumber(report.tokenCostDiff.mean)} | ${formatRange(report.tokenCostDiff)} | ${formatInterval(report.tokenCostDiff)} | ${report.tokenCostDiff.status} |`,
  ];

  if (report.warnings.length > 0) {
    lines.push("", "## Notes", "");
    for (const warning of report.warnings) {
      lines.push(`- ${warning}`);
    }
  }

  lines.push(
    "",
    "## Regressions",
    "",
    `- Pairs where index hit rate is worse than plain: ${formatIdList(report.regressions.indexHitRateWorsePairIds)}`,
    `- Pairs where index token cost is higher than plain: ${formatIdList(report.regressions.indexTokenCostHigherPairIds)}`,
    `- Pairs where index regressed on paraphrase: ${formatIdList(report.regressions.indexParaphraseRegressionPairIds)}`,
    `- Pairs where plain regressed on paraphrase: ${formatIdList(report.regressions.plainParaphraseRegressionPairIds)}`,
    `- Complete-pair wording job IDs where plain hit and index missed: ${formatIdList(report.regressions.indexWorseThanPlainJobIds)}`,
    "",
    "## Incomplete pairs",
    "",
  );

  if (report.incompletePairs.length === 0) {
    lines.push("None");
  } else {
    for (const item of report.incompletePairs) {
      lines.push(`- ${formatId(item.pairId)}: missing ${item.missing}`);
    }
  }

  return `${lines.join("\n")}\n`;
}
