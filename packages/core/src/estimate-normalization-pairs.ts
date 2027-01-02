import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";
import { estimateItemSize } from "./item-size.ts";

/** Unicode normalization form carried by a supplied observation. */
export type NormalizationForm = "NFC" | "NFD";

/** Whether an observation is synthetic test data or genuine supplied evidence. */
export type NormalizationEvidence = "synthetic" | "supplied";

/** Identity shared by paired NFC and NFD observations. */
export type NormalizationObservationKey = {
  source: string;
  item: string;
  deliveryStage: string;
};

/** One supplied observation for a single Unicode normalization form. */
export type NormalizationObservation = NormalizationObservationKey & {
  form: NormalizationForm;
  /** Original context string, kept intact when counting code points. */
  context: string;
  /** Measured token count, or null/undefined when unknown. */
  measuredTokens?: number | null;
  /** Defaults to "synthetic" when source starts with "synthetic:", else "supplied". */
  evidence?: NormalizationEvidence;
};

export type NormalizationPairStatus =
  "paired" | "missing" | "ambiguous" | "non-equivalent";

export type NormalizationErrorDifferenceCause =
  "none" | "rounding-only" | "measured-only" | "both";

export type NormalizationSideSummary = {
  codePoints: number;
  estimatedTokens: number;
  measuredTokens: number | null;
  signedError: number | null;
  absoluteError: number | null;
  /** Ceiling rounding overhead in tokens: estimatedTokens - codePoints / 4. */
  roundingOverhead: number;
};

export type NormalizationPairResult = NormalizationObservationKey & {
  status: NormalizationPairStatus;
  evidence: NormalizationEvidence;
  /** True when a non-equivalent pair matches only under compatibility normalization (NFKC). */
  compatibilityOnly: boolean;
  missingForm: NormalizationForm | null;
  nfcCount: number;
  nfdCount: number;
  nfc: NormalizationSideSummary | null;
  nfd: NormalizationSideSummary | null;
  /** NFD code points minus NFC code points (paired only). */
  codePointDifference: number | null;
  /** NFD estimated tokens minus NFC estimated tokens (paired only). */
  estimatedDifference: number | null;
  /** True when NFC and NFD cross a 4-code-point estimate boundary (paired only). */
  crossesFourCharBoundary: boolean | null;
  /** Change in ceiling rounding overhead: NFD overhead minus NFC overhead (paired only). */
  roundingDifference: number | null;
  /** NFD measured tokens minus NFC measured tokens (paired with both measured). */
  measuredDifference: number | null;
  /** NFD signed error minus NFC signed error (paired with both measured). */
  signedErrorDifference: number | null;
  /** NFD absolute error minus NFC absolute error (paired with both measured). */
  absoluteErrorDifference: number | null;
  errorDifferenceCause: NormalizationErrorDifferenceCause | null;
};

export type NormalizationPairSummary = {
  pairs: NormalizationPairResult[];
  pairCount: number;
  missingCount: number;
  ambiguousCount: number;
  nonEquivalentCount: number;
  compatibilityOnlyCount: number;
  boundaryCrossingCount: number;
  roundingOnlyCount: number;
  measuredOnlyCount: number;
  bothChangedCount: number;
  syntheticPairCount: number;
  syntheticMeasuredPairCount: number;
  /** Paired supplied (non-synthetic) observations with measured counts on both sides. */
  realMeasuredPairCount: number;
  /** Mean |nfdAbsoluteError - nfcAbsoluteError| for genuine supplied evidence only. */
  realMeanAbsoluteErrorDifference: number | null;
  /** Max |nfdAbsoluteError - nfcAbsoluteError| for genuine supplied evidence only. */
  realMaxAbsoluteErrorDifference: number | null;
};

type ValidatedObservation = NormalizationObservationKey & {
  form: NormalizationForm;
  context: string;
  measuredTokens: number | null | undefined;
  evidence: NormalizationEvidence;
};

type GroupEntry = {
  key: NormalizationObservationKey;
  nfc: ValidatedObservation[];
  nfd: ValidatedObservation[];
};

function requireNonEmptyString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
  return value;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

