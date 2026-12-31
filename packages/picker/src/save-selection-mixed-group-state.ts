/** Read-only group counts for the current save draft and keyboard group actions. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  applySaveSelectionKeyboardGroup,
  saveSelectionKeyboardGroupsView,
  type SaveSelectionGroupChange,
} from "./save-selection-keyboard-groups.ts";
import type { SaveQuestionViewState } from "./save-belt-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type SaveSelectionMixedGroup = {
  readonly id: string;
  readonly label: string;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly usedUncheckedCount: number;
};

export type SaveSelectionMixedGroupState = {
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly groups: readonly SaveSelectionMixedGroup[];
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function currentSelection(
  question: SaveQuestion,
  state: SaveQuestionViewState,
) {
  const selected = new Set(
    (
      state.selected ??
      question.items.filter((item) => item.checked).map((item) => item.ref)
    ).map(refKey),
  );
  return {
    selected,
    selectedCount: question.items.filter((item) =>
      selected.has(refKey(item.ref)),
    ).length,
  };
}

/** Compute selected and initially used but currently unchecked counts per skill/server group. */
export function summarizeSaveSelectionMixedGroups(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): SaveSelectionMixedGroupState {
  const { selected, selectedCount } = currentSelection(question, state);
  const groups = new Map<
    string,
    { label: string; refs: typeof question.items }
  >();
  for (const item of question.items) {
    const id =
      item.item.kind === "skill" ? "skills" : `server:${item.item.server}`;
    const label =
      item.item.kind === "skill" ? "Skills" : `${item.item.server} tools`;
    const group = groups.get(id);
    if (group) group.refs.push(item);
    else groups.set(id, { label, refs: [item] });
  }
  return {
    selectedCount,
    totalCount: question.items.length,
    groups: [...groups].map(([id, group]) => ({
      id,
      label: group.label,
      selectedCount: group.refs.filter((item) => selected.has(refKey(item.ref)))
        .length,
      totalCount: group.refs.length,
      usedUncheckedCount: group.refs.filter(
        (item) => item.checked && !selected.has(refKey(item.ref)),
      ).length,
    })),
  };
}

function groupStateView(state: SaveSelectionMixedGroupState): ViewNode {
  return el(
    "section",
    { "aria-label": "Current group selection" },
    el("h3", {}, "Current group selection"),
    el(
      "p",
      {},
      `${state.selectedCount} of ${state.totalCount} items selected overall.`,
    ),
    el(
      "ul",
      {},
      ...state.groups.map((group) =>
        el(
          "li",
          {},
          `${group.label}: ${group.selectedCount} of ${group.totalCount} selected; ${group.usedUncheckedCount} used ${group.usedUncheckedCount === 1 ? "member is" : "members are"} unchecked.`,
        ),
      ),
    ),
  );
}

function appendToForm(node: ViewNode, addition: ViewNode): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "form")
    return { ...node, children: [...node.children, addition] };
  return {
    ...node,
    children: node.children.map((child) => appendToForm(child, addition)),
  };
}

/** Compose the existing save form with a read-only, draft-sensitive group summary. */
export function saveSelectionMixedGroupStateView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const view = saveSelectionKeyboardGroupsView(question, state);
  const summary = summarizeSaveSelectionMixedGroups(question, state);
  return {
    ...view,
    body: view.body.map((node) => appendToForm(node, groupStateView(summary))),
  };
}

/** Apply a group action and refresh its used-member announcement from the same draft. */
export function applySaveSelectionMixedGroupState(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState = {},
): SaveSelectionGroupChange | null {
  const changed = applySaveSelectionKeyboardGroup(question, values, state);
  if (!changed) return null;
  const summary = summarizeSaveSelectionMixedGroups(question, changed.state);
  const group = summary.groups.find((entry) => entry.id === changed.group.id);
  const usedText = group
    ? ` ${group.usedUncheckedCount} used ${group.usedUncheckedCount === 1 ? "member is" : "members are"} unchecked.`
    : "";
  const announcement = `${changed.group.label}: ${changed.selectedCount} of ${changed.totalCount} selected.${usedText} ${summary.selectedCount} of ${summary.totalCount} items selected overall.`;
  return {
    ...changed,
    announcement,
    state: { ...changed.state, message: announcement },
  };
}
