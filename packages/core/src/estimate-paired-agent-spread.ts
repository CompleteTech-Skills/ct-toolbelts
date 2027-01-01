import {
  compareItemEstimates,
  type ItemSizeObservation,
} from "./item-estimate-comparison.ts";

/** A context observation supplied by one agent at a named stage. */
export type PairedAgentItemObservation = ItemSizeObservation & {
  agent: string;
  stage: string;
  /** Separates text such as a skill summary from its expanded instructions. */
  textKind: string;
};

export type PairedAgentObservation = {
  agent: string;
  status: "measured" | "missing-measurement" | "ambiguous-duplicate";
  observationCount: number;
  estimatedTokens: number | null;
  measuredTokens: number | null;
  /** Estimate minus supplied count; positive means overestimated. */
  signedError: number | null;
};

export type PairedAgentItemSpread = {
  id: string;
  stage: string;
  textKind: string;
  status:
    | "comparable"
    | "unmatched-text"
    | "missing-measurement"
    | "ambiguous-duplicate";
  /** Present only when all unique observations contain identical text. */
  sharedEstimatedTokens: number | null;
  agents: PairedAgentObservation[];
  /** Min/max supplied counts, present only for at least two comparable measurements. */
  observedRange: { min: number; max: number } | null;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Compare supplied measurements for the same item across agents. Matching requires
 * identical item identity, stage, text kind, and context. Context bodies are omitted.
 */
export function estimatePairedAgentSpread(
  observations: readonly PairedAgentItemObservation[],
): PairedAgentItemSpread[] {
  const comparisons = compareItemEstimates(observations);
  const groups = new Map<
    string,
    {
      id: string;
      stage: string;
      textKind: string;
      byAgent: Map<string, PairedAgentObservation>;
      contexts: Set<string>;
      hasDuplicates: boolean;
      hasMissingMeasurement: boolean;
      firstEstimatedTokens: number | null;
      measuredCount: number;
      minMeasured: number;
      maxMeasured: number;
    }
  >();

  observations.forEach((observation, index) => {
    if (
      typeof observation.agent !== "string" ||
      observation.agent.trim().length === 0
    ) {
      throw new TypeError("Observation agent must be a non-empty string");
    }
    if (
      typeof observation.stage !== "string" ||
      observation.stage.trim().length === 0
    ) {
      throw new TypeError("Observation stage must be a non-empty string");
    }
    if (
      typeof observation.textKind !== "string" ||
      observation.textKind.trim().length === 0
    ) {
      throw new TypeError("Observation textKind must be a non-empty string");
    }

    const key = JSON.stringify([
      observation.id,
      observation.stage,
      observation.textKind,
    ]);
    let group = groups.get(key);
    if (!group) {
      group = {
        id: observation.id,
        stage: observation.stage,
        textKind: observation.textKind,
        byAgent: new Map(),
        contexts: new Set(),
        hasDuplicates: false,
        hasMissingMeasurement: false,
        firstEstimatedTokens: null,
        measuredCount: 0,
        minMeasured: Infinity,
        maxMeasured: -Infinity,
      };
      groups.set(key, group);
    }
    group.contexts.add(observation.context);
    const comparison = comparisons.items[index];
    if (group.firstEstimatedTokens === null) {
      group.firstEstimatedTokens = comparison.estimatedTokens;
    }

    const existing = group.byAgent.get(observation.agent);
    if (!existing) {
      if (comparison.status === "unknown") {
        group.hasMissingMeasurement = true;
        group.byAgent.set(observation.agent, {
          agent: observation.agent,
          status: "missing-measurement",
          observationCount: 1,
          estimatedTokens: comparison.estimatedTokens,
          measuredTokens: null,
          signedError: null,
        });
      } else {
        const measured = comparison.measuredTokens;
        if (group.measuredCount === 0) {
          group.minMeasured = measured;
          group.maxMeasured = measured;
        } else {
          if (measured < group.minMeasured) {
            group.minMeasured = measured;
          }
          if (measured > group.maxMeasured) {
            group.maxMeasured = measured;
          }
        }
        group.measuredCount += 1;
        group.byAgent.set(observation.agent, {
          agent: observation.agent,
          status: "measured",
          observationCount: 1,
          estimatedTokens: comparison.estimatedTokens,
          measuredTokens: measured,
          signedError: comparison.signedError,
        });
      }
      return;
    }

    group.hasDuplicates = true;
    if (existing.status === "ambiguous-duplicate") {
      existing.observationCount += 1;
    } else {
      existing.status = "ambiguous-duplicate";
      existing.observationCount = 2;
      existing.estimatedTokens = null;
      existing.measuredTokens = null;
      existing.signedError = null;
    }
  });

  return [...groups.values()]
    .sort(
      (a, b) =>
        compareText(a.id, b.id) ||
        compareText(a.stage, b.stage) ||
        compareText(a.textKind, b.textKind),
    )
    .map((group) => {
      const unmatchedText = group.contexts.size > 1;
      const shared = !group.hasDuplicates && !unmatchedText;
      const agents = [...group.byAgent.values()].sort((left, right) =>
        compareText(left.agent, right.agent),
      );
      const status = group.hasDuplicates
        ? "ambiguous-duplicate"
        : unmatchedText
          ? "unmatched-text"
          : group.hasMissingMeasurement
            ? "missing-measurement"
            : "comparable";

      return {
        id: group.id,
        stage: group.stage,
        textKind: group.textKind,
        status,
        sharedEstimatedTokens: shared ? group.firstEstimatedTokens : null,
        agents,
        observedRange:
          shared && group.measuredCount >= 2
            ? { min: group.minMeasured, max: group.maxMeasured }
            : null,
      };
    });
}
