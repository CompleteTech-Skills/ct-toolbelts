import type {
  ContextReport,
  Measured,
} from "../../core/src/available-context.ts";
import {
  freeSpaceText,
  type ContextKey,
  type ContextSizeAnswer,
  type ContextSizeStore,
} from "../../core/src/context-size-setting.ts";
import {
  analyzeContextAnswerActiveSource,
  type ContextAnswerActiveSourceReport,
  type ContextReportObservation,
} from "./context-answer-active-source.ts";
import {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
  createSkippedContextReturn,
  type SkippedContextEntry,
  type SkippedContextReturnState,
} from "./context-answer-skipped-return.ts";
import {
  contextEditorLateReportReview,
  summarizeLateReportEdit,
  type ContextEditorLateReportSummary,
} from "./context-editor-late-report-review.ts";
import {
  createContextPromptFlow,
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

export const UPDATE_SKIPPED_DRAFT_ACTION = "update-skipped-context-draft";
export const CANCEL_SKIPPED_EDIT_ACTION = "cancel-skipped-context-edit";
export const CORRECT_CONTEXT_SIZE_ACTION = "correct-context-size";

export {
  BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION,
  EDIT_SKIPPED_CONTEXT_SIZE_ACTION,
  SAVE_CONTEXT_SIZE_ACTION,
  SKIP_CONTEXT_SIZE_ACTION,
};

export type InitialContextReport = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly phase?: Measured["phase"];
  readonly label?: string;
  readonly timestamp?: string;
};

export type ReportArrivalInput = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly phase?: Measured["phase"];
  readonly label?: string;
  readonly timestamp?: string;
};

export type DraftBinding = {
  readonly key: Readonly<ContextKey>;
  readonly text: string;
};

export type SkippedContextLateMeasurementOptions = {
  readonly keys: readonly ContextKey[];
  readonly store: ContextSizeStore;
  readonly initialReports?: readonly InitialContextReport[];
  readonly initialObservations?: readonly ContextReportObservation[];
};

export type SkippedContextLateMeasurementMode =
  "list" | "editing" | "complete" | "unavailable";

export type SkippedContextLateMeasurementState = {
  readonly mode: SkippedContextLateMeasurementMode;
  readonly skipped: SkippedContextReturnState;
  readonly entries: readonly SkippedContextEntry[];
  readonly unansweredKeys: readonly ContextKey[];
  readonly activeKey: Readonly<ContextKey> | null;
  readonly draft: DraftBinding | null;
  readonly currentReport: Readonly<ContextReport> | null;
  readonly previousReport: Readonly<ContextReport> | null;
  readonly lateReportReview: ContextEditorLateReportSummary | null;
  readonly activeSource: ContextAnswerActiveSourceReport | null;
  readonly activeSourceSummary: string;
  readonly estimate: boolean;
  readonly freeSpaceLabel: string;
  readonly shouldPrompt: false;
  readonly cancelled: boolean;
  readonly problem: string | null;
  readonly notice: string | null;
  readonly view: PickerView;
};

export type SkippedContextLateMeasurementController = {
  open(notice?: string | null): Promise<SkippedContextLateMeasurementState>;
  select(key: ContextKey): Promise<SkippedContextLateMeasurementState>;
  updateDraft(
    draft: string,
    targetKey?: ContextKey,
  ): SkippedContextLateMeasurementState;
  receiveReport(
    input: ReportArrivalInput,
  ): Promise<SkippedContextLateMeasurementState>;
  cancel(): Promise<SkippedContextLateMeasurementState>;
  back(): Promise<SkippedContextLateMeasurementState>;
  correct(
    key: ContextKey,
    tokens: number | string,
  ): Promise<SkippedContextLateMeasurementState>;
  handle(values: ActionValues): Promise<SkippedContextLateMeasurementState>;
};

const EMPTY_REPORT: Readonly<ContextReport> = Object.freeze({
  totalWindow: null,
  freeSpace: null,
});

