import type { ContextPromptState } from "./context-prompt-flow.ts";
import {
  contextAnswerReportNodes,
  explainContextAnswerReportDifference,
} from "./context-answer-report-difference.ts";
import { contextAnswerUnitPreview } from "./context-answer-unit-preview.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

/**
 * Composes a read-only review of the saved answer, pending edit, and current
 * agent report. It does not submit the edit or change the prompt state.
 */
export function contextEditWindowDifference(
  state: ContextPromptState,
  values: ActionValues,
): PickerView {
  const preview = contextAnswerUnitPreview({
    key: state.key,
    report: state.report,
    saved: state.saved,
    values,
  });
  const report = explainContextAnswerReportDifference(state);
  const checked = Object.hasOwn(values, "tokens")
    ? readContextSize(values)
    : null;
  const review =
    checked?.ok && state.report.totalWindow !== null
      ? checked.tokens === state.report.totalWindow
        ? `Pending edit (${checked.tokens} tokens) matches the reported total window.`
        : `Pending edit (${checked.tokens} tokens) is ${Math.abs(checked.tokens - state.report.totalWindow)} tokens ${checked.tokens < state.report.totalWindow ? "smaller" : "larger"} than the reported total window (${state.report.totalWindow} tokens).`
      : checked?.ok &&
          state.report.totalWindow === null &&
          state.report.freeSpace !== null
        ? `Pending edit (${checked.tokens} tokens) is a full context window. Reported free space (${state.report.freeSpace} tokens) is not a total window and is not compared.`
        : checked?.ok
          ? `Pending edit (${checked.tokens} tokens) is a full context window; no reported total window is available for comparison.`
          : checked !== null
            ? checked.message
            : null;
  const savedAfterEdit = checked?.ok
    ? `If reporting stops after saving, ${checked.tokens} tokens will remain as the saved estimate for ${state.key.agent} / ${state.key.model}.`
    : state.saved.state === "set"
      ? `If reporting stops without a valid edit being saved, the existing saved estimate (${state.saved.tokens} tokens) remains for ${state.key.agent} / ${state.key.model}.`
      : state.saved.state === "skipped"
        ? `The saved answer remains skipped for ${state.key.agent} / ${state.key.model} unless a valid edit is saved.`
        : `No saved estimate exists yet for ${state.key.agent} / ${state.key.model}.`;

  return {
    title: "Context size edit review",
    body: [
      ...preview.body,
      ...contextAnswerReportNodes(state),
      ...(review === null
        ? []
        : [
            el(
              "section",
              { "aria-label": "Pending context edit review" },
              el("p", {}, review),
              el("p", {}, savedAfterEdit),
            ),
          ]),
    ],
    announcement:
      review === null ? preview.announcement : `${review} ${savedAfterEdit}`,
  };
}
