import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
  type ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import type { ContextReport } from "../../core/src/available-context.ts";
import {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createSkippedContextReturn,
  type SkippedContextReturnState,
} from "./context-answer-skipped-return.ts";
import { contextAnswerUnitPreview } from "./context-answer-unit-preview.ts";
import {
  createContextPromptFlow,
  type ContextPromptRequest,
  type ContextPromptState,
} from "./context-prompt-flow.ts";
import { readContextSize } from "./context-size-view.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
};

export const PREVIEW_CONTEXT_SIZE_ACTION = "preview-context-size";
export const RETURN_FROM_CONTEXT_PREVIEW_ACTION = "return-from-context-preview";
export const OPEN_SKIPPED_CONTEXT_SIZES_ACTION = "open-skipped-context-sizes";

export type ContextAnswerPageMode =
  | "quiet"
  | "prompt"
  | "editing"
  | "preview"
  | "skipped-list"
  | "skipped-editing";

export type ContextAnswerPageState = {
  readonly mode: ContextAnswerPageMode;
  readonly key: ContextKey | null;
  readonly report: ContextReport | null;
  readonly saved: ContextSizeAnswer | null;
  readonly shouldPrompt: boolean;
  readonly estimate: boolean;
  readonly freeSpaceLabel: string;
  readonly draftTokens: string | null;
  readonly previewTokens: number | null;
  readonly previewValid: boolean | null;
  readonly reportTakesPrecedence: boolean;
  readonly skipped: SkippedContextReturnState | null;
  readonly problem: string | null;
  readonly notice: string | null;
  readonly view: PickerView;
};

export type ContextAnswerPageOptions = {
  readonly store: ContextSizeStore;
  readonly keys?: readonly ContextKey[];
};

export type ContextAnswerPage = {
  open(request: ContextPromptRequest): Promise<ContextAnswerPageState>;
  edit(request?: ContextPromptRequest): Promise<ContextAnswerPageState>;
  preview(
    values: ActionValues,
    currentRequest?: ContextPromptRequest,
  ): Promise<ContextAnswerPageState>;
  returnFromPreview(
    currentRequest?: ContextPromptRequest,
  ): Promise<ContextAnswerPageState>;
  openSkipped(notice?: string | null): Promise<ContextAnswerPageState>;
  selectSkipped(
    key: ContextKey,
    report?: ContextReport,
  ): Promise<ContextAnswerPageState>;
  handle(
    values: ActionValues,
    currentRequest?: ContextPromptRequest,
  ): Promise<ContextAnswerPageState>;
};

type PreviewOrigin = "prompt" | "editing" | "skipped-editing";

type PendingPreview = {
  readonly origin: PreviewOrigin;
  readonly key: ContextKey;
  readonly draftRaw: string;
  readonly parsedTokens: number | null;
  readonly valid: boolean;
};

function copyKey(key: ContextKey): ContextKey {
  return Object.freeze({ agent: key.agent, model: key.model });
}

function copyReport(report: ContextReport): ContextReport {
  return Object.freeze({
    totalWindow: report.totalWindow,
    freeSpace: report.freeSpace,
  });
}

function copyAnswer(answer: ContextSizeAnswer): ContextSizeAnswer {
  return answer.state === "set"
    ? Object.freeze({ state: "set", tokens: answer.tokens })
    : Object.freeze({ state: answer.state });
}

function copyRequest(request: ContextPromptRequest): ContextPromptRequest {
  return {
    ...request,
    key: copyKey(request.key),
    report: copyReport(request.report),
  };
}

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function keyId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function isValidKey(key: ContextKey | null | undefined): key is ContextKey {
  return (
    key !== null &&
    key !== undefined &&
    typeof key.agent === "string" &&
    key.agent.trim().length > 0 &&
    typeof key.model === "string" &&
    key.model.trim().length > 0
  );
}

function singleValue(values: ActionValues, name: string): string | undefined {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function rawTokensValue(values: ActionValues): string {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return "";
  }
  if (!Object.hasOwn(values, "tokens")) return "";
  const entries = values.tokens;
  if (!Array.isArray(entries) || entries.length === 0) return "";
  return typeof entries[0] === "string" ? entries[0] : "";
}

