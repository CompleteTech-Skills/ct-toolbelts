import {
  explainContextRemeasurementDrift,
  type ContextRemeasurementDrift,
  type ContextRemeasurementItem,
  type ContextRemeasurementSnapshot,
} from "./context-remeasurement-drift.ts";
import {
  diagnoseUsageCheckpoints,
  type UsageCheckpoint,
  type UsageCheckpointHistory,
  type UsageCheckpointReport,
} from "./context-usage-checkpoints.ts";
import { addDecimalNumbers, type LoadScore } from "./load-score.ts";
import type { UsageContextState } from "./usage-context-bridge.ts";

export type ContextDriftCheckpointObservation = {
  /** Snapshot produced by the usage-context bridge. */
  readonly state: UsageContextState;
  /** Reported model total window for this observation, when available. */
  readonly totalWindow?: number | null;
  /**
   * Marks a conversation-only interval with no Tool Belts item change.
   * Conversation growth alone never triggers a new load score.
   */
  readonly chatOnly?: boolean;
};

export type ContextDriftCheckpointItemSnapshot = {
  readonly id: string;
  readonly kind: "skill" | "tool";
  /** Most recently measured resident size, kept separate from currentTokens. */
  readonly lastMeasuredTokens: number | null;
  /** Current observed or estimated size, or null when absent from current state. */
  readonly currentTokens: number | null;
  readonly presence: "present-in-context" | "present-out-of-context" | "absent";
  /** Whether the current size is an estimate rather than a reported value. */
  readonly estimated: boolean;
  /** Tokens included for this item in the current capacity calculation. */
  readonly capacityTokens: number;
};

export type ContextDriftCheckpointEntry = {
  readonly index: number;
  readonly hasMeasurement: boolean;
  readonly freeSpace: number | null;
  readonly totalWindow: number | null;
  readonly residentTokens: number;
  readonly capacityTokens: number | null;
  readonly capacityBasis: UsageContextState["contextBasis"];
  readonly contextEstimate: boolean;
  readonly usageEstimate: boolean;
  readonly estimate: boolean;
  /** True when this observation triggered a fresh load score calculation. */
  readonly triggersLoadScore: boolean;
  /** Effective load score; unchanged from the previous entry on chat-only intervals. */
  readonly score: LoadScore;
  readonly checkpoint: UsageCheckpoint;
  readonly history: UsageCheckpointHistory;
  readonly drift: ContextRemeasurementDrift;
  readonly items: readonly ContextDriftCheckpointItemSnapshot[];
};

export type ContextDriftCheckpointReplay = {
  readonly entries: readonly ContextDriftCheckpointEntry[];
  readonly checkpointReport: UsageCheckpointReport;
  readonly lastMeasurement: ContextRemeasurementSnapshot | null;
};

function validateTotalWindow(value: number | null): number | null {
  if (value !== null && (!Number.isFinite(value) || value < 0)) {
    throw new RangeError(
      "totalWindow must be a finite non-negative number or null",
    );
  }
  return value;
}

function resolveTotalWindow(
  observation: ContextDriftCheckpointObservation,
): number | null {
  if (observation.totalWindow !== undefined) {
    return validateTotalWindow(observation.totalWindow);
  }
  return observation.state.contextBasis === "total-window"
    ? validateTotalWindow(observation.state.context.available.tokens)
    : null;
}

function itemSignature(state: UsageContextState): string {
  const rows = state.items
    .map((item) => [
      item.id,
      item.kind,
      item.tokens,
      item.loaded,
      item.inContext,
      item.definitionInContext ?? null,
      item.resident,
      item.residentTokens ?? null,
      item.estimated,
    ])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return JSON.stringify(rows);
}

function currentVisibleItems(
  state: UsageContextState,
): readonly ContextRemeasurementItem[] {
  const visible: ContextRemeasurementItem[] = [];
  const seen = new Set<string>();
  const byId = new Map(state.items.map((item) => [item.id, item]));

  for (const item of state.items) {
    if (item.kind === "tool" && item.definitionInContext === false) continue;
    if (!item.inContext) continue;
    seen.add(item.id);
    visible.push({
      id: item.id,
      tokens: item.tokens,
      estimated: item.estimated,
    });
  }

  for (const resident of state.context.measurement?.residentItems ?? []) {
    if (seen.has(resident.id)) continue;
    seen.add(resident.id);
    visible.push({
      id: resident.id,
      tokens: resident.tokens,
      estimated: byId.get(resident.id)?.estimated ?? state.usageEstimate,
    });
  }

  return visible;
}

