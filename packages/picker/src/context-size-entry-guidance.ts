import { el, type ViewNode } from "./picker-view.ts";

/** Guidance shown with the once-per-model full context window question. */
export function contextSizeEntryGuidance(): readonly ViewNode[] {
  return [
    el(
      "p",
      {},
      "Enter the model's total context window, not the tokens currently free. Free space changes during a conversation; the total window is the model's capacity.",
    ),
    el(
      "p",
      {},
      "Enter a whole number of tokens from 1,000 to 100,000,000. Use digits only; shorthand such as 32K is not accepted. For example, 32K means 32,000 tokens, 200K means 200,000, and 1M means 1,000,000.",
    ),
    el(
      "p",
      {},
      "If you are unsure, leave the size unset by choosing Not sure. You can answer or change it later.",
    ),
  ];
}
