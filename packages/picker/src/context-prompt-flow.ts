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
  /** Check tokens too if a new submission would displace a pending read. */
  validate(
    values: ActionValues,
    checkTokens?: boolean,
  ): ContextPromptState | null;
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

function readSave(values: ActionValues) {
  const attempted = singleValue(values, "tokens") ?? "";
  return { attempted, ...readContextSize({ tokens: [attempted] }) };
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

  function updateRequest(prompt: Prompt, latestRequest?: ContextPromptRequest) {
    if (prompt.writing) return saving;
    if (latestRequest && !matchesKey(prompt.request.key, latestRequest.key)) {
      return wrongPair;
    }
    if (latestRequest) prompt.request = copyContextPromptRequest(latestRequest);
    return null;
  }

  function dismiss(latestRequest?: ContextPromptRequest): ContextPromptState {
    const prompt = requireCurrent();
    const problem = updateRequest(prompt, latestRequest);
    if (problem) return buildState(prompt, problem);
    prompt.editId = undefined;
    prompt.draft = undefined;
    return { ...buildState(prompt), cancelled: true };
  }

  async function write(
    prompt: Prompt,
    size?: ReturnType<typeof readSave>,
  ): Promise<ContextPromptState> {
    if (size && !size.ok) {
      prompt.draft = { value: size.attempted, status: "unsaved" };
      return buildState(prompt, size.message);
    }
    const answer: ContextSizeAnswer = size
      ? { state: "set", tokens: size.tokens }
      : { state: "skipped" };

    // A later open or edit has its own prompt, even for the same pair.
    prompt.writing = true;
    try {
      if (answer.state === "skipped") await store.skip(prompt.request.key);
      else await store.set(prompt.request.key, answer.tokens);
    } catch {
      prompt.draft = size
        ? { value: size.attempted, status: "save unconfirmed" }
        : undefined;
      return buildState(prompt, saveError(size?.attempted));
    } finally {
      prompt.writing = false;
    }
    prompt.saved = answer;
    prompt.editId = undefined;
    prompt.draft = undefined;
    return buildState(prompt);
  }

  function checkSubmission(
    values: ActionValues,
    latestRequest?: ContextPromptRequest,
    checkTokens = false,
  ): ContextPromptState | null {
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

    // Check the displayed prompt first, then keep a matching report even
    // when the submitted form belongs to a different edit.
    const requestProblem = updateRequest(prompt, latestRequest);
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
    if (requestProblem) return invalid(requestProblem);
    // Ordinary corrections refresh the saved answer before showing the draft.
    if (checkTokens && action === "save-context-size") {
      const size = readSave(values);
      if (!size.ok) return invalid(size.message);
    }
    return null;
  }

  return {
    dismiss,
    validate(values, checkTokens) {
      return checkSubmission(values, undefined, checkTokens);
    },
    open(request) {
      return activate(request);
    },
    async edit(request) {
      return activate(request ?? requireCurrent().request, randomUUID());
    },
    async handle(values, latestRequest, refreshedAnswer) {
      const problem = checkSubmission(values, latestRequest);
      if (problem) return problem;
      const action = contextSizeAction(values);
      if (action === "cancel-context-size") return dismiss();

      const prompt = requireCurrent();
      if (refreshedAnswer) prompt.saved = copyAnswer(refreshedAnswer);
      if (latestRequest || refreshedAnswer) {
        // A refresh continues this edit, including any correction.
        prompt.editId ??= randomUUID();
      }
      return write(
        prompt,
        action === "save-context-size" ? readSave(values) : undefined,
      );
    },
  };
}