function isValidKey(key: ContextKey): boolean {
  return (
    typeof key?.agent === "string" &&
    key.agent.trim().length > 0 &&
    typeof key?.model === "string" &&
    key.model.trim().length > 0
  );
}

function copyKey(key: ContextKey): Readonly<ContextKey> {
  return Object.freeze({ agent: key.agent, model: key.model });
}

function keyId(key: ContextKey): string {
  return JSON.stringify([key.agent, key.model]);
}

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function copyReport(report: ContextReport): Readonly<ContextReport> {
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

function singleValue(values: ActionValues, name: string): string | undefined {
  if (values === null || typeof values !== "object" || Array.isArray(values)) {
    return undefined;
  }
  if (!Object.hasOwn(values, name)) return undefined;
  const entries = values[name];
  if (!Array.isArray(entries) || entries.length !== 1) return undefined;
  return typeof entries[0] === "string" ? entries[0] : undefined;
}

function deduplicateKeys(keys: readonly ContextKey[]): Readonly<ContextKey>[] {
  const seen = new Set<string>();
  const result: Readonly<ContextKey>[] = [];
  for (const key of keys) {
    if (!isValidKey(key)) continue;
    const id = keyId(key);
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(copyKey(key));
  }
  return result;
}

function describeActiveSource(
  key: ContextKey,
  report: ContextReport,
  saved: ContextSizeAnswer,
  estimate: boolean,
  freeSpaceLabel: string,
  phase: Measured["phase"],
): string {
  const pair = `${key.agent} / ${key.model}`;
  if (report.freeSpace !== null && phase === "mid-session") {
    return `Reported free space (${report.freeSpace} tokens) currently drives ${pair}. ${freeSpaceLabel}.`;
  }
  if (report.totalWindow !== null) {
    const qualifier = estimate ? " (estimate for free space)" : "";
    return `Reported total window (${report.totalWindow} tokens) currently drives ${pair}${qualifier}. ${freeSpaceLabel}.`;
  }
  if (saved.state === "set") {
    return `Saved manual answer (${saved.tokens} tokens, estimate) currently drives ${pair}. ${freeSpaceLabel}.`;
  }
  if (saved.state === "skipped") {
    return `No value currently drives estimates for ${pair} (previously skipped and no report available). ${freeSpaceLabel}.`;
  }
  return `No value currently drives estimates for ${pair} (unanswered and no report available). ${freeSpaceLabel}.`;
}

function activeSourceSummaryForList(
  skipped: SkippedContextReturnState,
  lastSavedKey: Readonly<ContextKey> | null,
  lastSavedReport: Readonly<ContextReport> | null,
  lastSavedPhase: Measured["phase"],
): string {
  if (
    lastSavedKey !== null &&
    skipped.saved !== null &&
    lastSavedReport !== null
  ) {
    return describeActiveSource(
      lastSavedKey,
      lastSavedReport,
      skipped.saved,
      skipped.estimate,
      skipped.freeSpaceLabel,
      lastSavedPhase,
    );
  }
  if (skipped.entries.length === 0) {
    return `No skipped pairs remain. ${skipped.freeSpaceLabel}.`;
  }
  return `Skipped pairs use no saved context size until you choose one or the agent reports a size. ${skipped.freeSpaceLabel}.`;
}

/**
 * Coordinates revisiting previously skipped context size answers with late
 * agent reports arriving mid-edit. Connects the skipped list, late report
 * editor review, and active source explanation without issuing automatic
 * prompts or touching live systems.
 */
export function createSkippedContextLateMeasurement(
  options: SkippedContextLateMeasurementOptions,
): SkippedContextLateMeasurementController {
  const suppliedKeys = deduplicateKeys(options.keys);
  const suppliedIds = new Set(suppliedKeys.map(keyId));
  const store = options.store;

  const skippedReturn = createSkippedContextReturn({
    keys: suppliedKeys,
    store,
  });

  // Track latest report, phase, and chronological observations per exact key.
  const latestReports = new Map<string, Readonly<ContextReport>>();
  const latestPhases = new Map<string, Measured["phase"]>();
  const observations: ContextReportObservation[] = [];

  if (options.initialObservations !== undefined) {
    for (const obs of options.initialObservations) {
      if (!isValidKey(obs.key)) continue;
      const copiedKey = copyKey(obs.key);
      const copiedReport = copyReport(obs.report);
      observations.push(
        Object.freeze({
          key: copiedKey,
          phase: obs.phase,
          report: copiedReport,
          ...(obs.label === undefined ? {} : { label: obs.label }),
          ...(obs.timestamp === undefined ? {} : { timestamp: obs.timestamp }),
          ...(obs.items === undefined ? {} : { items: obs.items }),
        }),
      );
      const id = keyId(copiedKey);
      latestReports.set(id, copiedReport);
      latestPhases.set(id, obs.phase);
    }
  }

  if (options.initialReports !== undefined) {
    for (const entry of options.initialReports) {
      if (!isValidKey(entry.key)) continue;
      const copiedKey = copyKey(entry.key);
      const copiedReport = copyReport(entry.report);
      const phase: Measured["phase"] = entry.phase ?? "mid-session";
      const id = keyId(copiedKey);
      latestReports.set(id, copiedReport);
      latestPhases.set(id, phase);
      observations.push(
        Object.freeze({
          key: copiedKey,
          phase,
          report: copiedReport,
          ...(entry.label === undefined ? {} : { label: entry.label }),
          ...(entry.timestamp === undefined
            ? {}
            : { timestamp: entry.timestamp }),
        }),
      );
    }
  }

  let currentSkipped: SkippedContextReturnState | null = null;
  let editingKey: Readonly<ContextKey> | null = null;
  let editingSaved: ContextSizeAnswer | null = null;
  let editingDraft: DraftBinding | null = null;
  let editingPreviousReport: Readonly<ContextReport> | null = null;
  let editingCurrentReport: Readonly<ContextReport> = EMPTY_REPORT;
  let editingPhase: Measured["phase"] = "mid-session";
  let editingPromptState: ContextPromptState | null = null;
  let lastFocusedKey: Readonly<ContextKey> | null = null;
  let lastState: SkippedContextLateMeasurementState | null = null;

  const promptFlow = createContextPromptFlow(store);

  function clearEditing(): void {
    editingKey = null;
    editingSaved = null;
    editingDraft = null;
    editingPreviousReport = null;
    editingCurrentReport = EMPTY_REPORT;
    editingPhase = "mid-session";
    editingPromptState = null;
  }

  function buildListState(
    skipped: SkippedContextReturnState,
    options?: {
      cancelled?: boolean;
      problem?: string | null;
      notice?: string | null;
      focusKey?: Readonly<ContextKey> | null;
      focusSaved?: ContextSizeAnswer | null;
    },
  ): SkippedContextLateMeasurementState {
    const focusKey = options?.focusKey ?? lastFocusedKey;
    const focusId = focusKey === null ? null : keyId(focusKey);
    const focusReport =
      focusId === null ? null : (latestReports.get(focusId) ?? EMPTY_REPORT);
    const focusPhase =
      focusId === null
        ? "mid-session"
        : (latestPhases.get(focusId) ?? "mid-session");
    const focusSaved =
      options?.focusSaved !== undefined ? options.focusSaved : skipped.saved;

    const activeSource =
      focusKey !== null && focusSaved !== null
        ? analyzeContextAnswerActiveSource({
            key: focusKey,
            saved: focusSaved,
            observations,
          })
        : null;

    let freeSpaceLabel = skipped.freeSpaceLabel;
    let estimate = skipped.estimate;
    if (focusKey !== null && focusReport !== null && focusSaved !== null) {
      if (focusReport.freeSpace !== null && focusPhase === "mid-session") {
        estimate = false;
        freeSpaceLabel = freeSpaceText(focusReport.freeSpace, false);
      } else if (focusReport.totalWindow !== null) {
        estimate = focusPhase === "mid-session";
        freeSpaceLabel = freeSpaceText(focusReport.totalWindow, estimate);
      } else if (focusSaved.state === "set") {
        estimate = true;
        freeSpaceLabel = freeSpaceText(focusSaved.tokens, true);
      } else {
        estimate = true;
        freeSpaceLabel = freeSpaceText(null, true);
      }
    }

    const activeSourceSummary =
      focusKey !== null && focusSaved !== null && focusReport !== null
        ? describeActiveSource(
            focusKey,
            focusReport,
            focusSaved,
            estimate,
            freeSpaceLabel,
            focusPhase,
          )
        : activeSourceSummaryForList(
            skipped,
            focusKey,
            focusReport,
            focusPhase,
          );

    const problem =
      options?.problem !== undefined ? options.problem : skipped.problem;
    const notice =
      options?.notice !== undefined ? options.notice : skipped.notice;
    const cancelled = options?.cancelled === true;

    const body: ViewNode[] = [
      el("p", { "data-role": "active-source-summary" }, activeSourceSummary),
      ...skipped.view.body,
    ];
    if (activeSource !== null) {
      body.push(...activeSource.nodes);
    }

    const view: PickerView = {
      title: skipped.view.title,
      body,
      announcement: problem ?? notice ?? skipped.view.announcement ?? null,
    };

    const state: SkippedContextLateMeasurementState = Object.freeze({
      mode: skipped.mode,
      skipped,
      entries: skipped.entries,
      unansweredKeys: skipped.unansweredKeys,
      activeKey: skipped.activeKey,
      draft: null,
      currentReport: focusReport,
      previousReport: null,
      lateReportReview: null,
      activeSource,
      activeSourceSummary,
      estimate,
      freeSpaceLabel,
      shouldPrompt: false,
      cancelled,
      problem,
      notice,
      view,
    });
    lastState = state;
    return state;
  }

  function buildEditingState(
    skipped: SkippedContextReturnState,
    options?: {
      problem?: string | null;
      notice?: string | null;
    },
  ): SkippedContextLateMeasurementState {
    if (
      editingKey === null ||
      editingSaved === null ||
      editingDraft === null ||
      editingPromptState === null
    ) {
      return buildListState(skipped, options);
    }

    const reviewInput = {
      state: editingPromptState,
      draft: editingDraft.text,
      ...(editingPreviousReport === null
        ? {}
        : { previousReport: editingPreviousReport }),
    };
    const lateReportReview = summarizeLateReportEdit(reviewInput);
    const reviewView = contextEditorLateReportReview(reviewInput);

    const activeSource = analyzeContextAnswerActiveSource({
      key: editingKey,
      saved: editingSaved,
      proposed: { tokens: [editingDraft.text] },
      observations,
    });

    const estimate = editingPromptState.estimate;
    const freeSpaceLabel = editingPromptState.freeSpaceLabel;
    const activeSourceSummary = describeActiveSource(
      editingKey,
      editingCurrentReport,
      editingSaved,
      estimate,
      freeSpaceLabel,
      editingPhase,
    );

    const problem =
      options?.problem !== undefined ? options.problem : skipped.problem;
    const notice =
      options?.notice !== undefined ? options.notice : skipped.notice;

    const body: ViewNode[] = [];
    if (problem !== null) {
      body.push(el("p", { class: "error" }, problem));
    }
    if (notice !== null) {
      body.push(el("p", {}, notice));
    }

    body.push(
      el("p", { "data-role": "active-source-summary" }, activeSourceSummary),
    );
    body.push(
      el(
        "p",
        {
          "data-draft-agent": editingDraft.key.agent,
          "data-draft-model": editingDraft.key.model,
        },
        `Draft bound to ${editingDraft.key.agent} / ${editingDraft.key.model}: ${editingDraft.text === "" ? "(empty)" : editingDraft.text}`,
      ),
    );
    body.push(...reviewView.body);
    body.push(...activeSource.nodes);
    body.push(
      actionForm(
        SAVE_CONTEXT_SIZE_ACTION,
        { agent: editingKey.agent, model: editingKey.model },
        el("label", {}, "Context size (tokens)"),
        el("input", {
          type: "text",
          name: "tokens",
          value: editingDraft.text,
        }),
        el("button", { type: "submit" }, "Save context size"),
      ),
    );
    body.push(
      actionForm(
        SKIP_CONTEXT_SIZE_ACTION,
        { agent: editingKey.agent, model: editingKey.model },
        el("button", { type: "submit" }, "Keep as Not sure"),
      ),
    );
    body.push(
      actionForm(
        CANCEL_SKIPPED_EDIT_ACTION,
        { agent: editingKey.agent, model: editingKey.model },
        el("button", { type: "submit" }, "Cancel and return"),
      ),
    );

    const announcement =
      problem ?? reviewView.announcement ?? notice ?? skipped.view.announcement;

    const state: SkippedContextLateMeasurementState = Object.freeze({
      mode: "editing",
      skipped,
      entries: skipped.entries,
      unansweredKeys: skipped.unansweredKeys,
      activeKey: editingKey,
      draft: Object.freeze({
        key: editingDraft.key,
        text: editingDraft.text,
      }),
      currentReport: editingCurrentReport,
      previousReport: editingPreviousReport,
      lateReportReview,
      activeSource,
      activeSourceSummary,
      estimate,
      freeSpaceLabel,
      shouldPrompt: false,
      cancelled: false,
      problem,
      notice,
      view: {
        title: reviewView.title,
        body,
        announcement,
      },
    });
    lastState = state;
    return state;
  }

  async function openForEdit(
    key: ContextKey,
  ): Promise<SkippedContextLateMeasurementState> {
    const skipped = await skippedReturn.select(key);
    currentSkipped = skipped;
    if (skipped.mode !== "editing" || skipped.activeKey === null) {
      clearEditing();
      return buildListState(skipped);
    }

    const boundKey = copyKey(skipped.activeKey);
    const id = keyId(boundKey);
    const saved =
      skipped.saved === null
        ? Object.freeze({ state: "skipped" as const })
        : copyAnswer(skipped.saved);
    const report = latestReports.get(id) ?? EMPTY_REPORT;
    const phase = latestPhases.get(id) ?? "mid-session";

    editingKey = boundKey;
    editingSaved = saved;
    editingDraft = Object.freeze({ key: boundKey, text: "" });
    editingPreviousReport = null;
    editingCurrentReport = report;
    editingPhase = phase;
    lastFocusedKey = boundKey;

    const promptState = await promptFlow.open({
      key: boundKey,
      report,
      personPresent: false,
      phase,
    });
    editingPromptState = promptState;

    return buildEditingState(skipped);
  }

  function applyDraftUpdate(
    draft: string,
    targetKey?: ContextKey,
  ): SkippedContextLateMeasurementState {
    if (
      currentSkipped === null ||
      editingKey === null ||
      editingDraft === null ||
      editingPromptState === null
    ) {
      if (lastState !== null) {
        const problem = "No skipped context size form is open.";
        const state: SkippedContextLateMeasurementState = Object.freeze({
          ...lastState,
          problem,
          notice: null,
          shouldPrompt: false,
          view: {
            title: lastState.view.title,
            body: [
              el("p", { class: "error" }, problem),
              ...lastState.view.body,
            ],
            announcement: problem,
          },
        });
        lastState = state;
        return state;
      }
      throw new Error("No skipped context size form is open.");
    }

    if (targetKey !== undefined && !sameKey(targetKey, editingKey)) {
      return buildEditingState(currentSkipped, {
        problem: "This draft does not match the active agent and model.",
        notice: null,
      });
    }

    editingDraft = Object.freeze({
      key: editingKey,
      text: draft,
    });

    return buildEditingState(currentSkipped, {
      problem: null,
      notice: null,
    });
  }

  return {
    async open(
      notice?: string | null,
    ): Promise<SkippedContextLateMeasurementState> {
      clearEditing();
      const skipped = await skippedReturn.open(notice);
      currentSkipped = skipped;
      return buildListState(skipped);
    },

    async select(key: ContextKey): Promise<SkippedContextLateMeasurementState> {
      return openForEdit(key);
    },

    updateDraft(
      draft: string,
      targetKey?: ContextKey,
    ): SkippedContextLateMeasurementState {
      return applyDraftUpdate(draft, targetKey);
    },

    async receiveReport(
      input: ReportArrivalInput,
    ): Promise<SkippedContextLateMeasurementState> {
      if (!isValidKey(input.key)) {
        if (currentSkipped !== null && editingKey !== null) {
          return buildEditingState(currentSkipped, {
            problem: "Report ignored: agent and model must not be blank.",
            notice: null,
          });
        }
        const skipped = currentSkipped ?? (await skippedReturn.open());
        currentSkipped = skipped;
        return buildListState(skipped, {
          problem: "Report ignored: agent and model must not be blank.",
          notice: null,
        });
      }

      const key = copyKey(input.key);
      const id = keyId(key);
      const phase: Measured["phase"] = input.phase ?? "mid-session";
      const report = copyReport(input.report);
      const priorReport = latestReports.get(id) ?? EMPTY_REPORT;

      latestReports.set(id, report);
      latestPhases.set(id, phase);
      observations.push(
        Object.freeze({
          key,
          phase,
          report,
          ...(input.label === undefined ? {} : { label: input.label }),
          ...(input.timestamp === undefined
            ? {}
            : { timestamp: input.timestamp }),
        }),
      );

      // If editing this exact (agent, model) pair, keep the draft and refresh
      // the late-report review and active-source explanation without writing.
      if (
        editingKey !== null &&
        editingPromptState !== null &&
        currentSkipped !== null
      ) {
        if (sameKey(key, editingKey)) {
          editingPreviousReport = priorReport;
          editingCurrentReport = report;
          editingPhase = phase;
          editingPromptState = promptFlow.refresh({
            key: editingKey,
            report,
            personPresent: false,
            phase,
          });
          return buildEditingState(currentSkipped, {
            problem: null,
            notice: null,
          });
        }

        // Report belongs to a different agent or model (even if it shares the
        // same model label). Keep the active draft, review, and source intact.
        return buildEditingState(currentSkipped, {
          problem: null,
          notice: null,
        });
      }

      const skipped = currentSkipped ?? (await skippedReturn.open());
      currentSkipped = skipped;
      if (lastFocusedKey !== null && sameKey(key, lastFocusedKey)) {
        let latestSaved: ContextSizeAnswer | null = null;
        try {
          latestSaved = await store.get(key);
        } catch {
          latestSaved = null;
        }
        return buildListState(skipped, {
          focusKey: key,
          focusSaved: latestSaved,
        });
      }
      return buildListState(skipped);
    },

    async cancel(): Promise<SkippedContextLateMeasurementState> {
      const cancelledKey = editingKey;
      clearEditing();
      const skipped = await skippedReturn.back();
      currentSkipped = skipped;
      const notice =
        cancelledKey === null
          ? "Returned to skipped pairs without saving."
          : `Cancelled editing ${cancelledKey.agent} / ${cancelledKey.model}. Draft discarded and no new prompt will open.`;
      return buildListState(skipped, {
        cancelled: true,
        notice,
        problem: null,
        focusKey: cancelledKey,
        focusSaved:
          cancelledKey === null ? null : Object.freeze({ state: "skipped" }),
      });
    },

    async back(): Promise<SkippedContextLateMeasurementState> {
      return this.cancel();
    },

    async correct(
      key: ContextKey,
      tokens: number | string,
    ): Promise<SkippedContextLateMeasurementState> {
      if (!isValidKey(key) || !suppliedIds.has(keyId(key))) {
        const skipped = currentSkipped ?? (await skippedReturn.open());
        currentSkipped = skipped;
        return buildListState(skipped, {
          problem: "This agent and model pair is not in the known list.",
          notice: null,
        });
      }

      const checked = readContextSize({ tokens: [String(tokens)] });
      if (!checked.ok) {
        if (
          editingKey !== null &&
          currentSkipped !== null &&
          sameKey(key, editingKey)
        ) {
          return buildEditingState(currentSkipped, {
            problem: checked.message,
            notice: null,
          });
        }
        const skipped = currentSkipped ?? (await skippedReturn.open());
        currentSkipped = skipped;
        return buildListState(skipped, {
          problem: checked.message,
          notice: null,
        });
      }

      const copiedKey = copyKey(key);
      try {
        await store.set(copiedKey, checked.tokens);
      } catch {
        const skipped = currentSkipped ?? (await skippedReturn.open());
        currentSkipped = skipped;
        return buildListState(skipped, {
          problem: "Could not save context size. Previous value was kept.",
          notice: null,
        });
      }

      clearEditing();
      lastFocusedKey = copiedKey;
      const savedAnswer: ContextSizeAnswer = Object.freeze({
        state: "set",
        tokens: checked.tokens,
      });
      const skipped = await skippedReturn.open(
        `Saved ${checked.tokens} tokens (estimate) for ${copiedKey.agent} / ${copiedKey.model}.`,
      );
      currentSkipped = skipped;
      return buildListState(skipped, {
        focusKey: copiedKey,
        focusSaved: savedAnswer,
        problem: null,
        notice: `Saved ${checked.tokens} tokens (estimate) for ${copiedKey.agent} / ${copiedKey.model}.`,
      });
    },

    async handle(
      values: ActionValues,
    ): Promise<SkippedContextLateMeasurementState> {
      const action = singleValue(values, "action");

      if (
        action === CANCEL_SKIPPED_EDIT_ACTION ||
        action === BACK_TO_SKIPPED_CONTEXT_SIZES_ACTION
      ) {
        return this.cancel();
      }

      if (action === UPDATE_SKIPPED_DRAFT_ACTION) {
        const draft = singleValue(values, "tokens") ?? "";
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        const targetKey =
          agent !== undefined && model !== undefined
            ? { agent, model }
            : undefined;
        return applyDraftUpdate(draft, targetKey);
      }

      if (action === CORRECT_CONTEXT_SIZE_ACTION) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        const tokens = singleValue(values, "tokens");
        if (
          agent === undefined ||
          model === undefined ||
          tokens === undefined
        ) {
          const skipped = currentSkipped ?? (await skippedReturn.open());
          currentSkipped = skipped;
          return buildListState(skipped, {
            problem:
              "Agent, model, and context size must be specified to apply a correction.",
            notice: null,
          });
        }
        return this.correct({ agent, model }, tokens);
      }

      if (action === EDIT_SKIPPED_CONTEXT_SIZE_ACTION) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        if (agent === undefined || model === undefined) {
          const skipped = currentSkipped ?? (await skippedReturn.open());
          currentSkipped = skipped;
          return buildListState(skipped, {
            problem:
              "Agent and model must be specified to edit a skipped pair.",
            notice: null,
          });
        }
        return openForEdit({ agent, model });
      }

      if (
        editingKey !== null &&
        currentSkipped !== null &&
        (action === SAVE_CONTEXT_SIZE_ACTION ||
          action === SKIP_CONTEXT_SIZE_ACTION)
      ) {
        const agent = singleValue(values, "agent");
        const model = singleValue(values, "model");
        if (agent !== editingKey.agent || model !== editingKey.model) {
          return buildEditingState(currentSkipped, {
            problem:
              "This answer does not match the displayed agent and model.",
            notice: null,
          });
        }

        const savedKey = editingKey;
        const skipped = await skippedReturn.handle(values);
        currentSkipped = skipped;

        if (skipped.mode === "editing") {
          return buildEditingState(skipped, {
            problem: skipped.problem,
            notice: skipped.notice,
          });
        }

        clearEditing();
        lastFocusedKey = savedKey;
        return buildListState(skipped, {
          focusKey: savedKey,
          focusSaved: skipped.saved,
        });
      }

      const skipped = await skippedReturn.handle(values);
      currentSkipped = skipped;
      if (skipped.mode === "editing") {
        return buildEditingState(skipped);
      }
      clearEditing();
      return buildListState(skipped);
    },
  };
}
