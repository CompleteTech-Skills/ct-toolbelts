import { randomUUID } from "node:crypto";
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
  /** Check the displayed form before a preview starts an asynchronous refresh. */
  validate(values: ActionValues): ContextPromptState | null;
  handle(
    values: ActionValues,
    latestRequest?: ContextPromptRequest,
    refreshedAnswer?: ContextSizeAnswer,
  ): Promise<ContextPromptState>;
};

function copyKey(key: ContextKey): ContextKey {
  return { agent: key.agent, model: key.model };
}

const wrongPair = "This answer does not match the displayed agent and model.";
const saving = "The context size is already being saved.";

function matchesKey(key: ContextKey, other: Partial<ContextKey>): boolean {
  return key.agent === other.agent && key.model === other.model;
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

export function copyContextPromptRequest(
  request: ContextPromptRequest,
): ContextPromptRequest {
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

type Prompt = {
  request: ContextPromptRequest;
  saved: ContextSizeAnswer;
  editId?: string;
  draft?: ContextSizeDraft;
  writing: boolean;
};

function buildState(
  { request, saved, editId, draft }: Prompt,
  problem: string | null = null,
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
  const showView = editId !== undefined || shouldPrompt;
  const view = showView
    ? contextSizeView(
        key,
        answer,
        problem ?? undefined,
        draft,
        undefined,
        editId,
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
  let current: Prompt | undefined;
  let promptId = 0;

  function requireCurrent(): Prompt {
    if (!current) {
      throw new Error("Context prompt flow must be opened before handling");
    }
    return current;
  }

  async function activate(source: ContextPromptRequest, editId?: string) {
    const id = ++promptId;
    const request = copyContextPromptRequest(source);
    const saved = await store.get(request.key);
    const prompt = { request, saved, editId, writing: false };
    if (id === promptId) current = prompt;
    return buildState(prompt);
  }

  function dismiss(latestRequest?: ContextPromptRequest): ContextPromptState {
    const prompt = requireCurrent();
    if (prompt.writing) return buildState(prompt, saving);
    if (latestRequest && !matchesKey(prompt.request.key, latestRequest.key)) {
      return buildState(prompt, wrongPair);
    }
    if (latestRequest) prompt.request = copyContextPromptRequest(latestRequest);
    prompt.editId = undefined;
    prompt.draft = undefined;
    return { ...buildState(prompt), cancelled: true };
  }

  async function write(
    prompt: Prompt,
    attempted?: string,
  ): Promise<ContextPromptState> {
    let answer: ContextSizeAnswer;
    if (attempted === undefined) {
      answer = { state: "skipped" };
    } else {
      const checked = readContextSize({ tokens: [attempted] });
      if (!checked.ok) {
        prompt.draft = { value: attempted, status: "unsaved" };
        return buildState(prompt, checked.message);
      }
      answer = { state: "set", tokens: checked.tokens };
    }

    // A later open or edit has its own prompt, even for the same pair.
    prompt.writing = true;
    try {
      if (answer.state === "skipped") await store.skip(prompt.request.key);
      else await store.set(prompt.request.key, answer.tokens);
    } catch {
      prompt.draft =
        attempted === undefined
          ? undefined
          : { value: attempted, status: "save unconfirmed" };
      return buildState(prompt, saveError(attempted));
    } finally {
      prompt.writing = false;
    }
    prompt.saved = answer;
    prompt.editId = undefined;
    prompt.draft = undefined;
    return buildState(prompt);
  }

  function validate(values: ActionValues): ContextPromptState | null {
    const prompt = requireCurrent();
    const { request, saved, editId } = prompt;
    function invalid(message: string) {
      return buildState(prompt, message);
    }
    if (
      editId === undefined &&
      !shouldAskContextSize(
        request.report.totalWindow,
        saved,
        request.personPresent,
      )
    ) {
      return invalid(
        "No context size prompt is open for this agent and model.",
      );
    }

    const action = contextSizeAction(values);
    if (
      action !== "save-context-size" &&
      action !== "skip-context-size" &&
      action !== "cancel-context-size"
    ) {
      return invalid("Unknown context size action.");
    }
    if (
      !matchesKey(request.key, {
        agent: singleValue(values, "agent"),
        model: singleValue(values, "model"),
      })
    ) {
      return invalid(wrongPair);
    }
    if (
      action === "cancel-context-size" &&
      (editId === undefined ||
        saved.state === "unasked" ||
        singleValue(values, "editId") !== editId)
    ) {
      return invalid("This Cancel button does not match the current edit.");
    }
    if (prompt.writing) return invalid(saving);
    return null;
  }

  return {
    dismiss,
    validate,
    open(request) {
      return activate(request);
    },
    async edit(request) {
      return activate(request ?? requireCurrent().request, randomUUID());
    },
    async handle(values, latestRequest, refreshedAnswer) {
      const problem = validate(values);
      if (problem) return problem;
      const action = contextSizeAction(values);
      if (action === "cancel-context-size") return dismiss(latestRequest);

      const prompt = requireCurrent();
      if (latestRequest && refreshedAnswer) {
        if (!matchesKey(prompt.request.key, latestRequest.key)) {
          return buildState(prompt, wrongPair);
        }
        prompt.request = copyContextPromptRequest(latestRequest);
        prompt.saved = copyAnswer(refreshedAnswer);
        // A refresh continues this edit, including any correction.
        prompt.editId ??= randomUUID();
      }
      return write(
        prompt,
        action === "save-context-size"
          ? (singleValue(values, "tokens") ?? "")
          : undefined,
      );
    },
  };
}
