/** Separate preview action for the pending round save question. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type {
  ActionValues,
  PickerView,
  ViewElement,
  ViewNode,
} from "./picker-view.ts";
import { saveChoiceFilePreviewView } from "./save-choice-file-preview.ts";
import { SAVE_QUESTION_ACTION } from "./save-belt-screen.ts";

export const SAVE_DIALOG_PREVIEW_ACTION = "save-dialog-preview";

function previewForm(node: ViewElement): ViewElement {
  const clone = (child: ViewNode): ViewNode | null => {
    if (typeof child === "string") return child;
    if (child.tag === "button") return null;
    if (child.tag === "input" && child.attrs.name === "action") {
      return {
        ...child,
        attrs: { ...child.attrs, value: SAVE_DIALOG_PREVIEW_ACTION },
      };
    }
    return {
      ...child,
      children: child.children
        .map(clone)
        .filter((item): item is ViewNode => item !== null),
    };
  };
  return {
    ...node,
    children: [
      ...node.children
        .map(clone)
        .filter((child): child is ViewNode => child !== null),
      {
        tag: "button",
        attrs: { type: "submit" },
        children: ["Preview file"],
      },
    ],
  };
}

/** Build the editable preview page from values in the pending save form. */
export async function saveDialogPreviewView(
  question: SaveQuestion,
  values: ActionValues,
): Promise<PickerView> {
  const name = values.name?.length === 1 ? values.name[0] : undefined;
  const selected = (values.selected ?? []).flatMap((entry) => {
    if (!/^(0|[1-9][0-9]*)$/.test(entry)) return [];
    const item = question.items[Number(entry)];
    return item === undefined ? [] : [item.ref];
  });
  const view = await saveChoiceFilePreviewView(question, {
    ...(name === undefined ? {} : { name }),
    selected,
  });

  const body: ViewNode[] = [];
  for (const node of view.body) {
    body.push(node);
    if (typeof node !== "string" && node.tag === "form") {
      body.push(previewForm(node));
    }
  }
  return { ...view, body };
}
