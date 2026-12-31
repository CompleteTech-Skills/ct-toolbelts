import type {
  ContextPromptFlow,
  ContextPromptState,
} from "./context-prompt-flow.ts";

export type ContextAnswerLostReport = {
  readonly message: string;
  readonly edit: () => Promise<ContextPromptState>;
};

export type ContextAnswerLostReporter = {
  update(state: ContextPromptState): ContextAnswerLostReport | null;
};

function sameKey(a: ContextPromptState, b: ContextPromptState): boolean {
  return a.key.agent === b.key.agent && a.key.model === b.key.model;
}

function hasReport(state: ContextPromptState): boolean {
  return state.report.totalWindow !== null || state.report.freeSpace !== null;
}

function transitionMessage(state: ContextPromptState): string {
  if (state.saved.state === "set") {
    return `The model stopped reporting context size. Using your saved estimate of ${state.saved.tokens} tokens.`;
  }
  if (state.saved.state === "skipped") {
    return "The model stopped reporting context size. You chose not to save a size, so capacity is unknown.";
  }
  return "The model stopped reporting context size, and no saved answer is available. Capacity is unknown.";
}

export function createContextAnswerLostReport(
  flow: Pick<ContextPromptFlow, "edit">,
): ContextAnswerLostReporter {
  let previous: ContextPromptState | undefined;
  let message: string | null = null;

  return {
    update(state) {
      const switched = previous !== undefined && !sameKey(previous, state);
      if (switched) message = null;

      if (hasReport(state)) {
        message = null;
      } else if (
        !switched &&
        previous !== undefined &&
        sameKey(previous, state) &&
        (hasReport(previous) || message !== null)
      ) {
        message = transitionMessage(state);
      }

      previous = state;
      if (message === null) return null;
      return Object.freeze({ message, edit: () => flow.edit() });
    },
  };
}
