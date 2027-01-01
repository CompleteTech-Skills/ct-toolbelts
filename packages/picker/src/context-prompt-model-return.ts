import type {
  ContextKey,
  ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import { actionForm, el, type ActionValues } from "./picker-view.ts";
import { contextSizeView } from "./context-size-view.ts";
import {
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";

export type InterruptedContextQuestion = {
  key: ContextKey;
  draft: string;
};

export type ContextPromptModelReturnState = ContextPromptState & {
  currentPair: ContextKey;
  draft: string;
  interrupted: readonly InterruptedContextQuestion[];
};

export type ContextPromptModelReturn = {
  open(request: ContextPromptRequest): Promise<ContextPromptModelReturnState>;
  returnTo(
    key: ContextKey,
    latestRequest?: ContextPromptRequest,
  ): Promise<ContextPromptModelReturnState>;
  setDraft(text: string): ContextPromptModelReturnState;
  handle(values: ActionValues): Promise<ContextPromptModelReturnState>;
};

type WaitingQuestion = { request: ContextPromptRequest; draft: string };

function pairId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function copyRequest(request: ContextPromptRequest): ContextPromptRequest {
  return {
    ...request,
    key: { agent: request.key.agent, model: request.key.model },
    report: {
      totalWindow: request.report.totalWindow,
      freeSpace: request.report.freeSpace,
    },
  };
}

export function createContextPromptModelReturn(
  store: ContextSizeStore,
): ContextPromptModelReturn {
  const flow = createContextPromptFlow(store);
  const waiting = new Map<string, WaitingQuestion>();
  let currentRequest: ContextPromptRequest | undefined;
  let currentDraft = "";
  let currentState: ContextPromptState | undefined;

  function stateWithNavigation(
    state: ContextPromptState,
    draft = currentDraft,
  ): ContextPromptModelReturnState {
    const currentPair = { ...state.key };
    const interrupted = [...waiting.values()]
      .filter(({ request }) => pairId(request.key) !== pairId(currentPair))
      .map(({ request, draft }) => ({ key: { ...request.key }, draft }));
    let view = state.view;
    if (view !== null) {
      view = contextSizeView(
        state.key,
        state.saved,
        state.problem ?? undefined,
        view.attempted,
        draft,
        view.editId,
      );
      const returnForms = interrupted.map(({ key }) =>
        actionForm(
          "return-context-question",
          { agent: key.agent, model: key.model },
          el(
            "button",
            { type: "submit" },
            `Return to ${key.agent} / ${key.model}`,
          ),
        ),
      );
      view = {
        ...view,
        body: [
          el("p", {}, `Current: ${currentPair.agent} / ${currentPair.model}`),
          ...returnForms,
          ...view.body,
        ],
      };
    } else if (interrupted.length > 0) {
      view = {
        title: "Context questions",
        announcement: null,
        body: [
          el("p", {}, `Current: ${currentPair.agent} / ${currentPair.model}`),
          ...interrupted.map(({ key }) =>
            actionForm(
              "return-context-question",
              { agent: key.agent, model: key.model },
              el(
                "button",
                { type: "submit" },
                `Return to ${key.agent} / ${key.model}`,
              ),
            ),
          ),
        ],
      };
    }
    return {
      ...state,
      view,
      currentPair,
      draft,
      interrupted,
    };
  }

  async function activate(
    request: ContextPromptRequest,
    draft: string,
  ): Promise<ContextPromptModelReturnState> {
    currentRequest = copyRequest(request);
    currentDraft = draft;
    currentState = await flow.open(currentRequest);
    if (!currentState.shouldPrompt) currentDraft = "";
    return stateWithNavigation(currentState);
  }

  function requireCurrent(): ContextPromptRequest {
    if (currentRequest === undefined || currentState === undefined) {
      throw new Error("Context prompt flow must be opened before handling");
    }
    return currentRequest;
  }

  async function returnTo(
    key: ContextKey,
    latestRequest?: ContextPromptRequest,
  ): Promise<ContextPromptModelReturnState> {
    const id = pairId(key);
    const interrupted = waiting.get(id);
    if (interrupted === undefined) {
      throw new Error(
        "No interrupted context question exists for this agent and model",
      );
    }
    if (
      latestRequest !== undefined &&
      (latestRequest.key.agent !== key.agent ||
        latestRequest.key.model !== key.model)
    ) {
      throw new Error(
        "Latest request does not match the interrupted agent and model",
      );
    }
    if (currentRequest !== undefined && currentState?.shouldPrompt) {
      waiting.set(pairId(currentRequest.key), {
        request: currentRequest,
        draft: currentDraft,
      });
    }
    waiting.delete(id);
    return activate(latestRequest ?? interrupted.request, interrupted.draft);
  }

  return {
    async open(request) {
      const next = copyRequest(request);
      const nextId = pairId(next.key);
      const wasCurrent =
        currentRequest !== undefined && pairId(currentRequest.key) === nextId;
      const activeDraft = wasCurrent ? currentDraft : undefined;
      if (currentRequest !== undefined && currentState?.shouldPrompt) {
        const activeId = pairId(currentRequest.key);
        if (activeId !== nextId) {
          waiting.set(activeId, {
            request: currentRequest,
            draft: currentDraft,
          });
        }
      }
      const existing = waiting.get(nextId);
      waiting.delete(nextId);
      return activate(next, activeDraft ?? existing?.draft ?? "");
    },

    returnTo,

    setDraft(text) {
      requireCurrent();
      currentDraft = text;
      return stateWithNavigation(currentState as ContextPromptState);
    },

    async handle(values) {
      const request = requireCurrent();
      const action = values.action;
      if (action?.length === 1 && action[0] === "return-context-question") {
        const agent = values.agent?.length === 1 ? values.agent[0] : undefined;
        const model = values.model?.length === 1 ? values.model[0] : undefined;
        return returnTo({ agent: agent ?? "", model: model ?? "" });
      }
      const tokens = values.tokens;
      if (tokens?.length === 1) currentDraft = tokens[0] ?? "";
      const submittedDraft = currentDraft;
      const result = await flow.handle(values);
      const answered = !result.shouldPrompt && result.problem === null;
      if (request !== currentRequest) {
        // A later activation owns the live draft, even if it reopened the same pair.
        const id = pairId(request.key);
        if (answered && waiting.get(id)?.request === request)
          waiting.delete(id);
        return stateWithNavigation(result, answered ? "" : submittedDraft);
      }
      currentState = result;
      if (answered) currentDraft = "";
      return stateWithNavigation(result);
    },
  };
}