function buildPageView(
  title: string,
  key: ContextKey | null,
  freeSpaceLabel: string,
  reportTakesPrecedence: boolean,
  baseBody: readonly ViewNode[],
  extraBody: readonly ViewNode[],
  problem: string | null,
  notice: string | null,
): PickerView {
  const body: ViewNode[] = [];
  if (key !== null) {
    body.push(el("p", {}, `Agent: ${key.agent} | Model: ${key.model}`));
  }
  body.push(el("p", {}, freeSpaceLabel));
  if (reportTakesPrecedence) {
    body.push(
      el(
        "p",
        {},
        "The agent report takes precedence over a saved or proposed context size.",
      ),
    );
  }
  if (problem !== null) {
    body.push(el("p", { class: "error", role: "alert" }, problem));
  }
  if (notice !== null) {
    body.push(el("p", {}, notice));
  }
  body.push(...baseBody, ...extraBody);
  return {
    title,
    body,
    announcement: problem ?? notice ?? null,
  };
}

function skippedLinkForm(): ViewNode {
  return actionForm(
    OPEN_SKIPPED_CONTEXT_SIZES_ACTION,
    {},
    el("button", { type: "submit" }, "Review skipped pairs"),
  );
}

function previewForm(key: ContextKey, initialTokens: string | null): ViewNode {
  return actionForm(
    PREVIEW_CONTEXT_SIZE_ACTION,
    { agent: key.agent, model: key.model },
    el("input", {
      name: "tokens",
      type: "text",
      inputmode: "numeric",
      value: initialTokens ?? "",
    }),
    el("button", { type: "submit" }, "Preview context size"),
  );
}

function reportQuietState(
  promptState: ContextPromptState,
  problem: string | null,
  notice: string | null,
): ContextAnswerPageState {
  const reportTakesPrecedence = promptState.report.totalWindow !== null;
  const baseBody =
    promptState.saved.state === "skipped"
      ? [el("p", {}, "You previously chose Not sure for this agent and model.")]
      : [
          el(
            "p",
            {},
            promptState.saved.state === "set"
              ? `Saved full context window: ${promptState.saved.tokens} tokens (estimate).`
              : reportTakesPrecedence
                ? `Agent reported full context window: ${promptState.report.totalWindow} tokens.`
                : "No context size prompt is open for this agent and model.",
          ),
        ];
  return Object.freeze({
    mode: "quiet",
    key: copyKey(promptState.key),
    report: copyReport(promptState.report),
    saved: copyAnswer(promptState.saved),
    shouldPrompt: false,
    estimate: promptState.estimate,
    freeSpaceLabel: promptState.freeSpaceLabel,
    draftTokens: null,
    previewTokens: null,
    previewValid: null,
    reportTakesPrecedence,
    skipped: null,
    problem,
    notice,
    view: buildPageView(
      "Context size",
      promptState.key,
      promptState.freeSpaceLabel,
      reportTakesPrecedence,
      baseBody,
      [skippedLinkForm()],
      problem,
      notice,
    ),
  });
}

function promptOrEditState(
  mode: "prompt" | "editing",
  promptState: ContextPromptState,
  draftTokens: string | null,
  problem: string | null,
  notice: string | null,
): ContextAnswerPageState {
  const reportTakesPrecedence = promptState.report.totalWindow !== null;
  const view = promptState.view;
  const baseBody = view === null ? [] : view.body;
  const extraBody: ViewNode[] = [
    previewForm(promptState.key, draftTokens),
    skippedLinkForm(),
  ];
  return Object.freeze({
    mode,
    key: copyKey(promptState.key),
    report: copyReport(promptState.report),
    saved: copyAnswer(promptState.saved),
    shouldPrompt: promptState.shouldPrompt,
    estimate: promptState.estimate,
    freeSpaceLabel: promptState.freeSpaceLabel,
    draftTokens,
    previewTokens: null,
    previewValid: null,
    reportTakesPrecedence,
    skipped: null,
    problem,
    notice,
    view: buildPageView(
      view?.title ?? "Set context size",
      promptState.key,
      promptState.freeSpaceLabel,
      reportTakesPrecedence,
      baseBody,
      extraBody,
      problem,
      notice,
    ),
  });
}

