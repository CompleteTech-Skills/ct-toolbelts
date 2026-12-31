import type { ContextKey } from "../../core/src/context-size-setting.ts";
import { readContextSize } from "./context-size-view.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";

export type ContextAnswerWindowConfusionInput = {
  readonly key: ContextKey;
  readonly reportKey: ContextKey;
  readonly reportedFreeSpace: number | null;
  readonly draft: ActionValues;
};

/** Explains the difference when the draft and reading refer to the same model. */
export function contextAnswerWindowConfusion(
  input: ContextAnswerWindowConfusionInput,
): PickerView | null {
  if (
    input.key.agent !== input.reportKey.agent ||
    input.key.model !== input.reportKey.model ||
    input.reportedFreeSpace === null ||
    !Number.isSafeInteger(input.reportedFreeSpace) ||
    input.reportedFreeSpace < 0
  ) {
    return null;
  }

  const checked = readContextSize(input.draft);
  if (!checked.ok) return null;

  const free = input.reportedFreeSpace;
  const draft = checked.tokens;
  const comparison =
    draft === free
      ? "The numbers happen to be equal, but they describe different things."
      : draft < free
        ? "Your draft is smaller than the free space currently reported. That can happen because free space is what remains in this conversation, not the model's full capacity."
        : "Your draft is larger than the free space currently reported. That can happen because free space is what remains in this conversation, not the model's full capacity.";

  return {
    title: "Compare context sizes",
    body: [
      el("p", {}, `For ${input.key.agent} / ${input.key.model}:`),
      el("p", {}, `Current free space: ${free} tokens (estimate).`),
      el("p", {}, `Draft full context window: ${draft} tokens (estimate).`),
      el("p", {}, comparison),
      el(
        "p",
        {},
        "Free space can change as this conversation uses or releases context; it is not the model's full context window. The saved full-window answer stays fixed until you change it. Review the comparison, then save your draft or skip the question.",
      ),
    ],
    announcement: null,
  };
}
