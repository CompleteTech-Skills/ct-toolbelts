import type { ContextKey } from "../../core/src/context-size-setting.ts";
import type { ContextPromptState } from "./context-prompt-flow.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type ContextAnswerReportStatus =
  | "differs"
  | "matches"
  | "free-space-only"
  | "saved-only"
  | "skipped"
  | "unasked";

export type ContextAnswerUsedSource =
  "reported-total-window" | "reported-free-space" | "saved-answer" | "none";

export type ContextAnswerReportDifference = {
  readonly key: Readonly<ContextKey>;
  readonly status: ContextAnswerReportStatus;
  readonly differsFromSaved: boolean;
  readonly comparedToSaved: boolean;
  readonly savedState: ContextPromptState["saved"]["state"];
  readonly savedTokens: number | null;
  readonly reportedTotalWindow: number | null;
  readonly reportedFreeSpace: number | null;
  readonly usedSource: ContextAnswerUsedSource;
  readonly usedTokens: number | null;
  readonly chosenTokens: number | null;
  readonly chosenEstimate: boolean | null;
  readonly contextBasis: ContextPromptState["context"]["available"]["basis"];
  readonly estimate: boolean;
  readonly freeSpaceLabel: string;
  readonly headline: string;
  readonly details: readonly string[];
};

function formatTokens(tokens: number): string {
  return `${tokens} tokens`;
}

function resolveUsed(state: ContextPromptState): {
  source: ContextAnswerUsedSource;
  tokens: number | null;
} {
  if (state.context.available.basis === "free-space") {
    return {
      source: "reported-free-space",
      tokens: state.context.measurement?.freeSpace ?? state.report.freeSpace,
    };
  }
  if (state.report.totalWindow !== null) {
    return {
      source: "reported-total-window",
      tokens: state.report.totalWindow,
    };
  }
  if (state.saved.state === "set") {
    return {
      source: "saved-answer",
      tokens: state.saved.tokens,
    };
  }
  return { source: "none", tokens: null };
}

function activeUsageSentence(
  state: ContextPromptState,
  used: { source: ContextAnswerUsedSource; tokens: number | null },
): string {
  switch (used.source) {
    case "reported-total-window": {
      const value =
        used.tokens === null
          ? "the reported total window"
          : formatTokens(used.tokens);
      return state.estimate
        ? `The existing flow uses the reported total window (${value}); inferred free space is shown as an estimate.`
        : `The existing flow uses the reported total window (${value}).`;
    }
    case "reported-free-space": {
      const value =
        used.tokens === null
          ? "the reported free space"
          : formatTokens(used.tokens);
      return `The existing flow uses the reported free-space reading (${value}).`;
    }
    case "saved-answer": {
      const value =
        used.tokens === null ? "the saved answer" : formatTokens(used.tokens);
      return state.estimate
        ? `The existing flow uses the saved answer (${value}) as an estimate.`
        : `The existing flow uses the saved answer (${value}).`;
    }
    case "none":
      return "The existing flow has no context size to use.";
  }
}

/**
 * Derives a read-only explanation comparing a saved context-size answer to the
 * agent's current report in `ContextPromptState`.
 *
 * A reported `freeSpace` reading is never compared against a saved total window.
 */
