/** Combine the restore-used action with exact pin details for repeated labels. */

import type { PutResult } from "../../core/src/belt-library.ts";
import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";
import {
  saveQuestionWithRestoreUsedView,
  submitSaveQuestionWithRestoreUsed,
  type RestoreUsedSubmission,
} from "./save-question-restore-used.ts";
import { saveReviewPinCollisionsSection } from "./save-review-pin-collisions.ts";
import type { SaveQuestionViewState } from "./save-belt-screen.ts";

function isViewElement(node: ViewNode): node is ViewElement {
  return typeof node !== "string";
}

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function restorePinChanges(
  question: SaveQuestion,
  selected: readonly ItemRef[] | undefined,
): ViewElement | null {
  const selectedKeys = new Set(
    (
      selected ??
      question.items.filter((item) => item.checked).map((item) => item.ref)
    ).map(refKey),
  );
  const willCheck = question.items.filter(
    (item) => item.checked && !selectedKeys.has(refKey(item.ref)),
  );
  const willUncheck = question.items.filter(
    (item) => !item.checked && selectedKeys.has(refKey(item.ref)),
  );
  if (willCheck.length === 0 && willUncheck.length === 0) return null;

  const renderPin = (entry: SaveQuestion["items"][number]): ViewNode => {
    const item = entry.item;
    const pin =
      item.kind === "skill"
        ? [
            el("span", {}, `Folder: ${item.repo}/${item.path}`),
            el("span", {}, `Commit: ${item.commit}`),
          ]
        : [
            el("span", {}, `Server: ${item.server}`),
            ...item.tools.map((tool) =>
              el(
                "span",
                {},
                `Tool ${tool.name} fingerprint: ${tool.fingerprint}`,
              ),
            ),
          ];
    return el(
      "li",
      {},
      el("strong", {}, entry.label),
      el("small", {}, ` (${entry.ref.kind}: ${entry.ref.id})`),
      el("div", {}, ...pin),
    );
  };

  return el(
    "section",
    { "aria-label": "Exact checks changed by restore" },
    el("h2", {}, "Exact checks changed by restore"),
    el("p", {}, "Restoring changes these exact revisions:"),
    ...(willCheck.length > 0
      ? [
          el("h3", {}, "Will re-check"),
          el("ul", {}, ...willCheck.map(renderPin)),
        ]
      : []),
    ...(willUncheck.length > 0
      ? [
          el("h3", {}, "Will uncheck"),
          el("ul", {}, ...willUncheck.map(renderPin)),
        ]
      : []),
  );
}

/**
 * Render restore controls and exact revision changes together in the save
 * form. The supplied question is the snapshot being reviewed, so each render
 * reflects that question's checked revisions.
 */
export function saveQuestionRestoreUsedPinReviewView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const base = saveQuestionWithRestoreUsedView(question, state);
  const exactChanges = restorePinChanges(question, state.selected);
  const collisions = saveReviewPinCollisionsSection(question, state.selected);
  const additions = [exactChanges, collisions].filter(
    (node): node is ViewElement => node !== null,
  );
  if (additions.length === 0) return base;

  return {
    ...base,
    body: base.body.map((node) => {
      if (isViewElement(node) && node.tag === "form") {
        return { ...node, children: [...node.children, ...additions] };
      }
      return node;
    }),
  };
}

/**
 * Submit through the existing restore/save handler, then bind its returned
 * screen to the same question snapshot and updated selection. Restore, cancel,
 * and back retain the underlying handler's no-write behavior.
 */
export async function submitSaveQuestionRestoreUsedPinReview(
  question: SaveQuestion,
  values: ActionValues,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<RestoreUsedSubmission> {
  const submission = await submitSaveQuestionWithRestoreUsed(
    question,
    values,
    put,
  );
  const selected: readonly ItemRef[] = submission.summary.currentSelectedRefs;
  const name = values.name?.length === 1 ? values.name[0] : undefined;
  return {
    ...submission,
    view: saveQuestionRestoreUsedPinReviewView(question, {
      name,
      selected,
      message: submission.view.announcement ?? undefined,
    }),
  };
}
