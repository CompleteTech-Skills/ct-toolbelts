import {
  changeContext,
  startContext,
  toLoadScoreInput,
  type ContextChange,
  type ContextReport,
  type ContextState,
  type Measured,
} from "../../core/src/available-context.ts";
import {
  chooseContextSize,
  freeSpaceText,
  shouldAskContextSize,
  type ContextKey,
  type ContextSizeAnswer,
  type ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import type { LoadScoreInput } from "../../core/src/load-score.ts";
import {
  contextSizeView,
  readContextSize,
  type ContextSizeDraft,
  type ContextSizeView,
} from "./context-size-view.ts";
import type { ActionValues } from "./picker-view.ts";

function saveError(attempted?: string): string {
  const check =
    attempted === undefined
      ? "the current setting"
      : `whether ${attempted} tokens were saved`;
  return `Could not save context size reliably. Reopen the editor to check ${check}.`;
}

export type ContextPromptRequest = {
  key: ContextKey;
  report: ContextReport;
  personPresent: boolean;
  phase?: Measured["phase"];
  previousContext?: ContextState;
  change?: ContextChange;
};

export type ContextPromptState = {
  key: ContextKey;
  report: ContextReport;
  saved: ContextSizeAnswer;
  chosen: { tokens: number; estimate: boolean } | null;
  userSetting: number | null;
  shouldPrompt: boolean;
  context: ContextState;
  scoreInput: LoadScoreInput;
  estimate: boolean;
  freeSpaceLabel: string;
  view: ContextSizeView | null;
  problem: string | null;
  /** On Cancel, the saved answer reflects the editor's last read. */
  cancelled?: true;
};

export type ContextPromptFlow = {
  open(request: ContextPromptRequest): Promise<ContextPromptState>;
  edit(request?: ContextPromptRequest): Promise<ContextPromptState>;
  /** Dismiss the preview without submitting an answer, including the first question. */
  dismiss(latestRequest?: ContextPromptRequest): ContextPromptState;
  handle(
    values: ActionValues,
    cancelRequest?: ContextPromptRequest,
  ): Promise<ContextPromptState>;
};

function copyKey(key: ContextKey): ContextKey {
  return { agent: key.agent, model: key.model };
}

function copyReport(report: ContextReport): ContextReport {
  return { totalWindow: report.totalWindow, freeSpace: report.freeSpace };
}

function copyContextItem(item: ContextState["items"][number]) {
  return { ...item };
}

function copyContext(context: ContextState): ContextState {
  return {
    available: { ...context.available },
    items: context.items.map(copyContextItem),
    ...(context.measurement === undefined
      ? {}
      : {
          measurement: {
            freeSpace: context.measurement.freeSpace,
            residentItems: context.measurement.residentItems.map((item) => ({
              ...item,
            })),
          },
        }),
  };
}

function copyChange(change: ContextChange): ContextChange {
  return change.type === "unload"
    ? {
        type: "unload",
        ids: [...change.ids],
        ...(change.removedIds === undefined
          ? {}
          : { removedIds: [...change.removedIds] }),
      }
    : { type: change.type, items: change.items.map(copyContextItem) };
}

function copyRequest(request: ContextPromptRequest): ContextPromptRequest {
  return {
    ...request,
    key: copyKey(request.key),
    report: copyReport(request.report),
    ...(request.previousContext === undefined
      ? {}
      : { previousContext: copyContext(request.previousContext) }),
    ...(request.change === undefined
      ? {}
      : { change: copyChange(request.change) }),
  };
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? { state: "set", tokens: answer.tokens }
    : { state: answer.state };
}

function singleValue(values: ActionValues, name: string): string | undefined {
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

export function contextSizeAction(values: ActionValues): string | undefined {
  return singleValue(values, "action");
}

function buildContext(
  request: ContextPromptRequest,
  userSetting: number | null,
): ContextState {
  const report = copyReport(request.report);
  if (request.phase === "mid-session") {
    return changeContext(
      request.previousContext ?? startContext({ report, userSetting }),
      request.change ?? { type: "load", items: [] },
      { phase: "mid-session", report, userSetting },
    );
  }
  return startContext({ report, userSetting });
}

function canCancelEdit(editing: boolean, saved: ContextSizeAnswer): boolean {
  return editing && saved.state !== "unasked";
}

function buildState(
  request: ContextPromptRequest,
  saved: ContextSizeAnswer,
  editing: boolean,
  problem: string | null,
  draft?: ContextSizeDraft,
): ContextPromptState {
  const key = copyKey(request.key);
  const report = copyReport(request.report);
  const answer = copyAnswer(saved);
  const userSetting = answer.state === "set" ? answer.tokens : null;
  const chosen = chooseContextSize(report.totalWindow, answer);
  const shouldPrompt = shouldAskContextSize(
    report.totalWindow,
    answer,
    request.personPresent,
  );
  const context = buildContext(request, userSetting);
  const estimate = context.available.estimate;
  let freeSpaceTokens =
    context.measurement?.freeSpace ?? context.available.tokens;
  if (
    context.measurement === undefined &&
    estimate &&
    request.phase === "mid-session" &&
    freeSpaceTokens !== null
  ) {
    const countedTokens = context.items.reduce(
      (sum, item) =>
        sum +
        (item.kind !== "tool" || item.definitionInContext !== false
          ? item.tokens
          : 0),
      0,
    );
    const remaining = freeSpaceTokens - countedTokens;
    freeSpaceTokens =
      Number.isFinite(remaining) && remaining >= 0 ? remaining : null;
  }
  const freeSpaceLabel = freeSpaceText(freeSpaceTokens, estimate);
  const showView = editing || shouldPrompt;
  const view = showView
    ? contextSizeView(
        key,
        answer,
        problem ?? undefined,
        draft,
        undefined,
        canCancelEdit(editing, answer),
      )
    : null;

  return {
    key,
    report,
    saved: answer,
    chosen,
    userSetting,
    shouldPrompt,
    context,
    scoreInput: toLoadScoreInput(context),
    estimate,
    freeSpaceLabel,
    view,
    problem,
  };
}

export function createContextPromptFlow(
  store: ContextSizeStore,
): ContextPromptFlow {
  let currentRequest: ContextPromptRequest | undefined;
  let currentSaved: ContextSizeAnswer | undefined;
  let editing = false;
  let promptId = 0;
  let activeId = 0;

  function requireCurrent(): {
    request: ContextPromptRequest;
    saved: ContextSizeAnswer;
  } {
    if (currentRequest === undefined || currentSaved === undefined) {
      throw new Error("Context prompt flow must be opened before handling");
    }
    return { request: currentRequest, saved: currentSaved };
  }

  function dismiss(latestRequest?: ContextPromptRequest): ContextPromptState {
    const { request, saved } = requireCurrent();
    if (
      latestRequest &&
      (latestRequest.key.agent !== request.key.agent ||
        latestRequest.key.model !== request.key.model)
    ) {
      return buildState(
        request,
        saved,
        editing,
        "This answer does not match the displayed agent and model.",
      );
    }
    const cancelled = canCancelEdit(editing, saved);
    currentRequest = latestRequest ? copyRequest(latestRequest) : request;
    editing = false;
    const state = buildState(currentRequest, saved, false, null);
    return cancelled ? { ...state, cancelled: true } : state;
  }

  return {
    dismiss,

    async open(request: ContextPromptRequest): Promise<ContextPromptState> {
      const thisPromptId = ++promptId;
      const nextRequest = copyRequest(request);
      const saved = await store.get(nextRequest.key);
      if (promptId === thisPromptId) {
        activeId = thisPromptId;
        currentRequest = nextRequest;
        currentSaved = saved;
        editing = false;
      }
      return buildState(nextRequest, saved, false, null);
    },

    async edit(request?: ContextPromptRequest): Promise<ContextPromptState> {
      const source = request === undefined ? requireCurrent().request : request;
      const thisPromptId = ++promptId;
      const nextRequest = copyRequest(source);
      const saved = await store.get(nextRequest.key);
      if (promptId === thisPromptId) {
        activeId = thisPromptId;
        currentRequest = nextRequest;
        currentSaved = saved;
        editing = true;
      }
      return buildState(nextRequest, saved, true, null);
    },

    async handle(values, cancelRequest) {
      const { request, saved } = requireCurrent();
      const owner = activeId;
      const wasEditing = editing;
      const displayed =
        wasEditing ||
        shouldAskContextSize(
          request.report.totalWindow,
          saved,
          request.personPresent,
        );

      if (!displayed) {
        return buildState(
          request,
          saved,
          false,
          "No context size prompt is open for this agent and model.",
        );
      }

      function showProblem(message: string, draft?: ContextSizeDraft) {
        return buildState(request, saved, wasEditing, message, draft);
      }

      const action = contextSizeAction(values);
      const cancel =
        action === "cancel-context-size" && canCancelEdit(wasEditing, saved);
      if (
        action !== "save-context-size" &&
        action !== "skip-context-size" &&
        !cancel
      ) {
        return showProblem("Unknown context size action.");
      }

      const agent = singleValue(values, "agent");
      const model = singleValue(values, "model");
      if (agent !== request.key.agent || model !== request.key.model) {
        return showProblem(
          "This answer does not match the displayed agent and model.",
        );
      }

      if (cancel) return dismiss(cancelRequest);

      if (action === "skip-context-size") {
        try {
          await store.skip(request.key);
        } catch {
          return showProblem(saveError());
        }
        const nextSaved: ContextSizeAnswer = { state: "skipped" };
        if (activeId === owner) {
          currentSaved = nextSaved;
          editing = false;
        }
        return buildState(request, nextSaved, false, null);
      }

      const attempted = singleValue(values, "tokens") ?? "";
      const checked = readContextSize({ tokens: [attempted] });
      if (!checked.ok) {
        return showProblem(checked.message, {
          value: attempted,
          status: "unsaved",
        });
      }

      try {
        await store.set(request.key, checked.tokens);
      } catch {
        return showProblem(saveError(attempted), {
          value: attempted,
          status: "save unconfirmed",
        });
      }
      const nextSaved: ContextSizeAnswer = {
        state: "set",
        tokens: checked.tokens,
      };
      if (activeId === owner) {
        currentSaved = nextSaved;
        editing = false;
      }
      return buildState(request, nextSaved, false, null);
    },
  };
}