export function explainContextAnswerReportDifference(
  state: ContextPromptState,
): ContextAnswerReportDifference {
  const key = Object.freeze({
    agent: state.key.agent,
    model: state.key.model,
  });
  const savedState = state.saved.state;
  const savedTokens = state.saved.state === "set" ? state.saved.tokens : null;
  const reportedTotalWindow = state.report.totalWindow;
  const reportedFreeSpace = state.report.freeSpace;
  const used = resolveUsed(state);
  const chosenTokens = state.chosen?.tokens ?? null;
  const chosenEstimate = state.chosen?.estimate ?? null;
  const contextBasis = state.context.available.basis;
  const estimate = state.estimate;
  const freeSpaceLabel = state.freeSpaceLabel;

  let status: ContextAnswerReportStatus;
  let differsFromSaved = false;
  let comparedToSaved = false;
  let headline: string;
  const details: string[] = [];

  if (savedState === "set" && savedTokens !== null) {
    if (reportedTotalWindow !== null) {
      comparedToSaved = true;
      if (reportedTotalWindow !== savedTokens) {
        status = "differs";
        differsFromSaved = true;
        headline = `Reported total window (${formatTokens(reportedTotalWindow)}) differs from saved answer (${formatTokens(savedTokens)}).`;
        details.push(activeUsageSentence(state, used));
        if (
          used.source === "reported-free-space" &&
          reportedFreeSpace !== null
        ) {
          details.push(
            `Reported free space (${formatTokens(reportedFreeSpace)}) is not compared to the saved total window (${formatTokens(savedTokens)}).`,
          );
        }
        details.push(
          `Saved answer (${formatTokens(savedTokens)}) is kept for ${key.agent} / ${key.model} if reporting stops.`,
        );
      } else {
        status = "matches";
        headline = `Reported total window (${formatTokens(reportedTotalWindow)}) matches saved answer (${formatTokens(savedTokens)}).`;
        details.push(activeUsageSentence(state, used));
        if (
          used.source === "reported-free-space" &&
          reportedFreeSpace !== null
        ) {
          details.push(
            `Reported free space (${formatTokens(reportedFreeSpace)}) is not compared to the saved total window (${formatTokens(savedTokens)}).`,
          );
        }
        details.push(
          `Saved answer (${formatTokens(savedTokens)}) is kept for ${key.agent} / ${key.model} if reporting stops.`,
        );
      }
    } else if (reportedFreeSpace !== null) {
      status = "free-space-only";
      headline = `Agent reported free space (${formatTokens(reportedFreeSpace)}) without a total window.`;
      details.push(
        `Free space (${formatTokens(reportedFreeSpace)}) is not compared to the saved total window (${formatTokens(savedTokens)}).`,
      );
      details.push(activeUsageSentence(state, used));
      details.push(
        `Saved answer (${formatTokens(savedTokens)}) is kept for ${key.agent} / ${key.model} if reporting stops.`,
      );
    } else {
      status = "saved-only";
      headline = `No total window reported; using saved answer (${formatTokens(savedTokens)}).`;
      details.push(activeUsageSentence(state, used));
      details.push(
        `Saved answer (${formatTokens(savedTokens)}) is kept for ${key.agent} / ${key.model}.`,
      );
    }
  } else if (savedState === "skipped") {
    status = "skipped";
    if (reportedTotalWindow !== null) {
      headline = `Saved answer skipped; agent reports total window (${formatTokens(reportedTotalWindow)}).`;
    } else if (reportedFreeSpace !== null) {
      headline = `Saved answer skipped; agent reports free space (${formatTokens(reportedFreeSpace)}) without a total window.`;
    } else {
      headline = `Saved answer skipped for ${key.agent} / ${key.model}.`;
    }
    details.push(activeUsageSentence(state, used));
    if (reportedTotalWindow === null && reportedFreeSpace !== null) {
      details.push(
        "Free space is not compared to a total window because no total window was reported or saved.",
      );
    }
    details.push(
      `Your skipped choice is kept for ${key.agent} / ${key.model}; you will not be asked automatically again.`,
    );
  } else {
    status = "unasked";
    if (reportedTotalWindow !== null) {
      headline = `No saved answer yet; agent reports total window (${formatTokens(reportedTotalWindow)}).`;
    } else if (reportedFreeSpace !== null) {
      headline = `No saved answer yet; agent reports free space (${formatTokens(reportedFreeSpace)}) without a total window.`;
    } else {
      headline = `No saved answer or reported context size yet for ${key.agent} / ${key.model}.`;
    }
    details.push(activeUsageSentence(state, used));
    if (reportedTotalWindow === null && reportedFreeSpace !== null) {
      details.push(
        "Free space is not compared to a total window because no total window was reported or saved.",
      );
    }
  }

  details.push(freeSpaceLabel);

  return Object.freeze({
    key,
    status,
    differsFromSaved,
    comparedToSaved,
    savedState,
    savedTokens,
    reportedTotalWindow,
    reportedFreeSpace,
    usedSource: used.source,
    usedTokens: used.tokens,
    chosenTokens,
    chosenEstimate,
    contextBasis,
    estimate,
    freeSpaceLabel,
    headline,
    details: Object.freeze(details),
  });
}

/**
 * Renders the read-only explanation as view nodes suitable for the context editor.
 * Contains no forms, inputs, or actions.
 */
export function contextAnswerReportNodes(
  state: ContextPromptState,
): readonly ViewNode[] {
  const explanation = explainContextAnswerReportDifference(state);
  return Object.freeze([
    el(
      "section",
      {
        "aria-label": "Context size report comparison",
        "data-report-status": explanation.status,
      },
      el("p", {}, el("strong", {}, explanation.headline)),
      ...explanation.details.map((line) => el("p", {}, line)),
    ),
  ]);
}

/**
 * Returns a new `PickerView` with the read-only report comparison prepended when
 * `state.view` is open. Returns `null` when no view is open, and never mutates
 * `state` or `state.view`.
 */
export function decorateContextEditorView(
  state: ContextPromptState,
): PickerView | null {
  if (state.view === null) return null;
  const explanation = explainContextAnswerReportDifference(state);
  const nodes = contextAnswerReportNodes(state);
  const announcement =
    state.view.announcement ??
    (explanation.differsFromSaved ? explanation.headline : null);
  return {
    title: state.view.title,
    body: [...nodes, ...state.view.body],
    announcement,
  };
}
