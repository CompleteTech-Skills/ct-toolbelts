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

function ensureSentence(text: string): string {
  return text.endsWith(".") ? text : `${text}.`;
}

export function contextAnswerUnitPreview(
  input: ContextAnswerUnitPreviewInput,
): PickerView {
  const checked = Object.hasOwn(input.values, "tokens")
    ? readContextSize(input.values)
    : null;
  const identity = `Preview for ${input.key.agent} and ${input.key.model}.`;
  const windowLine = currentWindow(input.report, input.saved);
  const freeSpaceLine = reportedFreeSpace(input.report);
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
  const lines = [
    identity,
    windowLine,
    freeSpaceLine,
    ...(status === null ? [] : [status]),
    ...(precedence === null ? [] : [precedence]),
  ];
  const body = lines.map((line) => el("p", {}, line));
  const announcement =
    status === null ? null : lines.map(ensureSentence).join(" ");

  return {
    title: "Context size preview",
    body,
    announcement,
  };
}
