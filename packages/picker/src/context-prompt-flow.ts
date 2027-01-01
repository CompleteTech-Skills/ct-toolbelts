import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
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
  /** Recompute the displayed state without reading settings or starting an edit. */
  refresh(request: ContextPromptRequest): ContextPromptState;
  /** Dismiss the preview without submitting an answer, including the first question. */
  dismiss(latestRequest?: ContextPromptRequest): ContextPromptState;
  /** Require the displayed form's ID and check tokens before displacing a pending read. */
  validate(
    values: ActionValues,
    checkTokens?: boolean,
  ): ContextPromptState | null;
  /** Direct callers may omit the edit ID. Adapters validate displayed forms first. */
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

/** A matching capacity update does not own the load or its resident items. */
export function withContextReport(
  request: ContextPromptRequest,
  latest: ContextPromptRequest,
): ContextPromptRequest {
  return {
    ...request,
    // A new measurement can start mid-session scoring. A stale form cannot
    // return an existing load to the start of the session and drop its items.
    ...(latest.phase === "mid-session" ? { phase: latest.phase } : {}),
    report: copyReport(latest.report),
  };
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

function matchesEdit(
  values: ActionValues,
  editId: string | undefined,
  requireId: boolean,
): boolean {
  if (!Object.hasOwn(values, "editId"))
    return editId === undefined || !requireId;
  return editId !== undefined && singleValue(values, "editId") === editId;
}

function readSave(values: ActionValues) {
  const attempted = singleValue(values, "tokens") ?? "";
  return { attempted, ...readContextSize({ tokens: [attempted] }) };
}

/** An edit or valid answer may supply load details along with a capacity update. */
export function withContextUpdate(
  request: ContextPromptRequest,
  latest: ContextPromptRequest,
  values?: ActionValues,
): ContextPromptRequest {
  const measured = withContextReport(request, latest);
  if (values) {
    const action = contextSizeAction(values);
    if (
      action !== "skip-context-size" &&
      !(action === "save-context-size" && readSave(values).ok)
    ) {
      return measured;
    }
  }
  return {
    ...measured,
    personPresent: latest.personPresent,
    ...(latest.change === undefined
      ? {}
      : { change: copyChange(latest.change) }),
    ...(latest.previousContext === undefined
      ? {}
      : { previousContext: copyContext(latest.previousContext) }),
  };
}

// Match the effective change, including the defaults used by changeContext.
function comparableChange(change: ContextChange = { type: "load", items: [] }) {
  if (change.type === "unload") {
    return {
      type: change.type,
      ids: new Set(change.ids),
      removedIds: new Set(change.removedIds),
    };
  }
  return {
    type: change.type,
    items: new Map(
      change.items.map(({ id, kind, tokens, definitionInContext }) => [
        id,
        {
          kind,
          tokens,
          present: kind !== "tool" || definitionInContext !== false,
        },
      ]),
    ),
  };
}

function sameLoad(left: ContextPromptRequest, right: ContextPromptRequest) {
  return (
    matchesKey(left.key, right.key) &&
    isDeepStrictEqual(
      comparableChange(left.change),
      comparableChange(right.change),
    )
  );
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
  firstAnswerPending: boolean;
  correction?: { problem: string; draft?: ContextSizeDraft };
  status: "open" | "closed" | "dismissed";
  writing: boolean;
};

function buildState(
  { request, saved, editId, correction, status }: Prompt,
  problem: string | null = correction?.problem ?? null,
): ContextPromptState {
  const key = copyKey(request.key);
  const report = copyReport(request.report);
  const answer = copyAnswer(saved);
  const userSetting = answer.state === "set" ? answer.tokens : null;
  const chosen = chooseContextSize(report.totalWindow, answer);
  const shouldPrompt =
    status === "open" &&
    shouldAskContextSize(report.totalWindow, answer, request.personPresent);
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
  const view =
    status === "open"
      ? contextSizeView(
          key,
          answer,
          problem ?? undefined,
          correction?.draft,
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
    ...(status === "dismissed" && problem === null ? { cancelled: true } : {}),
  };
}

export function createContextPromptFlow(
  store: ContextSizeStore,
): ContextPromptFlow {
  let current: Prompt | undefined;
  let pending: { request: ContextPromptRequest } | undefined;

  function requireCurrent(): Prompt {
    if (!current) {
      throw new Error("Context prompt flow must be opened before handling");
    }
    return current;
  }

  async function activate(source: ContextPromptRequest, editId?: string) {
    const reading = { request: copyContextPromptRequest(source) };
    pending = reading;
    try {
      const saved = copyAnswer(await store.get(reading.request.key));
      const { request } = reading;
      const show =
        editId !== undefined ||
        shouldAskContextSize(
          request.report.totalWindow,
          saved,
          request.personPresent,
        );
      const prompt: Prompt = {
        request,
        saved,
        editId,
        firstAnswerPending: editId === undefined && saved.state === "unasked",
        writing: false,
        status: show ? "open" : "closed",
      };
      if (pending === reading) current = prompt;
      return buildState(prompt);
    } finally {
      if (pending === reading) pending = undefined;
    }
  }

  function updateRequest(
    prompt: Prompt,
    latestRequest?: ContextPromptRequest,
    values?: ActionValues,
  ) {
    if (!latestRequest) return null;
    if (!matchesKey(prompt.request.key, latestRequest.key)) return wrongPair;
    prompt.request =
      prompt.writing || !values
        ? withContextReport(prompt.request, latestRequest)
        : withContextUpdate(prompt.request, latestRequest, values);
    // A form can forward capacity to a matching read, never its resident list.
    if (pending && sameLoad(pending.request, prompt.request)) {
      pending.request = withContextReport(pending.request, prompt.request);
    }
    return null;
  }

  function dismiss(latestRequest?: ContextPromptRequest): ContextPromptState {
    const prompt = requireCurrent();
    const problem = updateRequest(prompt, latestRequest);
    if (problem) return buildState(prompt, problem);
    if (prompt.writing) return buildState(prompt, saving);
    prompt.status = "dismissed";
    prompt.editId = undefined;
    prompt.correction = undefined;
    return buildState(prompt);
  }

  async function write(
    prompt: Prompt,
    size?: ReturnType<typeof readSave>,
    firstAnswer = false,
  ): Promise<ContextPromptState> {
    if (size && !size.ok) {
      prompt.correction = {
        problem: size.message,
        draft: { value: size.attempted, status: "unsaved" },
      };
      return buildState(prompt);
    }
    const answer: ContextSizeAnswer = size
      ? { state: "set", tokens: size.tokens }
      : { state: "skipped" };

    // A later open or edit has its own prompt, even for the same pair.
    prompt.writing = true;
    try {
      const applied =
        answer.state === "skipped"
          ? firstAnswer
            ? await store.skipIfUnasked(prompt.request.key)
            : (await store.skip(prompt.request.key), true)
          : firstAnswer
            ? await store.setIfUnasked(prompt.request.key, answer.tokens)
            : (await store.set(prompt.request.key, answer.tokens), true);
      if (!applied) {
        const latest = copyAnswer(await store.get(prompt.request.key));
        prompt.saved = latest;
        const alreadyApplied =
          answer.state === latest.state &&
          (answer.state === "skipped" ||
            (latest.state === "set" && answer.tokens === latest.tokens));
        if (alreadyApplied) {
          if (firstAnswer) prompt.firstAnswerPending = false;
          prompt.status = "closed";
          prompt.editId = undefined;
          prompt.correction = undefined;
          return buildState(prompt);
        }
        prompt.editId ??= randomUUID();
        const problem =
          answer.state === "set"
            ? latest.state === "set"
              ? `Already saved as ${latest.tokens} tokens; ${answer.tokens} tokens was not saved.`
              : `This answer was skipped elsewhere; ${answer.tokens} tokens was not saved.`
            : latest.state === "set"
              ? `Already saved as ${latest.tokens} tokens; your skip was not applied.`
              : "This answer changed elsewhere; your skip was not applied.";
        prompt.correction = {
          problem,
          ...(size
            ? {
                draft: {
                  value: size.attempted,
                  status: "unsaved" as const,
                },
              }
            : {}),
        };
        return buildState(prompt);
      }
    } catch {
      prompt.correction = {
        problem: saveError(size?.attempted),
        draft: size
          ? { value: size.attempted, status: "save unconfirmed" }
          : undefined,
      };
      return buildState(prompt);
    } finally {
      prompt.writing = false;
    }
    prompt.saved = answer;
    if (firstAnswer) prompt.firstAnswerPending = false;
    prompt.status = "closed";
    prompt.editId = undefined;
    prompt.correction = undefined;
    return buildState(prompt);
  }

  function checkSubmission(
    values: ActionValues,
    source: "form" | "direct",
    latestRequest?: ContextPromptRequest,
    checkTokens = false,
  ): ContextPromptState | null {
    const prompt = requireCurrent();
    const { request, saved, editId } = prompt;
    function invalid(message: string) {
      // Even a rejected submission can carry a matching capacity report.
      updateRequest(prompt, latestRequest);
      return buildState(prompt, message);
    }
    if (prompt.status !== "open") {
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
    const cancel = action === "cancel-context-size";
    if (
      (cancel && (editId === undefined || saved.state === "unasked")) ||
      !matchesEdit(values, editId, source === "form" || cancel)
    ) {
      return invalid("This answer does not match the current edit.");
    }
    // Ordinary corrections refresh the saved answer before showing the draft.
    if (checkTokens && action === "save-context-size") {
      const size = readSave(values);
      if (!size.ok) return invalid(size.message);
    }
    const requestProblem = updateRequest(prompt, latestRequest, values);
    if (requestProblem) return buildState(prompt, requestProblem);
    if (prompt.writing) return buildState(prompt, saving);
    return null;
  }

  return {
    dismiss,
    refresh(request) {
      const prompt = requireCurrent();
      // A refresh can belong to the next model while the prior one is still
      // displayed. Keep the measurement and its resident snapshot together.
      const refreshing = pending && sameLoad(pending.request, request);
      if (pending && refreshing) {
        pending.request = copyContextPromptRequest({
          ...request,
          personPresent: pending.request.personPresent,
        });
      }
      if (!matchesKey(prompt.request.key, request.key)) {
        return refreshing ? buildState(prompt) : buildState(prompt, wrongPair);
      }
      prompt.request = prompt.writing
        ? withContextReport(prompt.request, request)
        : copyContextPromptRequest(request);
      return buildState(prompt);
    },
    validate(values, checkTokens) {
      return checkSubmission(values, "form", undefined, checkTokens);
    },
    open(request) {
      return activate(request);
    },
    async edit(request) {
      return activate(request ?? requireCurrent().request, randomUUID());
    },
    async handle(values, latestRequest, refreshedAnswer) {
      const problem = checkSubmission(values, "direct", latestRequest);
      if (problem) return problem;
      const action = contextSizeAction(values);
      if (action === "cancel-context-size") return dismiss();

      const prompt = requireCurrent();
      const firstAnswer = prompt.firstAnswerPending;
      if (refreshedAnswer) prompt.saved = copyAnswer(refreshedAnswer);
      if (prompt.saved.state !== "unasked") {
        // A refresh can discover a saved answer behind a first question.
        prompt.editId ??= randomUUID();
      }
      return write(
        prompt,
        action === "save-context-size" ? readSave(values) : undefined,
        firstAnswer,
      );
    },
  };
}
