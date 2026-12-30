import type { ContextSizeStore } from "../../core/src/context-size-setting.ts";
import {
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import type { PickerHandlers } from "./picker-server.ts";
import {
  PICKER_SCRIPT,
  PICKER_STYLE,
  actionForm,
  el,
  renderPage,
  renderUpdate,
  type ActionValues,
  type PickerUpdate,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

export const SAVE_CONTEXT_SIZE_ACTION = "save-context-size";
export const SKIP_CONTEXT_SIZE_ACTION = "skip-context-size";
export const EDIT_CONTEXT_SIZE_ACTION = "edit-context-size";

export type ContextQuestionActionLoop = {
  handlers: PickerHandlers;
  open(request: ContextPromptRequest): Promise<ContextPromptState>;
  edit(request?: ContextPromptRequest): Promise<ContextPromptState>;
  view(): PickerView;
  page(): Promise<string>;
  state(): ContextPromptState;
};

function singleValue(values: ActionValues, name: string): string | undefined {
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function sourceLabel(estimate: boolean): string {
  return estimate
    ? "Estimate (not reported by the agent)"
    : "Reported by the agent";
}

function savedLabel(state: ContextPromptState): string {
  if (state.saved.state === "set") {
    return state.report.totalWindow === null
      ? `${state.saved.tokens} tokens (estimate)`
      : `${state.saved.tokens} tokens (estimate fallback)`;
  }
  return state.saved.state === "skipped" ? "Skipped" : "Not set";
}

function buildContextSection(state: ContextPromptState): ViewElement {
  return el(
    "section",
    { "aria-label": "Context summary" },
    el(
      "dl",
      {},
      el("dt", {}, "Agent"),
      el("dd", {}, state.key.agent),
      el("dt", {}, "Model"),
      el("dd", {}, state.key.model),
      el("dt", {}, "Free space"),
      el("dd", {}, state.freeSpaceLabel),
      el("dt", {}, "Source"),
      el("dd", {}, sourceLabel(state.estimate)),
      el("dt", {}, "Saved context size"),
      el("dd", {}, savedLabel(state)),
    ),
  );
}

function buildView(
  state: ContextPromptState,
  problemOverride?: string,
): PickerView {
  const problem = problemOverride ?? state.problem;
  const summarySection = buildContextSection(state);

  if (state.view !== null) {
    return {
      title: state.view.title,
      body: [
        summarySection,
        ...(problemOverride === undefined
          ? []
          : [el("p", { class: "error" }, problemOverride)]),
        ...state.view.body,
      ],
      announcement: problem ?? state.view.announcement,
    };
  }

  return {
    title: "Context size",
    body: [
      summarySection,
      ...(problem === null ? [] : [el("p", { class: "error" }, problem)]),
      actionForm(
        EDIT_CONTEXT_SIZE_ACTION,
        { agent: state.key.agent, model: state.key.model },
        el("button", { type: "submit" }, "Edit context size"),
      ),
    ],
    announcement: problem,
  };
}

function normalizeActionValues(
  values: ActionValues,
  expectedAction: string,
): ActionValues {
  if (!Object.hasOwn(values, "action")) {
    return { ...values, action: [expectedAction] };
  }
  const supplied = singleValue(values, "action");
  if (supplied !== expectedAction) {
    return { ...values, action: ["__invalid-action__"] };
  }
  return values;
}

export function createContextQuestionActionLoop(
  store: ContextSizeStore,
  initialRequest?: ContextPromptRequest,
): ContextQuestionActionLoop {
  const flow = createContextPromptFlow(store);
  let currentState: ContextPromptState | undefined;
  let queue: Promise<void> = Promise.resolve();

  function runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation, operation);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async function ensureState(): Promise<ContextPromptState> {
    if (currentState !== undefined) return currentState;
    if (initialRequest !== undefined) {
      currentState = await flow.open(initialRequest);
      return currentState;
    }
    throw new Error("Context question action loop must be opened first");
  }

  async function handleFlowAction(
    expectedAction: string,
    values: ActionValues,
  ): Promise<PickerUpdate> {
    return runExclusive(async () => {
      await ensureState();
      const next = await flow.handle(
        normalizeActionValues(values, expectedAction),
      );
      currentState = next;
      return renderUpdate(buildView(next));
    });
  }

  async function handleEditAction(values: ActionValues): Promise<PickerUpdate> {
    return runExclusive(async () => {
      const current = await ensureState();
      const suppliedAction = singleValue(values, "action");
      if (
        Object.hasOwn(values, "action") &&
        suppliedAction !== EDIT_CONTEXT_SIZE_ACTION
      ) {
        return renderUpdate(buildView(current, "Unknown context size action."));
      }
      const agent = singleValue(values, "agent");
      const model = singleValue(values, "model");
      if (agent !== current.key.agent || model !== current.key.model) {
        return renderUpdate(
          buildView(
            current,
            "This edit request does not match the displayed agent and model.",
          ),
        );
      }
      const next = await flow.edit();
      currentState = next;
      return renderUpdate(buildView(next));
    });
  }

  async function renderCurrentPage(): Promise<string> {
    return runExclusive(async () => renderPage(buildView(await ensureState())));
  }

  const handlers: PickerHandlers = {
    page: renderCurrentPage,
    script: PICKER_SCRIPT,
    style: PICKER_STYLE,
    actions: {
      [SAVE_CONTEXT_SIZE_ACTION]: (values) =>
        handleFlowAction(SAVE_CONTEXT_SIZE_ACTION, values),
      [SKIP_CONTEXT_SIZE_ACTION]: (values) =>
        handleFlowAction(SKIP_CONTEXT_SIZE_ACTION, values),
      [EDIT_CONTEXT_SIZE_ACTION]: handleEditAction,
    },
  };

  return {
    handlers,
    open(request: ContextPromptRequest): Promise<ContextPromptState> {
      return runExclusive(async () => {
        const next = await flow.open(request);
        currentState = next;
        return next;
      });
    },
    edit(request?: ContextPromptRequest): Promise<ContextPromptState> {
      return runExclusive(async () => {
        const next = await flow.edit(request);
        currentState = next;
        return next;
      });
    },
    view(): PickerView {
      if (currentState === undefined) {
        throw new Error("Context question action loop must be opened first");
      }
      return buildView(currentState);
    },
    page: renderCurrentPage,
    state(): ContextPromptState {
      if (currentState === undefined) {
        throw new Error("Context question action loop must be opened first");
      }
      return currentState;
    },
  };
}
