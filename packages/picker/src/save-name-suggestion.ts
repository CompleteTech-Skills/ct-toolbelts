import {
  buildSaveQuestion,
  type SaveQuestion,
} from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";

export type SaveNamePreview =
  | { status: "empty-selection" }
  | {
      status: "preview";
      currentName: string;
      suggestedName: string;
    };

export type SaveNamePreviewChoice = "use-suggestion" | "keep-name";

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

/** Build a name preview from selected labels in the question's original order. */
export function previewSaveNameFromSelection(
  question: SaveQuestion,
  currentName: string,
  selected: readonly ItemRef[],
  takenNames: readonly string[],
): SaveNamePreview {
  const selectedKeys = new Set(selected.map(refKey));
  const selectedItems = question.items.filter((item) =>
    selectedKeys.has(refKey(item.ref)),
  );
  if (selectedItems.length === 0) return { status: "empty-selection" };

  const replacement = buildSaveQuestion({
    candidates: selectedItems.map(({ ref, item }) => ({ ref, item })),
    events: [],
    job: selectedItems.map(({ label }) => label).join(" "),
    takenNames,
  }).suggestedName;

  return {
    status: "preview",
    currentName,
    suggestedName: replacement,
  };
}

/** Apply the preview only when the person explicitly chooses the suggestion. */
export function resolveSaveNamePreview(
  preview: SaveNamePreview,
  choice: SaveNamePreviewChoice,
): string | null {
  if (preview.status === "empty-selection") return null;
  return choice === "use-suggestion"
    ? preview.suggestedName
    : preview.currentName;
}
