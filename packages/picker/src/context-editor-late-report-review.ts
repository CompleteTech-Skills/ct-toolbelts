import type { ContextReport } from "../../core/src/available-context.ts";
import { freeSpaceText } from "../../core/src/context-size-setting.ts";
import {
  contextAnswerReportNodes,
  explainContextAnswerReportDifference,
} from "./context-answer-report-difference.ts";
import type { ContextPromptState } from "./context-prompt-flow.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type LateReportStatus =
  | "arrived"
  | "disappeared"
  | "changed"
  | "active"
  | "free-space-only"
  | "absent";

export type DraftStatus = "empty" | "incomplete" | "candidate";

export type ContextEditorLateReportReviewInput = {
  readonly state: ContextPromptState;
  readonly draft: string;
  readonly previousReport?: ContextReport;
};

export type ContextEditorLateReportSummary = {
  readonly agent: string;
  readonly model: string;
  readonly reportStatus: LateReportStatus;
  readonly draftText: string;
  readonly draftStatus: DraftStatus;
  readonly savedFallbackLabel: string;
  readonly reportedWindowLabel: string;
  readonly reportedFreeSpaceLabel: string;
  readonly appliesNow: string;
  readonly ifReportingStops: string;
  readonly draftNote: string;
  readonly freeSpaceLabel: string;
};

function classifyReport(
  current: ContextReport,
  previous?: ContextReport,
): LateReportStatus {
  if (previous !== undefined) {
    if (previous.totalWindow === null && current.totalWindow !== null) {
      return "arrived";
    }
    if (previous.totalWindow !== null && current.totalWindow === null) {
      return "disappeared";
    }
    if (
      previous.totalWindow !== null &&
      current.totalWindow !== null &&
      previous.totalWindow !== current.totalWindow
    ) {
      return "changed";
    }
  }
  if (current.totalWindow !== null) return "active";
  if (current.freeSpace !== null) return "free-space-only";
  return "absent";
}

function describeReportStatus(
  status: LateReportStatus,
  agent: string,
  model: string,
  current: ContextReport,
): string {
  switch (status) {
    case "arrived":
      return `A reported context window (${current.totalWindow} tokens) arrived for ${agent} / ${model} while you were typing.`;
    case "disappeared":
      return `The reported context window disappeared for ${agent} / ${model} while you were typing.`;
    case "changed":
      return `The reported context window changed to ${current.totalWindow} tokens for ${agent} / ${model} while you were typing.`;
    case "active":
      return `A reported context window (${current.totalWindow} tokens) is active for ${agent} / ${model}.`;
    case "free-space-only":
      return `Only free space is reported for ${agent} / ${model}; no total context window was reported.`;
    case "absent":
      return `No context window is currently reported for ${agent} / ${model}.`;
  }
}

function describeDraft(draft: string): {
  status: DraftStatus;
  note: string;
} {
  if (draft.trim() === "") {
    return {
      status: "empty",
      note: "Your draft is empty and is not treated as a measurement.",
    };
  }
  const checked = readContextSize({ tokens: [draft] });
  if (!checked.ok) {
    return {
      status: "incomplete",
      note: `Your draft is preserved as text and is not treated as a measurement. (${checked.message})`,
    };
  }
  return {
    status: "candidate",
    note: "Your draft is preserved as text and is not saved or treated as a measurement.",
  };
}

function describeSavedFallback(state: ContextPromptState): string {
  if (state.saved.state === "set") {
    return `${state.saved.tokens} tokens (estimate)`;
  }
  if (state.saved.state === "skipped") {
    return "Skipped (no saved context size)";
  }
  return "Not set yet (unanswered)";
}

function describeAppliesNow(
  comparison: ReturnType<typeof explainContextAnswerReportDifference>,
): string {
  const { usedSource, usedTokens, estimate } = comparison;
  switch (usedSource) {
    case "reported-total-window":
      return usedTokens === null
        ? "Applies now: reported total window."
        : estimate
          ? `Applies now: reported total window (${usedTokens} tokens); inferred free space is an estimate.`
          : `Applies now: reported total window (${usedTokens} tokens).`;
    case "reported-free-space":
      return usedTokens === null
        ? "Applies now: reported free space."
        : `Applies now: reported free space (${usedTokens} tokens${estimate ? ", estimate" : ""}).`;
    case "saved-answer":
      return usedTokens === null
        ? "Applies now: saved fallback (estimate)."
        : `Applies now: saved fallback (${usedTokens} tokens, estimate).`;
    case "none":
      return "Applies now: none (capacity is unknown).";
  }
}

