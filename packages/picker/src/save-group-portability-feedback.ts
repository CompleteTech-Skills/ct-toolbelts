/** Portability feedback for keyboard edits to an unsaved belt. */

import {
  readBelt,
  type BeltItem,
  type BeltProblem,
} from "../../core/src/belt-reader.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type {
  SaveQuestion,
  SaveQuestionItem,
} from "../../core/src/save-question.ts";
import { el, type ActionValues, type PickerView } from "./picker-view.ts";
import {
  SAVE_QUESTION_ACTION,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import type { SaveSelectionGroupChange } from "./save-selection-keyboard-groups.ts";
import {
  applySaveSelectionMixedGroupState,
  saveSelectionMixedGroupStateView,
  summarizeSaveSelectionMixedGroups,
} from "./save-selection-mixed-group-state.ts";
import {
  saveSelectionPortabilityImpact,
  summarizeSaveSelectionPortabilityImpact,
  type SaveSelectionPortabilityImpact,
} from "./save-selection-portability-impact.ts";
import { summarizeSaveSelectionServerOrigins } from "./save-selection-server-conflict-origin.ts";

export type SaveGroupPortabilityState = SaveQuestionViewState & {
  /** A refreshed question may give the same selection different server origins. */
  readonly feedbackFor?: {
    readonly question: SaveQuestion;
    readonly selected: SaveQuestionViewState["selected"];
    readonly selectedRows?: readonly SaveQuestionItem[];
    readonly snapshot: string;
    readonly announcement: string;
  };
};

export type SaveGroupPortabilityChange = SaveSelectionGroupChange & {
  readonly state: SaveGroupPortabilityState;
  readonly impact: SaveSelectionPortabilityImpact;
  readonly portabilityRestored: boolean;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

// Like Save, check the candidates for one reference before merging references.
// A single reference must identify one folder or server with compatible pins.
// The merger keys skills by folder, so also check the skill name.
function conflictingRows(items: readonly BeltItem[]): boolean {
  const first = items[0];
  if (first.kind === "skill") {
    return items.some(
      (item) =>
        item.kind !== "skill" ||
        item.name !== first.name ||
        item.repo !== first.repo ||
        item.path !== first.path ||
        item.commit !== first.commit,
    );
  }
  if (items.length === 1 && first.tools.length < 2) return false;
  const merged = mergeBeltItems([], items);
  return merged.items.length !== 1 || merged.conflicts.length > 0;
}

// The group controls key checkboxes by reference. Give conflicting candidates
// separate row labels before editing so a clear cannot uncheck a different
// server. The form posts indexes and the returned draft keeps the real refs.
function groupDraft(question: SaveQuestion, state: SaveGroupPortabilityState) {
  const byRef = new Map<string, BeltItem[]>();
  for (const { ref, item } of question.items) {
    const key = refKey(ref);
    const items = byRef.get(key) ?? [];
    items.push(item);
    byRef.set(key, items);
  }
  const conflicts = new Set<string>();
  for (const [key, items] of byRef) {
    if (conflictingRows(items)) conflicts.add(key);
  }

  const ambiguousRows = new Map<string, SaveQuestionItem>();
  const original = (ref: ItemRef) => ambiguousRows.get(refKey(ref))?.ref ?? ref;
  const candidates = { byRef, ambiguousRows, original };
  if (!conflicts.size) return { question, state, ...candidates };

  // Only reuse row choices from this draft. Newly ambiguous references still
  // expand to all matching rows until the user posts individual checkboxes.
  const { feedbackFor } = state;
  const checked = new Set(
    feedbackFor?.question === question &&
      feedbackFor.selected === state.selected
      ? feedbackFor.selectedRows
      : undefined,
  );
  const tracked = new Set(
    question.items
      .filter((row) => checked.has(row))
      .map((row) => refKey(row.ref)),
  );
  const selected = new Set(state.selected?.map(refKey));
  const formSelection: ItemRef[] = [];
  const items = question.items.map((row, index) => {
    const key = refKey(row.ref);
    if (!conflicts.has(key)) {
      if (selected.has(key)) formSelection.push(row.ref);
      return row;
    }
    const suffix = `, row ${index + 1}`;
    const ref = { ...row.ref, id: row.ref.id + suffix };
    while (byRef.has(refKey(ref))) ref.id += suffix;
    ambiguousRows.set(refKey(ref), row);
    if (selected.has(key) && (!tracked.has(key) || checked.has(row)))
      formSelection.push(ref);
    return { ...row, ref };
  });
  return {
    question: { ...question, items },
    state: { ...state, selected: state.selected && formSelection },
    ...candidates,
  };
}

type GroupDraft = ReturnType<typeof groupDraft>;

function formatProblem(
  { field, message, fix }: BeltProblem,
  items: readonly BeltItem[],
): string {
  if (field === "$") return `${message} ${fix}`;
  if (field === "items") return "The belt can contain at most 50 entries.";
  const match = /^items\[(\d+)\](?:\.(\w+))?$/.exec(field);
  const item = match ? items[Number(match[1])] : undefined;
  if (match && item?.kind === "tool") {
    const { server } = item;
    switch (match[2]) {
      case "url":
        return `Invalid URL for ${server}. Use a valid HTTPS URL.`;
      case "package":
        return `Invalid package for ${server}. Use an exact package version.`;
      case "tools":
        return `${server} must have between 1 and 50 tools.`;
      case undefined:
        return `Invalid origin for ${server}. Choose either a package or a URL.`;
    }
  }
  return `Invalid belt field ${field}. ${fix}`;
}

function explainConflicts(
  question: SaveQuestion,
  selected: SaveQuestionViewState["selected"],
  chosen: readonly BeltItem[],
  conflicts: readonly string[],
): string[] {
  const servers = summarizeSaveSelectionServerOrigins(question, selected);
  const origins = servers
    .filter((group) => group.hasOriginConflict)
    .map((group) => group.server);
  const problems: string[] = [];
  const revisions = new Set(origins.length ? [] : conflicts);
  if (origins.length) {
    problems.push(
      `Origin conflict for ${origins.join(", ")}. Choose one origin per server.`,
    );
    // Cross-origin merges also report tool labels. Check revisions within each origin.
    const checkRevisions = (items: BeltItem[]) => {
      for (const label of mergeBeltItems([], items).conflicts)
        revisions.add(label);
    };
    checkRevisions(chosen.filter((item) => item.kind === "skill"));
    for (const server of servers) {
      for (const origin of server.origins) {
        checkRevisions(
          origin.selections.map(({ index }) => question.items[index].item),
        );
      }
    }
  }
  if (revisions.size)
    problems.push(
      `Revision conflict for ${[...revisions].join(", ")}. Choose one revision per item.`,
    );
  return problems;
}

function selectionProblems(
  { question, byRef }: GroupDraft,
  state: SaveQuestionViewState,
  impact: SaveSelectionPortabilityImpact,
  selected: ReadonlySet<string>,
): string[] {
  // Save expands each checked reference to all matching rows in form order.
  const chosen: BeltItem[] = [];
  for (const [key, items] of byRef) {
    if (selected.has(key)) chosen.push(...items);
  }
  if (!chosen.length) return ["Select at least one item to save."];
  const merged = mergeBeltItems([], chosen);
  if (merged.conflicts.length) {
    return explainConflicts(question, state.selected, chosen, merged.conflicts);
  }

  // Match Save's serialized size and validate the selection independently of name errors.
  const text = JSON.stringify(
    {
      format_version: 1,
      name: state.name ?? question.suggestedName,
      version: "1.0.0",
      items: merged.items,
    },
    null,
    2,
  );
  const result = readBelt(
    text,
    impact.hasAddresslessTools ? "local" : "portable",
  );
  if (result.ok) return [];
  return [
    ...new Set(
      result.problems
        .filter((problem) => problem.field !== "name")
        .map((problem) => formatProblem(problem, merged.items)),
    ),
  ];
}

function summarizeDraft(
  draft: GroupDraft,
  state: SaveQuestionViewState = draft.state,
) {
  const { question, ambiguousRows } = draft;
  const counts = summarizeSaveSelectionMixedGroups(question, state);
  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    state.selected,
  );
  const refs =
    state.selected ??
    question.items.filter((row) => row.checked).map((row) => row.ref);
  const selected = new Set(refs.map(refKey));
  const selectedRows = [...ambiguousRows]
    .filter(([key]) => selected.has(key))
    .map(([, row]) => row);
  const ambiguous = selectedRows[0]?.ref;
  let problems: string[];
  if (ambiguous) {
    const problem =
      draft.byRef.get(refKey(ambiguous))?.length === 1
        ? "contains conflicting revisions"
        : "matches conflicting candidates";
    problems = [
      `Selected item ${ambiguous.kind}:${ambiguous.id} ${problem}. Refresh the list.`,
    ];
  } else {
    problems = selectionProblems(draft, state, impact, selected);
  }
  // The detailed impact view promises the selection can be saved locally.
  const hasCompatibleSelection = problems.length === 0;
  const names = impact.addresslessServers.map(({ server }) => server);
  const missing = names.length ? ` No address for ${names.join(", ")}.` : "";
  const status = problems.length
    ? problems.join(" ") + missing
    : impact.hasAddresslessTools
      ? `Local only.${missing}`
      : "The selection is portable.";
  // Capture group counts too. The question can change in place without changing the total.
  const snapshot = JSON.stringify([counts, status]);
  return {
    counts,
    impact,
    status,
    snapshot,
    hasCompatibleSelection,
    selectedRows,
  };
}

// Save joins name and selection errors into one string, with the name first.
// Recheck the selection, but keep independent write and unchanged name errors.
function currentFormMessage(
  question: SaveQuestion,
  state: SaveQuestionViewState,
  next: SaveQuestionViewState = state,
) {
  const { message } = state;
  if (!message || message.startsWith("The belt could not be saved"))
    return message;
  const name = next.name ?? question.suggestedName;
  if ((state.name ?? question.suggestedName) !== name) return undefined;
  // A direct render may already have the corrected name.
  if (message.startsWith("Invalid belt name.")) {
    return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)
      ? undefined
      : "Invalid belt name.";
  }
  return [
    "That belt name is already taken.",
    "Only one belt name may be submitted.",
  ].find((error) => message.startsWith(error));
}

