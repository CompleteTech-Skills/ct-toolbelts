/** Keyboard friendly group controls for the save question's draft selection. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  saveQuestionView,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import {
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const SAVE_SELECTION_GROUP_FIELD = "save-selection-group";

export type SaveSelectionGroup = {
  id: string;
  label: string;
  refs: readonly ItemRef[];
};

export type SaveSelectionGroupChange = {
  state: SaveQuestionViewState;
  group: SaveSelectionGroup;
  selectedCount: number;
  totalCount: number;
  announcement: string;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function groupsFor(question: SaveQuestion): SaveSelectionGroup[] {
  const skills = question.items
    .filter((item) => item.item.kind === "skill")
    .map((item) => item.ref);
  const groups: SaveSelectionGroup[] = [];
  if (skills.length > 0)
    groups.push({ id: "skills", label: "Skills", refs: skills });

  const toolsByServer = new Map<string, ItemRef[]>();
  for (const candidate of question.items) {
    if (candidate.item.kind !== "tool") continue;
    const refs = toolsByServer.get(candidate.item.server) ?? [];
    refs.push(candidate.ref);
    toolsByServer.set(candidate.item.server, refs);
  }
  for (const [server, refs] of toolsByServer) {
    groups.push({ id: `server:${server}`, label: `${server} tools`, refs });
  }
  return groups;
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function selectedRefs(
  question: SaveQuestion,
  state: SaveQuestionViewState,
): ItemRef[] {
  return [
    ...(state.selected ??
      question.items.filter((item) => item.checked).map((item) => item.ref)),
  ];
}

function addControls(node: ViewNode, controls: readonly ViewNode[]): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "form") {
    const children = [...node.children];
    let lastChoice = -1;
    children.forEach((child, index) => {
      if (
        typeof child !== "string" &&
        child.tag === "button" &&
        child.attrs.type === "submit" &&
        child.attrs.name === "choice"
      ) {
        lastChoice = index;
      }
    });
    const firstSubmit = children.findIndex(
      (child) =>
        typeof child !== "string" &&
        child.tag === "button" &&
        child.attrs.type === "submit",
    );
    children.splice(
      lastChoice >= 0
        ? lastChoice + 1
        : firstSubmit < 0
          ? children.length
          : firstSubmit,
      0,
      ...controls,
    );
    return { ...node, children };
  }
  return {
    ...node,
    children: node.children.map((child) => addControls(child, controls)),
  };
}

/** Render the normal save form with select and clear buttons for each group. */
export function saveSelectionKeyboardGroupsView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const groups = groupsFor(question);
  const controls = groups.flatMap((group) => [
    el("p", {}, `${group.label}: ${group.refs.length} items`),
    el(
      "button",
      {
        type: "submit",
        name: SAVE_SELECTION_GROUP_FIELD,
        value: `${group.id}:select`,
        formnovalidate: true,
      },
      `Select all ${group.label.toLowerCase()}`,
    ),
    el(
      "button",
      {
        type: "submit",
        name: SAVE_SELECTION_GROUP_FIELD,
        value: `${group.id}:clear`,
        formnovalidate: true,
      },
      `Clear ${group.label.toLowerCase()}`,
    ),
  ]);
  const view = saveQuestionView(question, state);
  return {
    ...view,
    body: view.body.map((node) => addControls(node, controls)),
  };
}

/** Apply a group button to draft state only; unrelated manual choices survive. */
export function applySaveSelectionKeyboardGroup(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState = {},
): SaveSelectionGroupChange | null {
  const instruction = one(values, SAVE_SELECTION_GROUP_FIELD);
  if (instruction === null) return null;
  const split = instruction.lastIndexOf(":");
  if (split < 0) return null;
  const groupId = instruction.slice(0, split);
  const mode = instruction.slice(split + 1);
  if (mode !== "select" && mode !== "clear") return null;
  const group = groupsFor(question).find(
    (candidate) => candidate.id === groupId,
  );
  if (!group) return null;

  const hasSubmittedForm =
    Object.hasOwn(values, "selected") || Object.hasOwn(values, "name");
  const submittedSelected = values.selected ?? [];
  const selectedBefore = hasSubmittedForm
    ? submittedSelected.flatMap((entry) => {
        if (!/^(0|[1-9]\d*)$/.test(entry)) return [];
        const item = question.items[Number(entry)];
        return item === undefined ? [] : [item.ref];
      })
    : selectedRefs(question, state);
  const before = new Set(selectedBefore.map(refKey));
  for (const ref of group.refs) {
    if (mode === "select") before.add(refKey(ref));
    else before.delete(refKey(ref));
  }
  const known = new Map(
    question.items.map((item) => [refKey(item.ref), item.ref]),
  );
  const selected = [...before].flatMap((key) => {
    const ref = known.get(key);
    return ref === undefined ? [] : [ref];
  });
  const selectedCount = group.refs.filter((ref) =>
    before.has(refKey(ref)),
  ).length;
  const announcement = `${group.label}: ${selectedCount} of ${group.refs.length} selected. ${selected.length} of ${question.items.length} items selected overall.`;
  const name = Object.hasOwn(values, "name")
    ? (values.name?.[0] ?? "")
    : state.name;
  return {
    state: {
      ...state,
      ...(name === undefined ? {} : { name }),
      selected,
      message: announcement,
    },
    group,
    selectedCount,
    totalCount: group.refs.length,
    announcement,
  };
}
