import type { AvailableContext, Measured } from "./available-context.ts";
import { toLoadScoreInput } from "./available-context.ts";
import {
  calculateLoadScore,
  calculateResidentTokenTotal,
  type LoadScore,
} from "./load-score.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  type BridgedItem,
  type UsageContextState,
  type UsageInput,
} from "./usage-context-bridge.ts";

export type ContextObservation = {
  readonly usage: UsageInput;
  readonly measured?: Measured;
  /**
   * Set false when passing a previously captured measurement solely to satisfy
   * the bridge for a mid-session change without supplying a fresh reading.
   */
  readonly freshMeasurement?: boolean;
};

export type ContextMeasurementAgeStep = {
  readonly position: number;
  readonly appliedFreeSpaceMeasurement: boolean;
  readonly ignoredFreeSpaceMeasurement: boolean;
  readonly updatedTotalWindow: boolean;
  readonly deliveries: number;
  readonly releases: number;
  readonly retainedUnloads: number;
  readonly denominatorBasis: AvailableContext["basis"];
  readonly denominatorTokens: number | null;
  readonly estimate: boolean;
};

export type ContextMeasurementAgeReport = {
  readonly observationCount: number;
  readonly lastMeasurementPosition: number | null;
  readonly lastTotalWindowPosition: number | null;
  readonly observationsSinceMeasurement: number | null;
  readonly deliveriesSinceMeasurement: number;
  readonly releasesSinceMeasurement: number;
  readonly retainedUnloadsSinceMeasurement: number;
  readonly ignoredFreeSpaceObservations: number;
  readonly currentDenominatorBasis: AvailableContext["basis"];
  readonly currentDenominatorTokens: number | null;
  readonly restingOnPriorFreeSpace: boolean;
  readonly freeSpaceTokens: number | null;
  readonly measuredResidentTokens: number;
  readonly postMeasurementTokenDelta: number | null;
  readonly usageBasis: UsageContextState["usageBasis"];
  readonly contextBasis: AvailableContext["basis"];
  readonly usageEstimate: boolean;
  readonly contextEstimate: boolean;
  readonly estimate: boolean;
  readonly score: LoadScore;
  readonly steps: readonly ContextMeasurementAgeStep[];
  readonly state: UsageContextState;
};

function isItemPresent(item: BridgedItem): boolean {
  if (item.kind === "tool" && item.definitionInContext === false) {
    return false;
  }
  return item.inContext;
}

function countTransitions(
  prevState: UsageContextState,
  nextState: UsageContextState,
): { deliveries: number; releases: number; retainedUnloads: number } {
  const prevById = new Map<string, BridgedItem>();
  for (const item of prevState.items) prevById.set(item.id, item);

  let deliveries = 0;
  let releases = 0;
  let retainedUnloads = 0;

  for (const next of nextState.items) {
    const prev = prevById.get(next.id);
    const prevPresent = prev !== undefined && isItemPresent(prev);
    const nextPresent = isItemPresent(next);

    const definitionShown =
      prev !== undefined &&
      prev.kind === "tool" &&
      prev.definitionInContext === false &&
      next.definitionInContext !== false;
    const expanded = prevPresent && nextPresent && next.tokens > prev.tokens;
    const reloaded =
      prev !== undefined && !prev.loaded && next.loaded && nextPresent;
    if (
      (!prevPresent && nextPresent) ||
      definitionShown ||
      expanded ||
      reloaded
    ) {
      deliveries += 1;
    }

    const unloaded = prev !== undefined && prev.loaded && !next.loaded;
    const leftContext = prevPresent && !nextPresent;
    const shrunk = prevPresent && nextPresent && next.tokens < prev.tokens;
    if (unloaded || leftContext || shrunk) {
      releases += 1;
      if (unloaded && nextPresent) {
        retainedUnloads += 1;
      }
    }
  }

  return { deliveries, releases, retainedUnloads };
}

function keepPriorFreeSpaceMeasurement(
  next: UsageContextState,
  previous: UsageContextState,
): UsageContextState {
  const measurement = previous.context.measurement;
  if (measurement === undefined) return next;

  const residentTokens = measurement.residentItems.reduce(
    (total, item) => total + item.tokens,
    0,
  );
  const context = {
    ...next.context,
    available: {
      tokens: measurement.freeSpace + residentTokens,
      basis: "free-space" as const,
      estimate: false,
    },
    measurement,
  };
  const contextEstimate = context.available.estimate;
  const usageEstimate =
    next.usageBasis === "estimated" ||
    next.items.some(
      (item) => item.estimated && (item.inContext || item.resident),
    );
  return Object.freeze({
    ...next,
    context,
    contextBasis: context.available.basis,
    contextEstimate,
    usageEstimate,
    estimate: contextEstimate || usageEstimate,
    scoreInput: toLoadScoreInput(context),
  });
}

function validateObservation(
  observation: unknown,
  position: number,
): ContextObservation {
  if (observation === null || typeof observation !== "object") {
    throw new TypeError(
      `Observation at position ${position} must be an object`,
    );
  }
  const candidate = observation as ContextObservation;
  if (
    candidate.freshMeasurement !== undefined &&
    typeof candidate.freshMeasurement !== "boolean"
  ) {
    throw new TypeError(
      `Observation at position ${position} freshMeasurement must be a boolean`,
    );
  }
  return candidate;
}

