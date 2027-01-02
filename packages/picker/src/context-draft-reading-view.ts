import type { ContextKey } from "../../core/src/context-size-setting.ts";
import {
  explainContextAnswerReportDifference,
  type ContextAnswerReportDifference,
} from "./context-answer-report-difference.ts";
import { contextAnswerWindowConfusion } from "./context-answer-window-confusion.ts";
import type { ContextPromptState } from "./context-prompt-flow.ts";
import { readContextSize, type ContextSizeView } from "./context-size-view.ts";
import { el, type ActionValues, type ViewNode } from "./picker-view.ts";

export type ContextDraftReadingViewInput = {
  readonly state: ContextPromptState;
  readonly draft: ActionValues;
  readonly reportKey?: ContextKey;
};

function sameKey(a: ContextKey, b: ContextKey): boolean {
  return a.agent === b.agent && a.model === b.model;
}

function formatActiveSource(
  explanation: ContextAnswerReportDifference,
): string {
  switch (explanation.usedSource) {
    case "reported-free-space":
      return explanation.usedTokens === null
        ? "Active source: current free-space report."
        : `Active source: current free-space report (${explanation.usedTokens} tokens).`;
    case "reported-total-window":
      return explanation.usedTokens === null
        ? "Active source: reported total window."
        : explanation.estimate
          ? `Active source: reported total window (${explanation.usedTokens} tokens); inferred free space is an estimate.`
          : `Active source: reported total window (${explanation.usedTokens} tokens).`;
    case "saved-answer":
      return explanation.usedTokens === null
        ? "Active source: saved answer (estimate)."
        : `Active source: saved answer (${explanation.usedTokens} tokens, estimate).`;
    case "none":
      return "Active source: none (no context size available).";
  }
}

function describeSavedAnswer(state: ContextPromptState): string {
  if (state.saved.state === "set") {
    return `${state.saved.tokens} tokens (estimate, saved answer)`;
  }
  if (state.saved.state === "skipped") {
    return "Skipped (no saved answer)";
  }
  return "Not set yet";
}

function describeDraft(draft: ActionValues): string {
  const checked = readContextSize(draft);
  if (checked.ok) {
    return `${checked.tokens} tokens (estimate, unsaved draft)`;
  }
  const entries = draft.tokens;
  if (entries === undefined || entries.length === 0) {
    return "No draft entered";
  }
  if (entries.length === 1 && (entries[0] ?? "").trim() === "") {
    return "No draft entered";
  }
  return `Invalid draft (${checked.message})`;
}

/**
 * Composes `explainContextAnswerReportDifference` and
 * `contextAnswerWindowConfusion` around an existing context editor view so a
 * person can distinguish their unsaved draft, the saved answer, and the
 * current free-space report without duplicating forms or changing settings.
 *
 * Returns `null` when `state.view` is closed. Never mutates `state` or saves.
 */
export function contextDraftReadingView(
  input: ContextDraftReadingViewInput,
): ContextSizeView | null {
  const { state, draft } = input;
  if (state.view === null) return null;

  const reportKey = input.reportKey ?? state.key;
  const matchesKey = sameKey(state.key, reportKey);
  const reportedFreeSpace =
    state.context.measurement?.freeSpace ?? state.report.freeSpace;

  const explanation = explainContextAnswerReportDifference(state);
  const confusion = contextAnswerWindowConfusion({
    key: state.key,
    reportKey,
    reportedFreeSpace,
    draft,
  });

  const summaryChildren: ViewNode[] = [
    el("p", {}, el("strong", {}, formatActiveSource(explanation))),
    el(
      "dl",
      {},
      el("dt", {}, "Draft full context window (unsaved)"),
      el("dd", {}, describeDraft(draft)),
      el("dt", {}, "Saved full-window answer"),
      el("dd", {}, describeSavedAnswer(state)),
      el("dt", {}, "Current free-space report"),
      el(
        "dd",
        {},
        matchesKey
          ? reportedFreeSpace === null
            ? "Not reported"
            : `${reportedFreeSpace} tokens (current free-space report)`
          : "Not shown (report belongs to a different agent or model)",
      ),
    ),
    el("p", {}, explanation.headline),
    ...explanation.details.map((line) => el("p", {}, line)),
  ];

  const nodes: ViewNode[] = [
    el(
      "section",
      {
        "aria-label": "Draft, saved answer, and free-space report",
        "data-active-source": explanation.usedSource,
        "data-report-status": explanation.status,
        "data-report-matches-key": matchesKey ? "true" : "false",
      },
      ...summaryChildren,
    ),
  ];

  if (confusion !== null) {
    nodes.push(
      el(
        "section",
        {
          "aria-label": confusion.title,
          "data-draft-comparison": "shown",
        },
        ...confusion.body,
      ),
    );
  }

  return {
    title: state.view.title,
    ...(state.view.attempted === undefined
      ? {}
      : { attempted: { ...state.view.attempted } }),
    body: [...state.view.body, ...nodes],
    announcement: state.view.announcement,
  };
}
