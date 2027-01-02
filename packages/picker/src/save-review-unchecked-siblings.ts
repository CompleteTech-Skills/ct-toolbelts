/** Explain the origins of manually added items beside a save question. */

import type {
  SaveQuestion,
  SaveQuestionItem,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";
import {
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";

export type AddedSaveItemOriginReview = {
  readonly ref: ItemRef;
  readonly label: string;
  readonly context: string;
  readonly detail: string;
  readonly relationship: "shares-used-origin" | "separate-origin";
  readonly usedLabels: readonly string[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function originKey(item: SaveQuestionItem["item"]): string {
  return item.kind === "skill"
    ? JSON.stringify(["skill", item.repo])
    : JSON.stringify(["tool", item.server, item.package, item.url]);
}

function toolDetail(
  item: Extract<SaveQuestionItem["item"], { kind: "tool" }>,
  name: string,
): string {
  const source = item.package ?? item.url ?? "local";
  return `${item.server}/${name} (${source})`;
}

/** Compare current added items with used items that remain selected. */
export function summarizeAddedSaveItemsByUsedOrigin(
  question: SaveQuestion,
  selected?: readonly ItemRef[],
): readonly AddedSaveItemOriginReview[] {
  const known = new Set(question.items.map(({ ref }) => refKey(ref)));
  const current = new Set(
    (
      selected ??
      question.items.filter(({ checked }) => checked).map(({ ref }) => ref)
    )
      .filter(
        (ref) =>
          ref && typeof ref.kind === "string" && typeof ref.id === "string",
      )
      .map(refKey)
      .filter((key) => known.has(key)),
  );
  const used = question.items.filter(
    ({ ref, checked }) => checked && current.has(refKey(ref)),
  );
  const result: AddedSaveItemOriginReview[] = [];

  for (const entry of question.items) {
    if (entry.checked || !current.has(refKey(entry.ref))) continue;
    const siblings = used.filter(
      (candidate) => originKey(candidate.item) === originKey(entry.item),
    );
    if (entry.item.kind === "skill") {
      result.push(
        Object.freeze({
          ref: Object.freeze({ ...entry.ref }),
          label: entry.label,
          context: `${entry.item.repo}/${entry.item.path}`,
          detail: entry.item.repo,
          relationship: siblings.length
            ? "shares-used-origin"
            : "separate-origin",
          usedLabels: Object.freeze(
            siblings.map(({ label, item }) =>
              item.kind === "skill" ? `${label} (${item.path})` : label,
            ),
          ),
        }),
      );
      continue;
    }
    for (const tool of entry.item.tools) {
      const toolSiblings = siblings.filter(({ item }) => item.kind === "tool");
      result.push(
        Object.freeze({
          ref: Object.freeze({ ...entry.ref }),
          label: `${entry.item.server}/${tool.name}`,
          context: entry.item.server,
          detail: toolDetail(entry.item, tool.name),
          relationship: toolSiblings.length
            ? "shares-used-origin"
            : "separate-origin",
          usedLabels: Object.freeze(
            toolSiblings.flatMap(({ item }) =>
              item.kind === "tool"
                ? item.tools.map(({ name }) => `${item.server}/${name}`)
                : [],
            ),
          ),
        }),
      );
    }
  }
  return Object.freeze(result);
}

/** Add a read only, live origin explanation to the save question. */
export function saveReviewUncheckedSiblingsView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const view = saveQuestionView(question, state);
  const reviews = summarizeAddedSaveItemsByUsedOrigin(question, state.selected);
  const heading = "Added unused items by origin";
  const children: ViewNode[] = [el("h2", {}, heading)];
  if (reviews.length === 0) {
    children.push(el("p", {}, "No unused items are currently selected."));
  } else {
    for (const item of reviews) {
      const message =
        item.relationship === "shares-used-origin"
          ? `Shares an origin with selected used item${item.usedLabels.length === 1 ? "" : "s"}: ${item.usedLabels.join(", ")}.`
          : "Separate origin from the used items that remain selected.";
      children.push(
        el(
          "p",
          {},
          `${item.label} — ${message} Origin: `,
          el("code", {}, item.detail),
        ),
      );
    }
  }
  const announcement = reviews.length
    ? `Added unused item origin review updated. ${reviews.map((item) => `${item.label}: ${item.relationship === "shares-used-origin" ? `shares an origin with ${item.usedLabels.join(", ")}` : "separate origin"}`).join(". ")}.`
    : view.announcement;
  return {
    ...view,
    body: [
      ...view.body,
      el(
        "section",
        {
          "aria-label": heading,
          role: "status",
          "aria-live": "polite",
          "aria-atomic": "true",
        },
        ...children,
      ),
    ],
    announcement,
  };
}