function countCodePoints(text: string): number {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function keyId(key: NormalizationObservationKey): string {
  return JSON.stringify([key.source, key.item, key.deliveryStage]);
}

function resolveEvidence(
  source: string,
  evidence: unknown,
): NormalizationEvidence {
  if (evidence === undefined) {
    return source.startsWith("synthetic:") ? "synthetic" : "supplied";
  }
  if (evidence !== "synthetic" && evidence !== "supplied") {
    throw new TypeError(
      'Observation evidence must be "synthetic" or "supplied"',
    );
  }
  return evidence;
}

function summarizeSide(
  observation: ValidatedObservation,
  comparison: {
    estimatedTokens: number;
    measuredTokens: number | null;
    signedError: number | null;
    absoluteError: number | null;
  },
): NormalizationSideSummary {
  const codePoints = countCodePoints(observation.context);
  const estimatedTokens = estimateItemSize(observation.context);
  const roundingOverhead = normalizeZero(estimatedTokens - codePoints / 4);

  return {
    codePoints,
    estimatedTokens: comparison.estimatedTokens,
    measuredTokens: comparison.measuredTokens,
    signedError: comparison.signedError,
    absoluteError: comparison.absoluteError,
    roundingOverhead,
  };
}

function classifyCause(
  estimatedDifference: number,
  measuredDifference: number,
): NormalizationErrorDifferenceCause {
  const estChanged = estimatedDifference !== 0;
  const measuredChanged = measuredDifference !== 0;
  if (estChanged && measuredChanged) return "both";
  if (estChanged) return "rounding-only";
  if (measuredChanged) return "measured-only";
  return "none";
}

/**
 * Pair supplied NFC and NFD observations for the same source, item, and
 * delivery stage when their text is canonically equivalent. Keeps original
 * strings intact when counting code points, separates ceiling rounding
 * differences from measured count differences, and never returns text.
 */
export function compareNormalizationPairs(
  observations: readonly NormalizationObservation[],
): NormalizationPairSummary {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  const groups = new Map<string, GroupEntry>();
  const flatObservations: ItemSizeObservation[] = [];
  const flatIndexes = new Map<ValidatedObservation, number>();

  for (const raw of observations) {
    if (typeof raw !== "object" || raw === null) {
      throw new TypeError("Each observation must be an object");
    }

    const key: NormalizationObservationKey = {
      source: requireNonEmptyString(raw.source, "Observation source"),
      item: requireNonEmptyString(raw.item, "Observation item"),
      deliveryStage: requireNonEmptyString(
        raw.deliveryStage,
        "Observation deliveryStage",
      ),
    };

    if (raw.form !== "NFC" && raw.form !== "NFD") {
      throw new TypeError('Observation form must be "NFC" or "NFD"');
    }
    if (typeof raw.context !== "string") {
      throw new TypeError("Observation context must be a string");
    }
    if (raw.context !== raw.context.normalize(raw.form)) {
      throw new RangeError(`Observation context is not in ${raw.form} form`);
    }
    if (
      raw.measuredTokens !== null &&
      raw.measuredTokens !== undefined &&
      (typeof raw.measuredTokens !== "number" ||
        !Number.isSafeInteger(raw.measuredTokens) ||
        raw.measuredTokens < 0)
    ) {
      throw new RangeError(
        "Observation measuredTokens must be a non-negative safe integer or null/undefined",
      );
    }

    const evidence = resolveEvidence(key.source, raw.evidence);
    const validated: ValidatedObservation = {
      ...key,
      form: raw.form,
      context: raw.context,
      measuredTokens: raw.measuredTokens,
      evidence,
    };

    const id = keyId(key);
    const group = groups.get(id) ?? { key, nfc: [], nfd: [] };
    if (validated.form === "NFC") {
      group.nfc.push(validated);
    } else {
      group.nfd.push(validated);
    }
    groups.set(id, group);

    flatIndexes.set(validated, flatObservations.length);
    flatObservations.push({
      id: validated.item,
      source: validated.source,
      context: validated.context,
      measuredTokens: validated.measuredTokens,
    });
  }

  const compared = compareItemEstimates(flatObservations).items;

  const pairs: NormalizationPairResult[] = [];
  let pairCount = 0;
  let missingCount = 0;
  let ambiguousCount = 0;
  let nonEquivalentCount = 0;
  let compatibilityOnlyCount = 0;
  let boundaryCrossingCount = 0;
  let roundingOnlyCount = 0;
  let measuredOnlyCount = 0;
  let bothChangedCount = 0;
  let syntheticPairCount = 0;
  let syntheticMeasuredPairCount = 0;
  let realMeasuredPairCount = 0;
  let realTotalAbsErrorDiff = 0;
  let realMaxAbsErrorDiff: number | null = null;

  for (const group of groups.values()) {
    const nfcCount = group.nfc.length;
    const nfdCount = group.nfd.length;
    const hasSynthetic =
      group.nfc.some((o) => o.evidence === "synthetic") ||
      group.nfd.some((o) => o.evidence === "synthetic");
    const evidence: NormalizationEvidence = hasSynthetic
      ? "synthetic"
      : "supplied";

    if (nfcCount > 1 || nfdCount > 1) {
      ambiguousCount += 1;
      pairs.push({
        ...group.key,
        status: "ambiguous",
        evidence,
        compatibilityOnly: false,
        missingForm: nfcCount === 0 ? "NFC" : nfdCount === 0 ? "NFD" : null,
        nfcCount,
        nfdCount,
        nfc: null,
        nfd: null,
        codePointDifference: null,
        estimatedDifference: null,
        crossesFourCharBoundary: null,
        roundingDifference: null,
        measuredDifference: null,
        signedErrorDifference: null,
        absoluteErrorDifference: null,
        errorDifferenceCause: null,
      });
      continue;
    }

    if (nfcCount === 0 || nfdCount === 0) {
      missingCount += 1;
      const single = nfcCount === 1 ? group.nfc[0]! : group.nfd[0]!;
      const singleSummary = summarizeSide(
        single,
        compared[flatIndexes.get(single)!]!,
      );
      pairs.push({
        ...group.key,
        status: "missing",
        evidence,
        compatibilityOnly: false,
        missingForm: nfcCount === 0 ? "NFC" : "NFD",
        nfcCount,
        nfdCount,
        nfc: nfcCount === 1 ? singleSummary : null,
        nfd: nfdCount === 1 ? singleSummary : null,
        codePointDifference: null,
        estimatedDifference: null,
        crossesFourCharBoundary: null,
        roundingDifference: null,
        measuredDifference: null,
        signedErrorDifference: null,
        absoluteErrorDifference: null,
        errorDifferenceCause: null,
      });
      continue;
    }

    const nfcObs = group.nfc[0]!;
    const nfdObs = group.nfd[0]!;
    const nfcSummary = summarizeSide(
      nfcObs,
      compared[flatIndexes.get(nfcObs)!]!,
    );
    const nfdSummary = summarizeSide(
      nfdObs,
      compared[flatIndexes.get(nfdObs)!]!,
    );

    const canonicallyEquivalent =
      nfcObs.context.normalize("NFC") === nfdObs.context.normalize("NFC");

    if (!canonicallyEquivalent) {
      const compatibilityOnly =
        nfcObs.context.normalize("NFKC") === nfdObs.context.normalize("NFKC");
      nonEquivalentCount += 1;
      if (compatibilityOnly) {
        compatibilityOnlyCount += 1;
      }
      pairs.push({
        ...group.key,
        status: "non-equivalent",
        evidence,
        compatibilityOnly,
        missingForm: null,
        nfcCount,
        nfdCount,
        nfc: nfcSummary,
        nfd: nfdSummary,
        codePointDifference: null,
        estimatedDifference: null,
        crossesFourCharBoundary: null,
        roundingDifference: null,
        measuredDifference: null,
        signedErrorDifference: null,
        absoluteErrorDifference: null,
        errorDifferenceCause: null,
      });
      continue;
    }

    const codePointDifference = normalizeZero(
      nfdSummary.codePoints - nfcSummary.codePoints,
    );
    const estimatedDifference = normalizeZero(
      nfdSummary.estimatedTokens - nfcSummary.estimatedTokens,
    );
    const crossesFourCharBoundary = estimatedDifference !== 0;
    const roundingDifference = normalizeZero(
      nfdSummary.roundingOverhead - nfcSummary.roundingOverhead,
    );

    const hasBothMeasurements =
      nfcSummary.measuredTokens !== null && nfdSummary.measuredTokens !== null;

    const measuredDifference = hasBothMeasurements
      ? normalizeZero(nfdSummary.measuredTokens! - nfcSummary.measuredTokens!)
      : null;
    const signedErrorDifference = hasBothMeasurements
      ? normalizeZero(nfdSummary.signedError! - nfcSummary.signedError!)
      : null;
    const absoluteErrorDifference = hasBothMeasurements
      ? normalizeZero(nfdSummary.absoluteError! - nfcSummary.absoluteError!)
      : null;
    const errorDifferenceCause = hasBothMeasurements
      ? classifyCause(estimatedDifference, measuredDifference!)
      : null;

    pairCount += 1;
    if (crossesFourCharBoundary) {
      boundaryCrossingCount += 1;
    }
    if (errorDifferenceCause === "rounding-only") {
      roundingOnlyCount += 1;
    } else if (errorDifferenceCause === "measured-only") {
      measuredOnlyCount += 1;
    } else if (errorDifferenceCause === "both") {
      bothChangedCount += 1;
    }

    if (evidence === "synthetic") {
      syntheticPairCount += 1;
      if (hasBothMeasurements) {
        syntheticMeasuredPairCount += 1;
      }
    } else if (hasBothMeasurements) {
      const magnitude = Math.abs(absoluteErrorDifference!);
      realMeasuredPairCount += 1;
      realTotalAbsErrorDiff += magnitude;
      realMaxAbsErrorDiff =
        realMaxAbsErrorDiff === null
          ? magnitude
          : Math.max(realMaxAbsErrorDiff, magnitude);
    }

    pairs.push({
      ...group.key,
      status: "paired",
      evidence,
      compatibilityOnly: false,
      missingForm: null,
      nfcCount,
      nfdCount,
      nfc: nfcSummary,
      nfd: nfdSummary,
      codePointDifference,
      estimatedDifference,
      crossesFourCharBoundary,
      roundingDifference,
      measuredDifference,
      signedErrorDifference,
      absoluteErrorDifference,
      errorDifferenceCause,
    });
  }

  return {
    pairs,
    pairCount,
    missingCount,
    ambiguousCount,
    nonEquivalentCount,
    compatibilityOnlyCount,
    boundaryCrossingCount,
    roundingOnlyCount,
    measuredOnlyCount,
    bothChangedCount,
    syntheticPairCount,
    syntheticMeasuredPairCount,
    realMeasuredPairCount,
    realMeanAbsoluteErrorDifference:
      realMeasuredPairCount === 0
        ? null
        : realTotalAbsErrorDiff / realMeasuredPairCount,
    realMaxAbsoluteErrorDifference: realMaxAbsErrorDiff,
  };
}