function skippedListPageState(
  skipped: SkippedContextReturnState,
  problem: string | null,
  notice: string | null,
): ContextAnswerPageState {
  return Object.freeze({
    mode: "skipped-list",
    key: skipped.activeKey === null ? null : copyKey(skipped.activeKey),
    report: null,
    saved: skipped.saved === null ? null : copyAnswer(skipped.saved),
    shouldPrompt: false,
    estimate: true,
    freeSpaceLabel: skipped.freeSpaceLabel,
    draftTokens: null,
    previewTokens: null,
    previewValid: null,
    reportTakesPrecedence: false,
    skipped,
    problem: problem ?? skipped.problem,
    notice: notice ?? skipped.notice,
    view: skipped.view,
  });
}

function skippedEditingPageState(
  skipped: SkippedContextReturnState,
  key: ContextKey,
  report: ContextReport | null,
  draftTokens: string | null,
  problem: string | null,
  notice: string | null,
): ContextAnswerPageState {
  const reportTakesPrecedence = report !== null && report.totalWindow !== null;
  const estimate = reportTakesPrecedence ? false : true;
  const freeSpaceLabel = reportTakesPrecedence
    ? freeSpaceText(report.freeSpace ?? report.totalWindow, false)
    : skipped.freeSpaceLabel;
  return Object.freeze({
    mode: "skipped-editing",
    key: copyKey(key),
    report: report === null ? null : copyReport(report),
    saved: skipped.saved === null ? null : copyAnswer(skipped.saved),
    shouldPrompt: false,
    estimate,
    freeSpaceLabel,
    draftTokens,
    previewTokens: null,
    previewValid: null,
    reportTakesPrecedence,
    skipped,
    problem: problem ?? skipped.problem,
    notice: notice ?? skipped.notice,
    view: buildPageView(
      skipped.view.title,
      key,
      freeSpaceLabel,
      reportTakesPrecedence,
      skipped.view.body,
      [previewForm(key, draftTokens)],
      problem ?? skipped.problem,
      notice ?? skipped.notice,
    ),
  });
}

function previewPageState(
  key: ContextKey,
  report: ContextReport,
  saved: ContextSizeAnswer,
  values: ActionValues,
  pending: PendingPreview,
  problem: string | null,
  notice: string | null,
): ContextAnswerPageState {
  const unitView = contextAnswerUnitPreview({
    key,
    report,
    saved,
    values,
  });
  const reportTakesPrecedence = report.totalWindow !== null;
  const estimate = !reportTakesPrecedence;
  const freeSpaceLabel = reportTakesPrecedence
    ? report.freeSpace === null
      ? freeSpaceText(report.totalWindow, false)
      : freeSpaceText(report.freeSpace, false)
    : report.freeSpace !== null
      ? `Agent reported free space: ${report.freeSpace} tokens`
      : saved.state === "set"
        ? freeSpaceText(saved.tokens, true)
        : freeSpaceText(null, true);
  const controls: ViewNode[] = [
    actionForm(
      RETURN_FROM_CONTEXT_PREVIEW_ACTION,
      { agent: key.agent, model: key.model },
      el("button", { type: "submit" }, "Back to editing"),
    ),
  ];
  if (
    pending.valid &&
    pending.parsedTokens !== null &&
    !reportTakesPrecedence
  ) {
    controls.push(
      actionForm(
        SAVE_CONTEXT_SIZE_ACTION,
        {
          agent: key.agent,
          model: key.model,
          tokens: String(pending.parsedTokens),
        },
        el("button", { type: "submit" }, "Confirm and save"),
      ),
    );
  }
  const extraBody: ViewNode[] = [...controls, skippedLinkForm()];
  const body: ViewNode[] = [
    ...unitView.body,
    ...(problem === null
      ? []
      : [el("p", { class: "error", role: "alert" }, problem)]),
    ...(notice === null ? [] : [el("p", {}, notice)]),
    ...extraBody,
  ];
  return Object.freeze({
    mode: "preview",
    key: copyKey(key),
    report: copyReport(report),
    saved: copyAnswer(saved),
    shouldPrompt: false,
    estimate,
    freeSpaceLabel,
    draftTokens: pending.draftRaw,
    previewTokens: pending.parsedTokens,
    previewValid: pending.valid,
    reportTakesPrecedence,
    skipped: null,
    problem,
    notice,
    view: {
      title: unitView.title,
      body,
      announcement: problem ?? unitView.announcement ?? notice ?? null,
    },
  });
}