/** A posted name with no checkboxes means the user unchecked every item. */
function selectionBeforeEdit(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState,
) {
  if (!Object.hasOwn(values, "selected") && !Object.hasOwn(values, "name")) {
    return state.selected;
  }
  const indexes = new Set(values.selected);
  return question.items
    .filter((_, index) => indexes.has(String(index)))
    .map(({ ref }) => ref);
}

/** Apply only a group control. Save, cancellation and opt-out belong to the answer handler. */
export function applySaveGroupPortabilityFeedback(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveGroupPortabilityState = {},
): SaveGroupPortabilityChange | null {
  if (
    values.choice !== undefined ||
    (values.action !== undefined &&
      (values.action.length !== 1 || values.action[0] !== SAVE_QUESTION_ACTION))
  )
    return null;
  const draft = groupDraft(question, state);
  const change = applySaveSelectionMixedGroupState(
    draft.question,
    values,
    draft.state,
  );
  if (!change) return null;

  const { impact, status, snapshot, hasCompatibleSelection, selectedRows } =
    summarizeDraft(draft, change.state);
  const portabilityRestored =
    hasCompatibleSelection &&
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      draft.question,
      selectionBeforeEdit(draft.question, values, draft.state),
    ).hasAddresslessTools;
  const announcement = `${change.announcement} ${portabilityRestored ? "Portability restored." : status}`;
  const selected = change.state.selected?.map(draft.original);
  return {
    ...change,
    group: { ...change.group, refs: change.group.refs.map(draft.original) },
    impact,
    portabilityRestored,
    announcement,
    state: {
      ...change.state,
      selected,
      message: currentFormMessage(question, state, change.state),
      feedbackFor: {
        question,
        selected,
        selectedRows,
        snapshot,
        announcement,
      },
    },
  };
}

