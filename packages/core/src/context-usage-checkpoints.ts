import {
  addDecimalNumbers,
  calculateLoadScore,
  calculateResidentTokenTotal,
  type LoadScore,
} from "./load-score.ts";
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
  readonly history: readonly UsageCheckpointHistory[];
};

export type UsageCheckpointHistoryItem = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  readonly presence: "present-in-context" | "present-out-of-context" | "absent";
  /** Most recent measured size, retained for tracing after a later remeasurement. */
  readonly measuredTokens: number | null;
  /** Measured tokens for this row that the current capacity calculation includes. */
  readonly capacityTokens: number;
};

export type UsageCheckpointHistory = {
  readonly checkpointIndex: number;
  /** Sum of row capacityTokens; matches the shared resident-token calculation. */
  readonly residentTokens: number;
  readonly items: readonly UsageCheckpointHistoryItem[];
};

/** Reconcile bridge snapshots without including observed item text. */
export function diagnoseUsageCheckpoints(
  states: readonly UsageContextState[],
): UsageCheckpointReport {
  const lastMeasuredById = new Map<
    string,
    { kind: "skill" | "tool"; tokens: number }
  >();
  const history: UsageCheckpointHistory[] = [];
  return {
    checkpoints: states.map((state, index) => {
      const scoreReport = getScoreInput(state);
      const scoreInput = scoreReport.input;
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
      for (const measured of state.context.measurement?.residentItems ?? []) {
        lastMeasuredById.set(measured.id, {
          kind: measured.kind,
          tokens: measured.tokens,
        });
      }
      const historyItems = [...lastMeasuredById].map(([id, measured]) => {
        const current = state.items.find((item) => item.id === id);
        const currentMeasuredTokens = measuredById.get(id);
        return {
          id,
          kind: measured.kind,
          presence: current
            ? current.inContext
              ? ("present-in-context" as const)
              : ("present-out-of-context" as const)
            : ("absent" as const),
          measuredTokens: currentMeasuredTokens ?? measured.tokens,
          capacityTokens: currentMeasuredTokens ?? 0,
        };
      });
      const residentTokens = calculateResidentTokenTotal(scoreInput);
      const rowResidentTokens = historyItems.reduce(
        (total, item) => addDecimalNumbers(total, item.capacityTokens),
        0,
      );
      if (rowResidentTokens !== residentTokens) {
        throw new Error(
          `Checkpoint history does not reconcile with scorer input: ${rowResidentTokens} != ${residentTokens}`,
        );
      }
      history.push({
        checkpointIndex: index,
        residentTokens,
        items: historyItems,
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
    history,
  };
}
