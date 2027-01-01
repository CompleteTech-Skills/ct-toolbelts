import {
  reportEstimateMeasurementResolution,
  type EstimateMeasurementResolutionGroup,
} from "./estimate-measurement-resolution.ts";
import {
  summarizeEstimateRepeatVariation,
  type EstimateRepeatVariationGroup,
  type MeasuredTokenRange,
} from "./estimate-repeat-variation.ts";
import type { ItemSizeObservation } from "./item-estimate-comparison.ts";

export type EstimateRevisionDisagreement =
  "none" | "within-text" | "across-revisions" | "both";

export type EstimateRepeatRevisionGroup = {
  source: string;
  id: string;
  revisionCount: number;
  observationCount: number;
  knownCount: number;
  unknownCount: number;
  withinTextDisagreement: boolean;
  acrossRevisionDisagreement: boolean;
  disagreement: EstimateRevisionDisagreement;
  revisions: EstimateRepeatVariationGroup[];
};

export type EstimateRepeatRevisionSeparationReport = {
  observationCount: number;
  knownCount: number;
  unknownCount: number;
  /** Existing source and rounded-estimate cohorts, without delivered text. */
  resolutionGroups: EstimateMeasurementResolutionGroup[];
  /** Source and item pairs with multiple exact delivered texts. */
  groups: EstimateRepeatRevisionGroup[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function rangesDisagree(
  left: MeasuredTokenRange,
  right: MeasuredTokenRange,
): boolean {
  return left.min !== right.min || left.max !== right.max;
}

/**
 * Separate disagreement within exact delivered texts from differences across
 * revisions of the same source item. The report contains no delivered text.
 */
export function reportEstimateRepeatRevisionSeparation(
  observations: readonly ItemSizeObservation[],
): EstimateRepeatRevisionSeparationReport {
  const repeats = summarizeEstimateRepeatVariation(observations);
  const resolution = reportEstimateMeasurementResolution(observations);
  const identityGroups = new Map<string, EstimateRepeatVariationGroup[]>();

  for (const revision of repeats.groups) {
    const key = JSON.stringify([revision.source, revision.id]);
    const revisions = identityGroups.get(key) ?? [];
    revisions.push(revision);
    identityGroups.set(key, revisions);
  }

  const groups = [...identityGroups.values()]
    .filter((revisions) => revisions.length > 1)
    .map((revisions): EstimateRepeatRevisionGroup => {
      const first = revisions[0];
      const withinTextDisagreement = revisions.some(
        (revision) => (revision.measuredRange?.spread ?? 0) > 0,
      );
      let firstKnownRange: MeasuredTokenRange | null = null;
      let acrossRevisionDisagreement = false;
      for (const revision of revisions) {
        const range = revision.measuredRange;
        if (range === null) continue;
        if (firstKnownRange === null) {
          firstKnownRange = range;
        } else if (rangesDisagree(firstKnownRange, range)) {
          acrossRevisionDisagreement = true;
          break;
        }
      }
      const disagreement: EstimateRevisionDisagreement =
        withinTextDisagreement && acrossRevisionDisagreement
          ? "both"
          : withinTextDisagreement
            ? "within-text"
            : acrossRevisionDisagreement
              ? "across-revisions"
              : "none";

      return {
        source: first.source,
        id: first.id,
        revisionCount: revisions.length,
        observationCount: revisions.reduce(
          (total, revision) => total + revision.observationCount,
          0,
        ),
        knownCount: revisions.reduce(
          (total, revision) => total + revision.knownCount,
          0,
        ),
        unknownCount: revisions.reduce(
          (total, revision) => total + revision.missingCount,
          0,
        ),
        withinTextDisagreement,
        acrossRevisionDisagreement,
        disagreement,
        revisions,
      };
    })
    .sort(
      (left, right) =>
        compareText(left.source, right.source) ||
        compareText(left.id, right.id),
    );

  return {
    observationCount: repeats.observationCount,
    knownCount: repeats.knownCount,
    unknownCount: repeats.missingCount,
    resolutionGroups: resolution.groups,
    groups,
  };
}