/** Keep the group controls and the detailed server review on the same draft. */
export function saveGroupPortabilityFeedbackView(
  question: SaveQuestion,
  state: SaveGroupPortabilityState = {},
): PickerView {
  const { feedbackFor } = state;
  const draft = groupDraft(question, state);
  const { counts, status, snapshot, hasCompatibleSelection, selectedRows } =
    summarizeDraft(draft);
  const groupMessage =
    feedbackFor?.question === question &&
    feedbackFor.selected === state.selected &&
    feedbackFor.snapshot === snapshot
      ? feedbackFor.announcement
      : undefined;
  const feedback =
    groupMessage ??
    `${counts.selectedCount} of ${counts.totalCount} items selected overall. ${status}`;
  const view = saveSelectionMixedGroupStateView(draft.question, {
    ...draft.state,
    message: currentFormMessage(question, state),
  });
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  // The standard form's origin hint assumes each choice has a distinct
  // reference. Keep the origin labels, but show only the refresh instruction
  // when Save cannot distinguish the checked candidates.
  const form = view.body.map((node) => {
    if (!selectedRows.length || typeof node === "string" || node.tag !== "form")
      return node;
    return {
      ...node,
      children: node.children.filter(
        (child) =>
          typeof child === "string" ||
          child.tag !== "p" ||
          child.children[0] !==
            "For each server, select tools from only one origin.",
      ),
    };
  });
  const body = [el("p", {}, feedback), ...form];
  if (hasCompatibleSelection)
    body.push(saveSelectionPortabilityImpact(question, state.selected));
  return { ...view, body, announcement };
}
