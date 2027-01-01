import {
  freeSpaceText,
  type ContextKey,
} from "../../core/src/context-size-setting.ts";
import type { LoadScoreInput } from "../../core/src/load-score.ts";
import {
  getScoreInput,
  updateUsageContextSetting,
  type ScoreInputReport,
  type UsageContextState,
} from "../../core/src/usage-context-bridge.ts";
import type {
  ContextPromptFlow,
  ContextPromptState,
} from "./context-prompt-flow.ts";
import type { ActionValues } from "./picker-view.ts";

export type ApplyContextPromptEditOptions = {
  readonly key: ContextKey;
  readonly prompt: ContextPromptState;
  readonly state: UsageContextState;
};

export type HandleContextPromptEditOptions = {
  readonly flow: ContextPromptFlow;
  readonly key: ContextKey;
  readonly state: UsageContextState;
  readonly values: ActionValues;
};

export type ContextEditPropagationResult = {
  readonly prompt: ContextPromptState;
  readonly state: UsageContextState;
  readonly applied: boolean;
  readonly problem: string | null;
  readonly scoreInput: LoadScoreInput;
  readonly score: ScoreInputReport;
  readonly estimate: boolean;
  readonly freeSpaceLabel: string;
};

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return (
    typeof a?.agent === "string" &&
    a.agent.length > 0 &&
    typeof a?.model === "string" &&
    a.model.length > 0 &&
    typeof b?.agent === "string" &&
    b.agent.length > 0 &&
    typeof b?.model === "string" &&
    b.model.length > 0 &&
    a.agent === b.agent &&
    a.model === b.model
  );
}

function hasReportedCapacity(
  prompt: ContextPromptState,
  state: UsageContextState,
): boolean {
  return (
    state.contextBasis === "total-window" ||
    state.contextBasis === "free-space" ||
    prompt.report.totalWindow !== null ||
    prompt.report.freeSpace !== null
  );
}

function displayFreeSpace(state: UsageContextState): {
  label: string;
  estimate: boolean;
} {
  if (state.context.measurement !== undefined) {
    return {
      label: freeSpaceText(
        state.context.measurement.freeSpace,
        state.contextEstimate,
      ),
      estimate: state.contextEstimate,
    };
  }
  const total = state.context.available.tokens;
  if (total === null) {
    return {
      label: freeSpaceText(null, state.contextEstimate),
      estimate: state.contextEstimate,
    };
  }
  const countedTokens = state.context.items.reduce(
    (sum, item) =>
      sum +
      (item.kind !== "tool" || item.definitionInContext !== false
        ? item.tokens
        : 0),
    0,
  );
  const remaining = total - countedTokens;
  const freeSpaceTokens =
    Number.isFinite(remaining) && remaining >= 0 ? remaining : null;
  const estimate = state.contextEstimate || countedTokens > 0;
  return {
    label: freeSpaceText(freeSpaceTokens, estimate),
    estimate,
  };
}

function buildResult(
  prompt: ContextPromptState,
  state: UsageContextState,
  applied: boolean,
  problem: string | null,
): ContextEditPropagationResult {
  const score = getScoreInput(state);
  const freeSpace = displayFreeSpace(state);
  return Object.freeze({
    prompt,
    state,
    applied,
    problem,
    scoreInput: score.input,
    score,
    estimate: score.estimate || freeSpace.estimate,
    freeSpaceLabel: freeSpace.label,
  });
}

/**
 * Propagates a completed context-size edit from `createContextPromptFlow` to an
 * existing `UsageContextState` via `updateUsageContextSetting`.
 *
 * Refuses to apply changes when the agent and model do not match exactly, when
 * the prompt is cancelled, invalid or still open, or when reported capacity takes
 * precedence over fallback user settings. Existing item observations and
 * measurement-time resident costs are preserved.
 */
export function applyContextPromptEdit(
  options: ApplyContextPromptEditOptions,
): ContextEditPropagationResult {
  const { key, prompt, state } = options;

  if (!sameKey(key, prompt.key)) {
    return buildResult(
      prompt,
      state,
      false,
      "This answer does not match the active agent and model.",
    );
  }

  if (prompt.problem !== null) {
    return buildResult(prompt, state, false, prompt.problem);
  }

  if (prompt.cancelled || prompt.view !== null) {
    return buildResult(prompt, state, false, null);
  }

  if (hasReportedCapacity(prompt, state)) {
    return buildResult(prompt, state, false, null);
  }

  if (prompt.saved.state === "unasked") {
    return buildResult(prompt, state, false, null);
  }

  const desiredUserSetting =
    prompt.saved.state === "set" ? prompt.saved.tokens : null;

  if (desiredUserSetting === null && state.contextBasis === "unknown") {
    return buildResult(prompt, state, false, null);
  }

  if (
    desiredUserSetting !== null &&
    state.contextBasis === "user-setting" &&
    state.context.available.tokens === desiredUserSetting
  ) {
    return buildResult(prompt, state, false, null);
  }

  const nextState = updateUsageContextSetting(state, desiredUserSetting);
  return buildResult(prompt, nextState, true, null);
}

/**
 * Submits `values` to `flow.handle` and propagates the completed edit to `state`
 * only when the exact agent and model match and the store update succeeded.
 */
export async function handleContextPromptEdit(
  options: HandleContextPromptEditOptions,
): Promise<ContextEditPropagationResult> {
  const { flow, values, state } = options;
  const key: ContextKey = {
    agent: options.key.agent,
    model: options.key.model,
  };
  const prompt = await flow.handle(values);
  return applyContextPromptEdit({
    key,
    prompt,
    state,
  });
}
