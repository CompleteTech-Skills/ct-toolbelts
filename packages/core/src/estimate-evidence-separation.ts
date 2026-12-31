import {
  compareItemEstimates,
  type ItemEstimateComparison,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** Caller supplied evidence class for an observation. */
export type EstimateEvidenceProvenance = "recorded" | "synthetic";

/** One observation and its explicit evidence class; omitted provenance is unclassified. */
export type EstimateEvidenceEntry = {
  observation: ItemSizeObservation;
  provenance?: EstimateEvidenceProvenance;
};

export type ClassifiedItemEstimateComparison = ItemEstimateComparison & {
  provenance: EstimateEvidenceProvenance | "unclassified";
};

/** Recorded measurements used for measured error totals, plus excluded counts. */
export type EstimateEvidenceSeparationReport = {
  items: ClassifiedItemEstimateComparison[];
  /** Count of recorded observations with a known measurement, including zero. */
  sampleCount: number;
  /** Count of recorded observations with an unknown measurement. */
  unknownCount: number;
  recordedCount: number;
  syntheticCount: number;
  unclassifiedCount: number;
  totalAbsoluteError: number;
  meanAbsoluteError: number | null;
};

/**
 * Separate caller-classified evidence while reusing the shared estimate logic.
 * Source names and measurement values never determine provenance. Context text
 * is not included in the returned report.
 */
export function reportEstimateEvidenceSeparation(
  entries: readonly EstimateEvidenceEntry[],
): EstimateEvidenceSeparationReport {
  if (!Array.isArray(entries)) {
    throw new TypeError("Entries must be an array");
  }

  const observations: ItemSizeObservation[] = [];
  const provenances: (EstimateEvidenceProvenance | "unclassified")[] = [];

  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) {
      throw new TypeError("Each entry must be an object");
    }

    const { observation, provenance } = entry;
    if (
      provenance !== undefined &&
      provenance !== "recorded" &&
      provenance !== "synthetic"
    ) {
      throw new TypeError("Entry provenance must be recorded or synthetic");
    }

    observations.push(observation);
    provenances.push(provenance ?? "unclassified");
  }

  const comparison = compareItemEstimates(observations);
  let recordedCount = 0;
  let syntheticCount = 0;
  let unclassifiedCount = 0;
  let sampleCount = 0;
  let unknownCount = 0;
  let totalAbsoluteError = 0;
  const items: ClassifiedItemEstimateComparison[] = comparison.items.map(
    (item, index) => {
      const provenance = provenances[index];
      if (provenance === "recorded") {
        recordedCount += 1;
        if (item.status === "unknown") {
          unknownCount += 1;
        } else {
          sampleCount += 1;
          totalAbsoluteError += item.absoluteError;
        }
      } else if (provenance === "synthetic") {
        syntheticCount += 1;
      } else {
        unclassifiedCount += 1;
      }

      return { ...item, provenance };
    },
  );

  return {
    items,
    sampleCount,
    unknownCount,
    recordedCount,
    syntheticCount,
    unclassifiedCount,
    totalAbsoluteError,
    meanAbsoluteError:
      sampleCount === 0 ? null : totalAbsoluteError / sampleCount,
  };
}