function unknownReport(): ContextReport {
  return { totalWindow: null, freeSpace: null };
}

/**
 * Joins the context prompt flow, skipped-answer return list, and unit preview
 * into one offline picker page controller. No real agent is queried or changed.
 */
export function createContextAnswerPage(
  options: ContextAnswerPageOptions,
): ContextAnswerPage {
  const store = options.store;
  const flow = createContextPromptFlow(store);
  const trackedKeys = new Map<string, ContextKey>();
  for (const key of options.keys ?? []) {
    if (isValidKey(key)) {
      trackedKeys.set(keyId(key), copyKey(key));
    }
  }

  let currentRequest: ContextPromptRequest | undefined;
  let currentPromptState: ContextPromptState | undefined;
  let currentMode: ContextAnswerPageMode = "quiet";
  let pendingPreview: PendingPreview | null = null;
  let skippedController = createSkippedContextReturn({
    keys: [...trackedKeys.values()],
    store,
  });
  let skippedReport: ContextReport | null = null;

  function trackKey(key: ContextKey): void {
    if (!isValidKey(key)) return;
    const id = keyId(key);
    if (!trackedKeys.has(id)) {
      trackedKeys.set(id, copyKey(key));
      skippedController = createSkippedContextReturn({
        keys: [...trackedKeys.values()],
        store,
      });
    }
  }

  async function openRequest(
    request: ContextPromptRequest,
    notice: string | null = null,
    problem: string | null = null,
  ): Promise<ContextAnswerPageState> {
    const next = copyRequest(request);
    trackKey(next.key);
    currentRequest = next;
    pendingPreview = null;
    skippedReport = null;
    currentPromptState = await flow.open(next);
    if (currentPromptState.shouldPrompt) {
      currentMode = "prompt";
      return promptOrEditState(
        "prompt",
        currentPromptState,
        null,
        problem,
        notice,
      );
    }
    currentMode = "quiet";
    return reportQuietState(currentPromptState, problem, notice);
  }

  async function editRequest(
    request?: ContextPromptRequest,
    draftTokens: string | null = null,
    notice: string | null = null,
    problem: string | null = null,
  ): Promise<ContextAnswerPageState> {
    const source = request ?? currentRequest;
    if (source === undefined) {
      throw new Error("Context answer page must be opened before editing");
    }
    const next = copyRequest(source);
    trackKey(next.key);
    currentRequest = next;
    pendingPreview = null;
    skippedReport = null;
    currentPromptState = await flow.edit(next);
    currentMode = "editing";
    return promptOrEditState(
      "editing",
      currentPromptState,
      draftTokens,
      problem,
      notice,
    );
  }

  async function switchMismatch(
    nextRequest: ContextPromptRequest,
  ): Promise<ContextAnswerPageState> {
    pendingPreview = null;
    return openRequest(
      nextRequest,
      null,
      "The active agent or model changed during preview. The previous draft was not transferred.",
    );
  }

  async function openSkippedList(
    notice?: string | null,
    problem?: string | null,
  ): Promise<ContextAnswerPageState> {
    pendingPreview = null;
    skippedReport = null;
    currentMode = "skipped-list";
    const skipped = await skippedController.open(notice);
    return skippedListPageState(skipped, problem ?? null, null);
  }

  async function runPreview(
    values: ActionValues,
    incomingRequest?: ContextPromptRequest,
  ): Promise<ContextAnswerPageState> {
    if (incomingRequest !== undefined) {
      trackKey(incomingRequest.key);
      if (
        currentRequest !== undefined &&
        !sameKey(currentRequest.key, incomingRequest.key)
      ) {
        return switchMismatch(incomingRequest);
      }
      if (
        currentMode === "skipped-editing" &&
        currentRequest !== undefined &&
        sameKey(currentRequest.key, incomingRequest.key)
      ) {
        skippedReport = copyReport(incomingRequest.report);
      }
      currentRequest = copyRequest(incomingRequest);
    }

    if (currentRequest === undefined) {
      throw new Error("Context answer page must be opened before previewing");
    }

    const activeKey = currentRequest.key;
    const submittedAgent = singleValue(values, "agent");
    const submittedModel = singleValue(values, "model");
    if (
      (submittedAgent !== undefined && submittedAgent !== activeKey.agent) ||
      (submittedModel !== undefined && submittedModel !== activeKey.model)
    ) {
      const saved = await store.get(activeKey);
      const report =
        currentMode === "skipped-editing"
          ? (skippedReport ?? unknownReport())
          : currentRequest.report;
      const draftRaw = rawTokensValue(values);
      const errorState =
        currentMode === "skipped-editing"
          ? await skippedController.select(activeKey)
          : null;
      if (errorState !== null && errorState.mode === "editing") {
        return skippedEditingPageState(
          errorState,
          activeKey,
          report,
          draftRaw,
          "This answer does not match the displayed agent and model.",
          null,
        );
      }
      currentPromptState = await flow.edit(currentRequest);
      currentMode = "editing";
      return promptOrEditState(
        "editing",
        currentPromptState,
        draftRaw,
        "This answer does not match the displayed agent and model.",
        null,
      );
    }

    const origin: PreviewOrigin =
      currentMode === "skipped-editing"
        ? "skipped-editing"
        : currentMode === "prompt"
          ? "prompt"
          : currentMode === "preview" && pendingPreview !== null
            ? pendingPreview.origin
            : "editing";
    const saved = await store.get(activeKey);
    const report =
      origin === "skipped-editing"
        ? (skippedReport ?? unknownReport())
        : currentRequest.report;
    const checked = Object.hasOwn(values, "tokens")
      ? readContextSize(values)
      : null;
    const draftRaw = rawTokensValue(values);
    pendingPreview = {
      origin,
      key: copyKey(activeKey),
      draftRaw,
      parsedTokens: checked !== null && checked.ok ? checked.tokens : null,
      valid: checked !== null && checked.ok,
    };
    currentMode = "preview";
    return previewPageState(
      activeKey,
      report,
      saved,
      values,
      pendingPreview,
      null,
      null,
    );
  }

  async function returnFromPreviewInternal(
    incomingRequest?: ContextPromptRequest,
  ): Promise<ContextAnswerPageState> {
    if (pendingPreview === null) {
      if (incomingRequest !== undefined) {
        return openRequest(incomingRequest);
      }
      if (currentRequest !== undefined) {
        return openRequest(currentRequest);
      }
      throw new Error("No preview is open to return from");
    }

    const preview = pendingPreview;
    if (
      incomingRequest !== undefined &&
      !sameKey(preview.key, incomingRequest.key)
    ) {
      return switchMismatch(incomingRequest);
    }

    const targetRequest =
      incomingRequest !== undefined
        ? copyRequest(incomingRequest)
        : currentRequest !== undefined
          ? copyRequest(currentRequest)
          : {
              key: copyKey(preview.key),
              report: unknownReport(),
              personPresent: true,
            };

    pendingPreview = null;
    currentRequest = targetRequest;
    trackKey(targetRequest.key);

    if (preview.origin === "skipped-editing") {
      skippedReport = copyReport(targetRequest.report);
      const selected = await skippedController.select(preview.key);
      if (selected.mode === "editing") {
        currentMode = "skipped-editing";
        return skippedEditingPageState(
          selected,
          preview.key,
          skippedReport,
          preview.draftRaw,
          null,
          "Returned from preview without saving.",
        );
      }
      currentMode = "skipped-list";
      return skippedListPageState(
        selected,
        selected.problem,
        "Returned from preview without saving.",
      );
    }

    if (targetRequest.report.totalWindow !== null) {
      currentPromptState = await flow.open(targetRequest);
      currentMode = "quiet";
      return reportQuietState(
        currentPromptState,
        null,
        "The agent reported a full context window while you were previewing. Your draft was not saved.",
      );
    }

    return editRequest(
      targetRequest,
      preview.draftRaw,
      "Returned from preview without saving.",
      null,
    );
  }

  return {
    open(request: ContextPromptRequest): Promise<ContextAnswerPageState> {
      return openRequest(request);
    },

    edit(request?: ContextPromptRequest): Promise<ContextAnswerPageState> {
      return editRequest(request);
    },

    preview(
      values: ActionValues,
      incomingRequest?: ContextPromptRequest,
    ): Promise<ContextAnswerPageState> {
      return runPreview(values, incomingRequest);
    },

    returnFromPreview(
      incomingRequest?: ContextPromptRequest,
    ): Promise<ContextAnswerPageState> {
      return returnFromPreviewInternal(incomingRequest);
    },

    openSkipped(notice?: string | null): Promise<ContextAnswerPageState> {
      return openSkippedList(notice);
    },

    async selectSkipped(
      key: ContextKey,
      report?: ContextReport,
    ): Promise<ContextAnswerPageState> {
      trackKey(key);
      pendingPreview = null;
      skippedReport = report === undefined ? null : copyReport(report);
      currentRequest = {
        key: copyKey(key),
        report: skippedReport ?? unknownReport(),
        personPresent: true,
      };
      const selected = await skippedController.select(key);
      if (selected.mode === "editing") {
        currentMode = "skipped-editing";
        return skippedEditingPageState(
          selected,
          key,
          skippedReport,
          null,
          null,
          null,
        );
      }
      currentMode = "skipped-list";
      return skippedListPageState(selected, null, null);
    },

    async handle(
      values: ActionValues,
      incomingRequest?: ContextPromptRequest,
    ): Promise<ContextAnswerPageState> {
      const action = singleValue(values, "action");

      if (action === OPEN_SKIPPED_CONTEXT_SIZES_ACTION) {
        return openSkippedList();
      }

      if (action === PREVIEW_CONTEXT_SIZE_ACTION) {
        return runPreview(values, incomingRequest);
      }

      if (action === RETURN_FROM_CONTEXT_PREVIEW_ACTION) {
        return returnFromPreviewInternal(incomingRequest);
      }

      if (action === BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION) {
        pendingPreview = null;
        skippedReport = null;
        const back = await skippedController.back();
        currentMode = "skipped-list";
        return skippedListPageState(back, null, null);
      }

      if (action === EDIT_SKIPPED_CONTEXT_SIZE_ACTION) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        if (agent !== undefined && model !== undefined) {
          trackKey({ agent, model });
          currentRequest = {
            key: { agent, model },
            report:
              incomingRequest !== undefined &&
              sameKey(incomingRequest.key, { agent, model })
                ? copyReport(incomingRequest.report)
                : unknownReport(),
            personPresent: true,
          };
          skippedReport = copyReport(currentRequest.report);
        }
        pendingPreview = null;
        const edited = await skippedController.handle(values);
        if (edited.mode === "editing" && edited.activeKey !== null) {
          currentMode = "skipped-editing";
          return skippedEditingPageState(
            edited,
            edited.activeKey,
            skippedReport,
            null,
            null,
            null,
          );
        }
        currentMode = "skipped-list";
        return skippedListPageState(edited, null, null);
      }

      if (incomingRequest !== undefined) {
        trackKey(incomingRequest.key);
        if (
          pendingPreview !== null &&
          !sameKey(pendingPreview.key, incomingRequest.key)
        ) {
          return switchMismatch(incomingRequest);
        }
        if (
          currentRequest !== undefined &&
          !sameKey(currentRequest.key, incomingRequest.key)
        ) {
          pendingPreview = null;
          return openRequest(
            incomingRequest,
            null,
            "The active agent or model changed. The previous answer was not transferred.",
          );
        }
        currentRequest = copyRequest(incomingRequest);
      }

      if (currentMode === "skipped-editing") {
        if (
          action === SAVE_CONTEXT_SIZE_ACTION &&
          currentRequest !== undefined &&
          currentRequest.report.totalWindow !== null
        ) {
          const selected = await skippedController.select(currentRequest.key);
          if (selected.mode === "editing") {
            return skippedEditingPageState(
              selected,
              currentRequest.key,
              currentRequest.report,
              rawTokensValue(values),
              "The agent reported a full context window while editing. Your manual answer was not saved.",
              null,
            );
          }
          currentMode = "skipped-list";
          return skippedListPageState(
            selected,
            "The agent reported a full context window while editing. Your manual answer was not saved.",
            null,
          );
        }
        const nextSkipped = await skippedController.handle(values);
        if (nextSkipped.mode === "editing" && nextSkipped.activeKey !== null) {
          return skippedEditingPageState(
            nextSkipped,
            nextSkipped.activeKey,
            skippedReport,
            rawTokensValue(values),
            null,
            null,
          );
        }
        currentMode = "skipped-list";
        skippedReport = null;
        return skippedListPageState(nextSkipped, null, null);
      }

      if (currentMode === "preview" && pendingPreview !== null) {
        const activeKey = pendingPreview.key;
        const submittedAgent = singleValue(values, "agent");
        const submittedModel = singleValue(values, "model");
        if (
          submittedAgent !== activeKey.agent ||
          submittedModel !== activeKey.model
        ) {
          const saved = await store.get(activeKey);
          const report = currentRequest?.report ?? unknownReport();
          return previewPageState(
            activeKey,
            report,
            saved,
            { tokens: [pendingPreview.draftRaw] },
            pendingPreview,
            "This answer does not match the displayed agent and model.",
            null,
          );
        }
        if (
          action === SAVE_CONTEXT_SIZE_ACTION &&
          currentRequest !== undefined &&
          currentRequest.report.totalWindow !== null
        ) {
          const saved = await store.get(activeKey);
          return previewPageState(
            activeKey,
            currentRequest.report,
            saved,
            { tokens: [pendingPreview.draftRaw] },
            pendingPreview,
            "The agent reported a full context window during preview. Your manual answer was not saved.",
            null,
          );
        }
        if (
          action === SAVE_CONTEXT_SIZE_ACTION &&
          pendingPreview.origin === "skipped-editing"
        ) {
          pendingPreview = null;
          const nextSkipped = await skippedController.handle(values);
          if (
            nextSkipped.mode === "editing" &&
            nextSkipped.activeKey !== null
          ) {
            currentMode = "skipped-editing";
            return skippedEditingPageState(
              nextSkipped,
              nextSkipped.activeKey,
              skippedReport,
              rawTokensValue(values),
              null,
              null,
            );
          }
          currentMode = "skipped-list";
          skippedReport = null;
          return skippedListPageState(nextSkipped, null, null);
        }
        if (currentRequest === undefined) {
          throw new Error("Context answer page must be opened before handling");
        }
        pendingPreview = null;
        currentPromptState = await flow.edit(currentRequest);
      }

      if (currentRequest === undefined) {
        throw new Error("Context answer page must be opened before handling");
      }

      if (
        action === SAVE_CONTEXT_SIZE_ACTION &&
        currentRequest.report.totalWindow !== null
      ) {
        currentPromptState = await flow.open(currentRequest);
        currentMode = "quiet";
        return reportQuietState(
          currentPromptState,
          "The agent reported a full context window while editing. Your manual answer was not saved.",
          null,
        );
      }

      const nextPrompt = await flow.handle(values);
      currentPromptState = nextPrompt;
      if (nextPrompt.problem !== null) {
        currentMode = nextPrompt.view === null ? "quiet" : "editing";
        return nextPrompt.view === null
          ? reportQuietState(nextPrompt, nextPrompt.problem, null)
          : promptOrEditState(
              "editing",
              nextPrompt,
              rawTokensValue(values),
              nextPrompt.problem,
              null,
            );
      }

      currentMode = "quiet";
      const notice =
        nextPrompt.saved.state === "set"
          ? `Saved ${nextPrompt.saved.tokens} tokens (estimate) for ${nextPrompt.key.agent} / ${nextPrompt.key.model}.`
          : nextPrompt.saved.state === "skipped"
            ? `Skipped context size for ${nextPrompt.key.agent} / ${nextPrompt.key.model}. You can change this later from skipped pairs.`
            : null;
      return reportQuietState(nextPrompt, null, notice);
    },
  };
}