function describeIfReportingStops(state: ContextPromptState): string {
  const target = `${state.key.agent} / ${state.key.model}`;
  if (state.saved.state === "set") {
    return `If reporting stops: saved fallback (${state.saved.tokens} tokens, estimate) would apply for ${target}. Your in-progress draft is not saved and would not apply.`;
  }
  if (state.saved.state === "skipped") {
    return `If reporting stops: no saved fallback would apply because this prompt was skipped for ${target}; capacity would be unknown. Your in-progress draft is not saved.`;
  }
  return `If reporting stops: no saved fallback would apply because this prompt is unanswered for ${target}; capacity would be unknown. Your in-progress draft is not saved.`;
}

/**
 * Derives a read-only summary for an in-progress context size edit when a real
 * window report may have arrived, changed, or disappeared while typing.
 */
export function summarizeLateReportEdit(
  input: ContextEditorLateReportReviewInput,
): ContextEditorLateReportSummary {
  const { state, draft, previousReport } = input;
  const { agent, model } = state.key;
  const reportStatus = classifyReport(state.report, previousReport);
  const draftInfo = describeDraft(draft);
  const comparison = explainContextAnswerReportDifference(state);
  const reportedWindowLabel =
    state.report.totalWindow === null
      ? "Not reported"
      : `${state.report.totalWindow} tokens`;
  const reportedFreeSpaceLabel =
    state.report.freeSpace === null
      ? "Not reported"
      : freeSpaceText(state.report.freeSpace, state.estimate);

  return Object.freeze({
    agent,
    model,
    reportStatus,
    draftText: draft,
    draftStatus: draftInfo.status,
    savedFallbackLabel: describeSavedFallback(state),
    reportedWindowLabel,
    reportedFreeSpaceLabel,
    appliesNow: describeAppliesNow(comparison),
    ifReportingStops: describeIfReportingStops(state),
    draftNote: draftInfo.note,
    freeSpaceLabel: state.freeSpaceLabel,
  });
}

/**
 * Renders a read-only picker view separating the in-progress draft, saved
 * fallback, and currently reported size for the active agent and model.
 * Reuses existing prompt comparison helpers and never mutates settings.
 */
export function contextEditorLateReportReview(
  input: ContextEditorLateReportReviewInput,
): PickerView {
  const summary = summarizeLateReportEdit(input);
  const statusHeadline = describeReportStatus(
    summary.reportStatus,
    summary.agent,
    summary.model,
    input.state.report,
  );
  const draftDisplay = summary.draftText === "" ? "(empty)" : summary.draftText;

  const body: ViewNode[] = [
    el("p", {}, `Review for ${summary.agent} / ${summary.model}.`),
    el(
      "section",
      {
        "aria-label": "In-progress edit and report status",
        "data-report-transition": summary.reportStatus,
      },
      el("p", {}, el("strong", {}, statusHeadline)),
      el(
        "dl",
        {},
        el("dt", {}, "Draft (not saved)"),
        el("dd", {}, el("code", {}, draftDisplay)),
        el("dt", {}, "Saved fallback"),
        el("dd", {}, summary.savedFallbackLabel),
        el("dt", {}, "Reported total window"),
        el("dd", {}, summary.reportedWindowLabel),
        el("dt", {}, "Reported free space"),
        el("dd", {}, summary.reportedFreeSpaceLabel),
      ),
      el("p", {}, summary.draftNote),
      el("p", {}, summary.appliesNow),
      el("p", {}, summary.ifReportingStops),
    ),
    ...contextAnswerReportNodes(input.state),
  ];

  const announcement =
    summary.reportStatus === "arrived" ||
    summary.reportStatus === "disappeared" ||
    summary.reportStatus === "changed"
      ? `${statusHeadline} ${summary.appliesNow}`
      : null;

  return {
    title: "Context size edit review",
    body,
    announcement,
  };
}