/**
 * Replay supplied context observations through the usage-context bridge and
 * report how much of the current score still rests on a prior free-space
 * reading without wall-clock expiry rules or consulting any running agent.
 */
export function reportContextMeasurementAge(
  initial: Omit<Measured, "phase">,
  observations: readonly ContextObservation[],
): ContextMeasurementAgeReport {
  if (!Array.isArray(observations)) {
    throw new TypeError("Observations must be an array");
  }

  let state = startUsageContext(initial);
  let lastMeasurementPosition: number | null = null;
  let lastTotalWindowPosition: number | null = null;
  let deliveriesSinceMeasurement = 0;
  let releasesSinceMeasurement = 0;
  let retainedUnloadsSinceMeasurement = 0;
  let ignoredFreeSpaceObservations = 0;

  const steps: ContextMeasurementAgeStep[] = [];

  for (let position = 0; position < observations.length; position++) {
    const observation = validateObservation(observations[position], position);
    const applied = applyUsageContext(
      state,
      observation.usage,
      observation.measured,
    );

    const hasFreeSpaceReport =
      observation.measured?.phase === "mid-session" &&
      observation.measured.report.freeSpace !== null;
    const hasWindowOnlyReport =
      observation.measured?.report.freeSpace === null &&
      observation.measured.report.totalWindow !== null;
    const measurementObjectChanged =
      applied.context.measurement !== undefined &&
      applied.context.measurement !== state.context.measurement;
    const treatAsFresh = observation.freshMeasurement !== false;
    const next =
      hasFreeSpaceReport && !treatAsFresh
        ? keepPriorFreeSpaceMeasurement(applied, state)
        : applied;

    const appliedFreeSpaceMeasurement =
      hasFreeSpaceReport && treatAsFresh && measurementObjectChanged;
    const ignoredFreeSpaceMeasurement =
      hasFreeSpaceReport && treatAsFresh && !measurementObjectChanged;
    const updatedTotalWindow =
      hasWindowOnlyReport &&
      next.context !== state.context &&
      next.context.available.basis === "total-window" &&
      next.context.available.tokens ===
        observation.measured?.report.totalWindow;

    const { deliveries, releases, retainedUnloads } = countTransitions(
      state,
      next,
    );

    if (appliedFreeSpaceMeasurement) {
      lastMeasurementPosition = position;
      deliveriesSinceMeasurement = 0;
      releasesSinceMeasurement = 0;
      retainedUnloadsSinceMeasurement = 0;
    } else {
      if (ignoredFreeSpaceMeasurement) {
        ignoredFreeSpaceObservations += 1;
      }
      if (updatedTotalWindow) {
        lastTotalWindowPosition = position;
      }
      deliveriesSinceMeasurement += deliveries;
      releasesSinceMeasurement += releases;
      retainedUnloadsSinceMeasurement += retainedUnloads;
    }

    const stepScoreReport = getScoreInput(next);
    const stepScore = calculateLoadScore(stepScoreReport.input);
    steps.push(
      Object.freeze({
        position,
        appliedFreeSpaceMeasurement,
        ignoredFreeSpaceMeasurement,
        updatedTotalWindow,
        deliveries,
        releases,
        retainedUnloads,
        denominatorBasis: stepScoreReport.contextBasis,
        denominatorTokens: stepScore.contextCapacity,
        estimate: stepScoreReport.estimate,
      }),
    );

    state = next;
  }

  const scoreReport = getScoreInput(state);
  const score = calculateLoadScore(scoreReport.input);
  const freeSpaceTokens = state.context.measurement?.freeSpace ?? null;
  const measuredResidentTokens = calculateResidentTokenTotal(scoreReport.input);
  const restingOnPriorFreeSpace =
    state.context.measurement !== undefined &&
    scoreReport.contextBasis === "free-space";

  return Object.freeze({
    observationCount: observations.length,
    lastMeasurementPosition,
    lastTotalWindowPosition,
    observationsSinceMeasurement:
      lastMeasurementPosition === null
        ? null
        : observations.length - 1 - lastMeasurementPosition,
    deliveriesSinceMeasurement,
    releasesSinceMeasurement,
    retainedUnloadsSinceMeasurement,
    ignoredFreeSpaceObservations,
    currentDenominatorBasis: scoreReport.contextBasis,
    currentDenominatorTokens: score.contextCapacity,
    restingOnPriorFreeSpace,
    freeSpaceTokens,
    measuredResidentTokens,
    postMeasurementTokenDelta: restingOnPriorFreeSpace
      ? score.tokensUsed - measuredResidentTokens
      : null,
    usageBasis: scoreReport.usageBasis,
    contextBasis: scoreReport.contextBasis,
    usageEstimate: scoreReport.usageEstimate,
    contextEstimate: scoreReport.contextEstimate,
    estimate: scoreReport.estimate,
    score,
    steps: Object.freeze(steps),
    state,
  });
}
