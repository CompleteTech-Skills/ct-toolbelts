import {
  readContext,
  type AgentAdapter,
  type ContextReport,
} from "./adapter-contract.ts";
import {
  contextUsage,
  type Usage,
  type UsageItem,
} from "../../core/src/estimated-usage.ts";
import type { Measured } from "../../core/src/available-context.ts";
import {
  applyUsageContext,
  getScoreInput,
  startUsageContext,
  updateUsageContextSetting,
  usageItemId,
  type ScoreInputReport,
  type UsageContextState,
  type UsageInput,
} from "../../core/src/usage-context-bridge.ts";

export type ContextPhase = Measured["phase"];

export type EstimateDetails = {
  readonly usageBasis: UsageContextState["usageBasis"];
  readonly usageEstimate: boolean;
  readonly capacityBasis: UsageContextState["contextBasis"];
  readonly capacityEstimate: boolean;
  readonly anyEstimate: boolean;
};

export type AdapterContextObservation = {
  readonly state: UsageContextState;
  readonly phase: ContextPhase;
  readonly report: ContextReport | null;
  readonly measured: boolean;
  readonly score: ScoreInputReport;
  readonly estimates: EstimateDetails;
};

export type StartAdapterUsageContextOptions = {
  readonly adapter: AgentAdapter;
  readonly userSetting?: number | null;
};

export type ObserveAdapterUsageContextOptions = {
  readonly state: UsageContextState;
  readonly adapter: AgentAdapter;
  readonly phase: ContextPhase;
  readonly observation: UsageInput;
  readonly userSetting?: number | null;
};

function nonNegativeFinite(name: string, value: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite non-negative number`);
  }
  return value;
}

function normalizeUserSetting(userSetting?: number | null): number | null {
  if (userSetting === undefined || userSetting === null) {
    return null;
  }
  return nonNegativeFinite("userSetting", userSetting);
}

function validatePhase(phase: unknown): ContextPhase {
  if (phase !== "start" && phase !== "mid-session") {
    throw new TypeError('phase must be "start" or "mid-session"');
  }
  return phase;
}

function isItemInContext(item: UsageItem): boolean {
  if (item.kind === "tool" && item.definitionInContext === false) {
    return false;
  }
  if (item.inContext === false) {
    return false;
  }
  return item.loaded || item.resident || item.inContext === true;
}

function resolveUsage(usageInput: UsageInput): Usage {
  if (usageInput === null || typeof usageInput !== "object") {
    throw new TypeError("Usage input must be an object");
  }
  if ("events" in usageInput) {
    return contextUsage(usageInput);
  }
  if (usageInput.basis !== "reported" && usageInput.basis !== "estimated") {
    throw new TypeError("Usage basis must be reported or estimated");
  }
  if (!Array.isArray(usageInput.items)) {
    throw new TypeError("Usage items must be an array");
  }
  return usageInput;
}

function validateUsageItem(item: UsageItem): void {
  if (item === null || typeof item !== "object") {
    throw new TypeError("Usage item must be an object");
  }
  if (item.kind !== "skill" && item.kind !== "tool") {
    throw new TypeError("Unknown usage item kind");
  }
  if (typeof item.name !== "string" || item.name.length === 0) {
    throw new TypeError("Usage item name must be a non-empty string");
  }
  if (item.kind === "tool") {
    if (typeof item.serverId !== "string" || item.serverId.length === 0) {
      throw new TypeError("Tool usage item must include a non-empty serverId");
    }
  }
  nonNegativeFinite("item tokens", item.tokens);
  if (item.residentTokens !== undefined) {
    nonNegativeFinite("residentTokens", item.residentTokens);
  }
}

function hasContextDelta(state: UsageContextState, usage: Usage): boolean {
  const seenIds = new Set<string>();
  const prevContextById = new Map(
    state.context.items.map((item) => [item.id, item]),
  );
  const prevItemById = new Map(state.items.map((item) => [item.id, item]));
  let delta = false;

  for (const item of usage.items) {
    validateUsageItem(item);
    const id = usageItemId(item);
    if (seenIds.has(id)) {
      throw new Error(`Duplicate usage item id: ${id}`);
    }
    seenIds.add(id);

    const prevContext = prevContextById.get(id);
    const prevItem = prevItemById.get(id);
    const inCtx = isItemInContext(item);

    if (!prevContext) {
      if (
        inCtx ||
        (item.resident && item.residentTokens !== undefined && !prevItem)
      ) {
        delta = true;
      }
      continue;
    }

    if (!inCtx) {
      delta = true;
      continue;
    }

    const definitionDisplayed =
      prevContext.kind === "tool" &&
      prevContext.definitionInContext === false &&
      item.definitionInContext !== false;
    const sizeExpanded = item.tokens > prevContext.tokens;
    const sizeShrank = item.tokens < prevContext.tokens;
    const unloaded = (prevItem?.loaded ?? true) && !item.loaded;
    const reloaded = prevItem !== undefined && !prevItem.loaded && item.loaded;

    if (
      definitionDisplayed ||
      sizeExpanded ||
      sizeShrank ||
      unloaded ||
      reloaded
    ) {
      delta = true;
    }
  }

  return delta;
}

function buildObservation(
  state: UsageContextState,
  phase: ContextPhase,
  report: ContextReport | null,
  measured: boolean,
): AdapterContextObservation {
  const score = getScoreInput(state);
  const usageEstimate =
    score.usageBasis === "estimated" ||
    state.items.some(
      (item) => item.estimated && (item.inContext || item.resident),
    );
  const capacityEstimate = score.contextEstimate;

  return Object.freeze({
    state,
    phase,
    report: report === null ? null : Object.freeze({ ...report }),
    measured,
    score,
    estimates: Object.freeze({
      usageBasis: score.usageBasis,
      usageEstimate,
      capacityBasis: score.contextBasis,
      capacityEstimate,
      anyEstimate: score.estimate,
    }),
  });
}

/**
 * Reads context capacity from the adapter at session start and initializes
 * usage context state using the total window when available or the supplied
 * user setting as an estimate.
 */
export async function startAdapterUsageContext(
  options: StartAdapterUsageContextOptions,
): Promise<AdapterContextObservation> {
  const userSetting = normalizeUserSetting(options.userSetting);
  const report = await readContext(options.adapter);
  const state = startUsageContext({ report, userSetting });
  return buildObservation(state, "start", report, true);
}

/**
 * Applies a supplied item observation to usage context state. Only reads a
 * fresh context measurement from the adapter when an item loads, unloads,
 * reloads, expands, or changes size; ordinary chat rounds reuse the existing state.
 */
export async function observeAdapterUsageContext(
  options: ObserveAdapterUsageContextOptions,
): Promise<AdapterContextObservation> {
  const phase = validatePhase(options.phase);
  const userSetting = normalizeUserSetting(
    options.userSetting === undefined &&
      options.state.context.available.basis === "user-setting"
      ? options.state.context.available.tokens
      : options.userSetting,
  );
  const usage = resolveUsage(options.observation);

  if (!hasContextDelta(options.state, usage)) {
    const appliedState = applyUsageContext(options.state, usage);
    const nextState =
      (appliedState.contextBasis === "user-setting" ||
        appliedState.contextBasis === "unknown") &&
      userSetting !== appliedState.context.available.tokens
        ? updateUsageContextSetting(appliedState, userSetting)
        : appliedState;
    return buildObservation(nextState, phase, null, false);
  }

  const report = await readContext(options.adapter);
  const nextState = applyUsageContext(options.state, usage, {
    phase,
    report,
    userSetting,
  });
  return buildObservation(nextState, phase, report, true);
}
