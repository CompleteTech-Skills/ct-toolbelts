import type {
  ContextKey,
  ContextSizeAnswer,
} from "../../core/src/context-size-setting.ts";
import type { ContextReport } from "../../core/src/available-context.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";
import { readContextSize } from "./context-size-view.ts";

export type ContextAnswerUnitPreviewInput = {
  readonly key: ContextKey;
  readonly report: ContextReport;
  readonly saved: ContextSizeAnswer;
  readonly values: ActionValues;
};

function currentWindow(
  report: ContextReport,
  saved: ContextSizeAnswer,
): string {
  if (report.totalWindow !== null) {
    return `Agent reported full context window: ${report.totalWindow} tokens`;
  }
  if (saved.state === "set") {
    return `Current full context window setting: ${saved.tokens} tokens (estimate)`;
  }
  return "Current full context window: not set";
}

function reportedFreeSpace(report: ContextReport): string {
  return report.freeSpace === null
    ? "Estimated free space: not known"
    : `Agent reported free space: ${report.freeSpace} tokens`;
}

export function contextAnswerUnitPreview(
  input: ContextAnswerUnitPreviewInput,
): PickerView {
  const checked = Object.hasOwn(input.values, "tokens")
    ? readContextSize(input.values)
    : null;
  const status =
    checked === null
      ? null
      : checked.ok
        ? `Proposed full context window: ${checked.tokens} tokens`
        : checked.message;
  const precedence =
    input.report.totalWindow === null
      ? null
      : "The agent report takes precedence over a saved or proposed context size.";
  const body = [
    el("p", {}, `Preview for ${input.key.agent} and ${input.key.model}.`),
    el("p", {}, currentWindow(input.report, input.saved)),
    el("p", {}, reportedFreeSpace(input.report)),
    ...(status === null ? [] : [el("p", {}, status)]),
    ...(precedence === null ? [] : [el("p", {}, precedence)]),
  ];
  const announcement =
    status === null
      ? null
      : checked?.ok
        ? [status, currentWindow(input.report, input.saved), precedence]
            .filter((part): part is string => part !== null)
            .join(". ") + "."
        : status;

  return {
    title: "Context size preview",
    body,
    announcement,
  };
}
