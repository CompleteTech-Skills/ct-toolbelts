import { calculateLoadScore, type LoadScore } from "./load-score.ts";
import {
  getScoreInput,
  type UsageContextState,
} from "./usage-context-bridge.ts";

export type UsageCheckpointItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly status:
    | "measured-resident"
    | "arrived-after-measurement"
    | "definition-not-in-context"
    | "capacity-unmeasured";
  /** Tokens attributed to this item at the free-space measurement, if resident. */
  readonly measuredTokens: number | null;
  /** Current observed or estimated item size. */
  readonly currentTokens: number;
  readonly currentInContext: boolean;
  /** A measured resident is absent from the current context but remains in capacity. */
  readonly released: boolean;
};

export type UsageCheckpoint = {
  readonly index: number;
  readonly capacityTokens: number | null;
  readonly capacityBasis: UsageContextState["contextBasis"];
  readonly estimate: boolean;
  readonly score: LoadScore;
  readonly items: readonly UsageCheckpointItem[];
};

export type UsageCheckpointReport = {
  readonly checkpoints: readonly UsageCheckpoint[];
};

/** Reconcile bridge snapshots without including observed item text. */
export function diagnoseUsageCheckpoints(
  states: readonly UsageContextState[],
): UsageCheckpointReport {
  return {
    checkpoints: states.map((state, index) => {
      const scoreInput = getScoreInput(state).input;
      const score = calculateLoadScore(scoreInput);
      const measuredById = new Map(
        (state.context.measurement?.residentItems ?? []).map((item) => [
          item.id,
          item.tokens,
        ]),
      );
      const items: UsageCheckpointItem[] = state.items.map((item) => {
        const measuredTokens = measuredById.get(item.id) ?? null;
        const measuredResident = measuredById.has(item.id);
        const status: UsageCheckpointItem["status"] =
          item.kind === "tool" && item.definitionInContext === false
            ? "definition-not-in-context"
            : measuredResident
              ? "measured-resident"
              : state.context.measurement !== undefined ||
                  state.contextBasis === "total-window"
                ? "arrived-after-measurement"
                : "capacity-unmeasured";
        return {
          id: item.id,
          kind: item.kind,
          status,
          measuredTokens,
          currentTokens: item.tokens,
          currentInContext: item.inContext,
          released: measuredResident && !item.inContext,
        };
      });
      return {
        index,
        capacityTokens: score.contextCapacity,
        capacityBasis: state.contextBasis,
        estimate: getScoreInput(state).estimate,
        score,
        items,
      };
    }),
  };
}