function mergeItems(
  state: UsageContextState,
  history: UsageCheckpointHistory,
): readonly ContextDriftCheckpointItemSnapshot[] {
  const byId = new Map(state.items.map((item) => [item.id, item]));
  const merged: ContextDriftCheckpointItemSnapshot[] = [];
  const seen = new Set<string>();

  for (const row of history.items) {
    seen.add(row.id);
    const current = byId.get(row.id);
    merged.push({
      id: row.id,
      kind: row.kind,
      lastMeasuredTokens: row.measuredTokens,
      currentTokens: current ? current.tokens : null,
      presence: row.presence,
      estimated: current ? current.estimated : state.usageEstimate,
      capacityTokens: row.capacityTokens,
    });
  }

  for (const item of state.items) {
    if (seen.has(item.id)) continue;
    merged.push({
      id: item.id,
      kind: item.kind,
      lastMeasuredTokens: null,
      currentTokens: item.tokens,
      presence: item.inContext
        ? "present-in-context"
        : "present-out-of-context",
      estimated: item.estimated,
      capacityTokens: 0,
    });
  }

  return merged;
}

/**
 * Replay supplied usage-context observations, combining checkpoint history with
 * free-space remeasurement drift while keeping last measured resident sizes
 * separate from current estimates.
 */
export function replayContextDriftCheckpoints(
  observations: readonly ContextDriftCheckpointObservation[],
): ContextDriftCheckpointReplay {
  if (observations.length === 0) {
    return {
      entries: [],
      checkpointReport: { checkpoints: [], history: [] },
      lastMeasurement: null,
    };
  }

  const states = observations.map((observation) => observation.state);
  const checkpointReport = diagnoseUsageCheckpoints(states);
  const entries: ContextDriftCheckpointEntry[] = [];

  let lastMeasurement: ContextRemeasurementSnapshot | null = null;
  let previousSignature: string | null = null;
  let previousBasis: UsageContextState["contextBasis"] | null = null;
  let previousEstimate: boolean | null = null;
  let previousTotalWindow: number | null = null;
  let previousScore: LoadScore | null = null;

  for (let index = 0; index < observations.length; index++) {
    const observation = observations[index];
    const state = observation.state;
    const checkpoint = checkpointReport.checkpoints[index];
    const history = checkpointReport.history[index];
    const totalWindow = resolveTotalWindow(observation);
    const signature = itemSignature(state);
    const itemsChanged =
      previousSignature === null || signature !== previousSignature;

    if (
      observation.chatOnly === true &&
      previousSignature !== null &&
      itemsChanged
    ) {
      throw new Error("chat-only observation cannot contain item changes");
    }

    const measurement = state.context.measurement;
    const hasMeasurement = measurement !== undefined;
    const freeSpace = hasMeasurement ? measurement.freeSpace : null;
    const residentTokens = history.residentTokens;

    if (hasMeasurement) {
      const expectedCapacity = addDecimalNumbers(freeSpace!, residentTokens);
      if (checkpoint.capacityTokens !== expectedCapacity) {
        throw new Error(
          `Measured capacity must equal free space plus resident tokens: ${checkpoint.capacityTokens} != ${expectedCapacity}`,
        );
      }
    }

    const drift = explainContextRemeasurementDrift({
      previous: lastMeasurement,
      next: { freeSpace, totalWindow },
      currentVisibleItems: currentVisibleItems(state),
    });

    const isChatOnly =
      previousScore !== null &&
      (observation.chatOnly === true ||
        (!itemsChanged &&
          state.contextBasis === previousBasis &&
          state.estimate === previousEstimate &&
          totalWindow === previousTotalWindow));
    const triggersLoadScore = !isChatOnly;
    const score: LoadScore =
      triggersLoadScore || previousScore === null
        ? checkpoint.score
        : previousScore;

    if (hasMeasurement) {
      const byId = new Map(state.items.map((item) => [item.id, item]));
      lastMeasurement = {
        freeSpace: measurement.freeSpace,
        totalWindow,
        residentItems: measurement.residentItems.map((item) => ({
          id: item.id,
          tokens: item.tokens,
          estimated: byId.get(item.id)?.estimated ?? state.usageEstimate,
        })),
      };
    }

    entries.push({
      index,
      hasMeasurement,
      freeSpace,
      totalWindow,
      residentTokens,
      capacityTokens: checkpoint.capacityTokens,
      capacityBasis: checkpoint.capacityBasis,
      contextEstimate: state.contextEstimate,
      usageEstimate: state.usageEstimate,
      estimate: state.estimate,
      triggersLoadScore,
      score,
      checkpoint,
      history,
      drift,
      items: mergeItems(state, history),
    });

    previousSignature = signature;
    previousBasis = state.contextBasis;
    previousEstimate = state.estimate;
    previousTotalWindow = totalWindow;
    previousScore = score;
  }

  return {
    entries,
    checkpointReport,
    lastMeasurement,
  };
}
