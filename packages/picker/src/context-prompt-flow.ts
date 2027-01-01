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
};

export type ContextPromptFlow = {
  open(request: ContextPromptRequest): Promise<ContextPromptState>;
  edit(
    request?: ContextPromptRequest,
    options?: { preserveFirstAnswer?: boolean },
  ): Promise<ContextPromptState>;
  handle(values: ActionValues): Promise<ContextPromptState>;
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
    ? contextSizeView(key, answer, problem ?? undefined, draft)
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
  let preserveFirstAnswer = false;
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

  return {
    async open(request: ContextPromptRequest): Promise<ContextPromptState> {
      const thisPromptId = ++promptId;
      const nextRequest = copyRequest(request);
      const saved = await store.get(nextRequest.key);
      if (promptId === thisPromptId) {
        activeId = thisPromptId;
        currentRequest = nextRequest;
        currentSaved = saved;
        editing = false;
        preserveFirstAnswer = false;
      }
      return buildState(nextRequest, saved, false, null);
    },

    async edit(
      request?: ContextPromptRequest,
      options?: { preserveFirstAnswer?: boolean },
    ): Promise<ContextPromptState> {
      const source = request === undefined ? requireCurrent().request : request;
      const thisPromptId = ++promptId;
      const nextRequest = copyRequest(source);
      const saved = await store.get(nextRequest.key);
      if (promptId === thisPromptId) {
        activeId = thisPromptId;
        currentRequest = nextRequest;
        currentSaved = saved;
        editing = true;
        preserveFirstAnswer = options?.preserveFirstAnswer === true;
      }
      return buildState(nextRequest, saved, true, null);
    },

    async handle(values: ActionValues): Promise<ContextPromptState> {
      const { request, saved } = requireCurrent();
      const owner = activeId;
      const firstQuestion = preserveFirstAnswer || saved.state === "unasked";
      const displayed =
        editing ||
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

      const action = singleValue(values, "action");
      if (action !== "save-context-size" && action !== "skip-context-size") {
        return buildState(request, saved, true, "Unknown context size action.");
      }

      const agent = singleValue(values, "agent");
      const model = singleValue(values, "model");
      if (agent !== request.key.agent || model !== request.key.model) {
        return buildState(
          request,
          saved,
          true,
          "This answer does not match the displayed agent and model.",
        );
      }

      if (action === "skip-context-size") {
        try {
          if (firstQuestion) {
            const applied = await store.skipIfUnasked(request.key);
            if (!applied) {
              const latest = await store.get(request.key);
              if (activeId === owner) {
                currentSaved = latest;
                editing = false;
                preserveFirstAnswer = false;
              }
              const message =
                latest.state === "set"
                  ? `Already saved as ${latest.tokens} tokens; your skip was not applied.`
                  : "This answer changed elsewhere; your skip was not applied.";
              return buildState(request, latest, true, message);
            }
          } else {
            await store.skip(request.key);
          }
        } catch {
          return buildState(request, saved, true, saveError());
        }
        const nextSaved: ContextSizeAnswer = { state: "skipped" };
        if (activeId === owner) {
          currentSaved = nextSaved;
          editing = false;
          preserveFirstAnswer = false;
        }
        return buildState(request, nextSaved, false, null);
      }

      const attempted = singleValue(values, "tokens") ?? "";
      const checked = readContextSize({ tokens: [attempted] });
      if (!checked.ok) {
        return buildState(request, saved, true, checked.message, {
          value: attempted,
          status: "unsaved",
        });
      }

      try {
        if (firstQuestion) {
          const applied = await store.setIfUnasked(request.key, checked.tokens);
          if (!applied) {
            const latest = await store.get(request.key);
            if (activeId === owner) {
              currentSaved = latest;
              editing = false;
              preserveFirstAnswer = false;
            }
            const message =
              latest.state === "set"
                ? `Already saved as ${latest.tokens} tokens; ${checked.tokens} tokens was not saved.`
                : `This answer was skipped elsewhere; ${checked.tokens} tokens was not saved.`;
            return buildState(request, latest, true, message, {
              value: attempted,
              status: "unsaved",
            });
          }
        } else {
          await store.set(request.key, checked.tokens);
        }
      } catch {
        return buildState(request, saved, true, saveError(attempted), {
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
        preserveFirstAnswer = false;
      }
      return buildState(request, nextSaved, false, null);
    },
  };
}
