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

export type MatchedSourceDetailedExclusion = {
  id: string;
  stage: string;
  textKind: string;
  reason: MatchedSourceExclusion["reason"];
  absentSources: string[];
  unmeasuredSources: string[];
  repeatedSources: string[];
  textDiffers: boolean;
};

export type MatchedSourceCohortSummary = {
  sources: MatchedSourceComparison[];
  excluded: MatchedSourceExclusion[];
};

export type MatchedSourceCohortDetailedSummary = MatchedSourceCohortSummary & {
  excludedDetails: MatchedSourceDetailedExclusion[];
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function mean(values: readonly number[]): number | null {
  return values.length === 0
    ? null
    : values.reduce((total, value) => total + value, 0) / values.length;
}

/**
 * Compare reporting sources on identical, uniquely observed item text, report
 * each source's full measured sample separately, and include per-group exclusion
 * details keyed by id, stage, and textKind. Context text is omitted.
 */
export function compareMatchedSourceCohortDetailed(
  observations: readonly MatchedSourceObservation[],
  sources: readonly string[],
): MatchedSourceCohortDetailedSummary {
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

  const sortedSources = [...sources].sort(compareText);
  const fullSamples = new Map(
    sortedSources.map((source) => [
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
      stage: observation.stage ?? "default",
      textKind: observation.textKind ?? "default",
    })),
  );
  const commonBySource = new Map(
    sortedSources.map((source) => [
      source,
      [] as { absolute: number; signed: number }[],
    ]),
  );
  const excludedDetails: MatchedSourceDetailedExclusion[] = [];

  for (const item of paired) {
    const agents = new Map(item.agents.map((agent) => [agent.agent, agent]));
    const absentSources: string[] = [];
    const unmeasuredSources: string[] = [];
    const repeatedSources: string[] = [];

    for (const source of sortedSources) {
      const agent = agents.get(source);
      if (!agent) {
        absentSources.push(source);
      } else if (agent.status === "missing-measurement") {
        unmeasuredSources.push(source);
      } else if (agent.status === "ambiguous-duplicate") {
        repeatedSources.push(source);
      }
    }

    const textDiffers = item.status === "unmatched-text";
    const reason: MatchedSourceExclusion["reason"] | null =
      item.status === "ambiguous-duplicate"
        ? "ambiguous-repeat"
        : textDiffers
          ? "changed-text"
          : item.status === "missing-measurement" || absentSources.length > 0
            ? "missing-measurement"
            : null;
    if (reason !== null) {
      excludedDetails.push({
        id: item.id,
        stage: item.stage,
        textKind: item.textKind,
        reason,
        absentSources,
        unmeasuredSources,
        repeatedSources,
        textDiffers,
      });
      continue;
    }

    for (const source of sortedSources) {
      const agent = agents.get(source)!;
      // A comparable spread guarantees both values are present here.
      commonBySource.get(source)!.push({
        absolute: Math.abs(agent.signedError!),
        signed: agent.signedError!,
      });
    }
  }

  const sourceResults = sortedSources.map((source) => {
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

  excludedDetails.sort(
    (left, right) =>
      compareText(left.id, right.id) ||
      compareText(left.stage, right.stage) ||
      compareText(left.textKind, right.textKind) ||
      compareText(left.reason, right.reason),
  );
  const excluded: MatchedSourceExclusion[] = excludedDetails.map(
    ({ id, reason }) => ({ id, reason }),
  );
  return { sources: sourceResults, excluded, excludedDetails };
}

/**
 * Compare reporting sources on identical, uniquely observed item text, and
 * report each source's full measured sample separately. Context text is omitted.
 */
export function compareMatchedSourceCohort(
  observations: readonly MatchedSourceObservation[],
  sources: readonly string[],
): MatchedSourceCohortSummary {
  const { sources: sourceResults, excluded } =
    compareMatchedSourceCohortDetailed(observations, sources);
  return { sources: sourceResults, excluded };
}
