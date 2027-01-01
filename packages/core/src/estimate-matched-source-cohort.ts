import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";
import { estimatePairedAgentSpread } from "./estimate-paired-agent-spread.ts";

/** An item measurement associated with a reporting source and optional comparison dimensions. */
export type MatchedSourceObservation = ItemSizeObservation & {
  stage?: string;
  textKind?: string;
};

export type MatchedSourceErrorMeans = {
  itemCount: number;
  meanAbsoluteError: number | null;
  meanSignedError: number | null;
};

export type MatchedSourceComparison = {
  source: string;
  commonCohort: MatchedSourceErrorMeans;
  allObservations: {
    sampleCount: number;
    unknownCount: number;
    meanAbsoluteError: number | null;
    meanSignedError: number | null;
  };
};

export type MatchedSourceExclusion = {
  id: string;
  reason: "missing-measurement" | "changed-text" | "ambiguous-repeat";
};

export type MatchedSourceCohortSummary = {
  sources: MatchedSourceComparison[];
  excluded: MatchedSourceExclusion[];
};

const MISSING_DIMENSION = "missing";
const PRESENT_DIMENSION_PREFIX = "present:";

function encodeDimension(
  value: string | undefined,
  label: "stage" | "textKind",
): string {
  if (value === undefined) {
    return MISSING_DIMENSION;
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Observation ${label} must be a non-empty string`);
  }
  return `${PRESENT_DIMENSION_PREFIX}${value}`;
}

function mean(values: readonly number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;
}

/**
 * Compare reporting sources on identical, uniquely observed item text, and
 * report each source's full measured sample separately. Context text is omitted.
 */
export function compareMatchedSourceCohort(
  observations: readonly MatchedSourceObservation[],
  sources: readonly string[],
): MatchedSourceCohortSummary {
  if (!Array.isArray(sources) || sources.length < 2) {
    throw new TypeError("At least two reporting sources are required");
  }
  const sourceSet = new Set<string>();
  for (const source of sources) {
    if (typeof source !== "string" || source.trim().length === 0) {
      throw new TypeError("Reporting sources must be non-empty strings");
    }
    if (sourceSet.has(source)) {
      throw new TypeError("Reporting sources must be unique");
    }
    sourceSet.add(source);
  }

  for (const observation of observations) {
    if (!sourceSet.has(observation.source)) {
      throw new TypeError("Every observation source must be listed");
    }
  }

  const fullSamples = new Map(
    sources.map((source) => [
      source,
      compareItemEstimates(
        observations.filter((observation) => observation.source === source),
      ),
    ]),
  );
  const paired = estimatePairedAgentSpread(
    observations.map((observation) => ({
      ...observation,
      agent: observation.source,
      stage: encodeDimension(observation.stage, "stage"),
      textKind: encodeDimension(observation.textKind, "textKind"),
    })),
  );
  const commonBySource = new Map(
    sources.map((source) => [
      source,
      [] as { absolute: number; signed: number }[],
    ]),
  );
  const excluded: MatchedSourceExclusion[] = [];

  for (const item of paired) {
    const agents = new Map(item.agents.map((agent) => [agent.agent, agent]));
    const hasEverySource = sources.every((source) => agents.has(source));
    const reason: MatchedSourceExclusion["reason"] | null =
      item.status === "ambiguous-duplicate"
        ? "ambiguous-repeat"
        : item.status === "unmatched-text"
          ? "changed-text"
          : item.status === "missing-measurement" || !hasEverySource
            ? "missing-measurement"
            : null;
    if (reason !== null) {
      excluded.push({ id: item.id, reason });
      continue;
    }

    for (const source of sources) {
      const agent = agents.get(source)!;
      // A comparable spread guarantees both values are present here.
      commonBySource.get(source)!.push({
        absolute: Math.abs(agent.signedError!),
        signed: agent.signedError!,
      });
    }
  }

  const sourceResults = [...sources]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((source) => {
      const full = fullSamples.get(source)!;
      const fullAbsolute: number[] = [];
      const fullSigned: number[] = [];
      for (const item of full.items) {
        if (item.status === "measured") {
          fullAbsolute.push(item.absoluteError);
          fullSigned.push(item.signedError);
        }
      }
      const common = commonBySource.get(source)!;
      return {
        source,
        commonCohort: {
          itemCount: common.length,
          meanAbsoluteError: mean(common.map((item) => item.absolute)),
          meanSignedError: mean(common.map((item) => item.signed)),
        },
        allObservations: {
          sampleCount: full.sampleCount,
          unknownCount: full.unknownCount,
          meanAbsoluteError: mean(fullAbsolute),
          meanSignedError: mean(fullSigned),
        },
      };
    });

  excluded.sort((left, right) =>
    left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
  return { sources: sourceResults, excluded };
}
