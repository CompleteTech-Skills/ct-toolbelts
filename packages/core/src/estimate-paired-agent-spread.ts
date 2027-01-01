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
      rows: PairedAgentObservation[];
      contexts: Set<string>;
    }
  >();
  const identityKeys: string[] = [];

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
        rows: [],
        contexts: new Set(),
      };
      groups.set(key, group);
      identityKeys.push(key);
    }
    group.contexts.add(observation.context);
    const comparison = comparisons.items[index];
    group.rows.push({
      agent: observation.agent,
      status:
        comparison.status === "unknown" ? "missing-measurement" : "measured",
      observationCount: 1,
      estimatedTokens: comparison.estimatedTokens,
      measuredTokens: comparison.measuredTokens,
      signedError: comparison.signedError,
    });
  });

  return identityKeys
    .sort((left, right) => {
      const a = groups.get(left)!;
      const b = groups.get(right)!;
      return (
        compareText(a.id, b.id) ||
        compareText(a.stage, b.stage) ||
        compareText(a.textKind, b.textKind)
      );
    })
    .map((key) => {
      const group = groups.get(key)!;
      const byAgent = new Map<string, PairedAgentObservation[]>();
      for (const row of group.rows) {
        const rows = byAgent.get(row.agent);
        if (rows) {
          rows.push(row);
        } else {
          byAgent.set(row.agent, [row]);
        }
      }
      let duplicates = false;
      for (const rows of byAgent.values()) {
        if (rows.length > 1) {
          duplicates = true;
          break;
        }
      }
      const unmatchedText = group.contexts.size > 1;
      const shared = !duplicates && !unmatchedText;

      const agents = [...byAgent.entries()]
        .sort(([left], [right]) => compareText(left, right))
        .map(([agent, rows]) => {
          if (rows.length > 1) {
            return {
              agent,
              status: "ambiguous-duplicate" as const,
              observationCount: rows.length,
              estimatedTokens: null,
              measuredTokens: null,
              signedError: null,
            };
          }
          return rows[0];
        });

      const comparableCounts = shared
        ? agents.flatMap((agent) =>
            agent.status === "measured" ? [agent.measuredTokens!] : [],
          )
        : [];
      const status = duplicates
        ? "ambiguous-duplicate"
        : unmatchedText
          ? "unmatched-text"
          : agents.some((agent) => agent.status === "missing-measurement")
            ? "missing-measurement"
            : "comparable";

      return {
        id: group.id,
        stage: group.stage,
        textKind: group.textKind,
        status,
        sharedEstimatedTokens: shared
          ? (group.rows[0]?.estimatedTokens ?? null)
          : null,
        agents,
        observedRange:
          comparableCounts.length < 2
            ? null
            : {
                min: Math.min(...comparableCounts),
                max: Math.max(...comparableCounts),
              },
      };
    });
}
