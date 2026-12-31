/** Portability feedback for keyboard edits to an unsaved belt. */

import {
  readBelt,
  type BeltItem,
  type BeltProblem,
} from "../../core/src/belt-reader.ts";
import { mergeBeltItems } from "../../core/src/merge-belt-items.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import type { SaveQuestion } from "../../core/src/save-question.ts";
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
  question: SaveQuestion,
  state: SaveQuestionViewState,
  impact: SaveSelectionPortabilityImpact,
): string[] {
  const refs =
    state.selected ??
    question.items.filter((row) => row.checked).map((row) => row.ref);
  const selected = new Set(refs.map(refKey));
  // Save expands each checked reference to all matching rows in form order.
  const byRef = new Map<string, BeltItem[]>();
  for (const { ref, item } of question.items) {
    const key = refKey(ref);
    if (!selected.has(key)) continue;
    const rows = byRef.get(key) ?? [];
    const first = rows[0];
    if (
      first &&
      (first.kind === "skill"
        ? item.kind !== "skill" ||
          first.name !== item.name ||
          first.repo !== item.repo ||
          first.path !== item.path
        : item.kind !== "tool" || first.server !== item.server)
    ) {
      return [
        `Selected item ${ref.id} matches conflicting candidates. Refresh the list.`,
      ];
    }
    rows.push(item);
    byRef.set(key, rows);
  }
  const chosen = [...byRef.values()].flat();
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

function summarizeDraft(question: SaveQuestion, state: SaveQuestionViewState) {
  const counts = summarizeSaveSelectionMixedGroups(question, state);
  const impact = summarizeSaveSelectionPortabilityImpact(
    question,
    state.selected,
  );
  const problems = selectionProblems(question, state, impact);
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
  return { counts, impact, status, snapshot, hasCompatibleSelection };
}

// Save joins name and selection errors into one string, with the name first.
// Recheck the selection, but keep independent write and unchanged name errors.
function messageAfterEdit(
  question: SaveQuestion,
  state: SaveQuestionViewState,
  next: SaveQuestionViewState,
) {
  const { message } = state;
  if (!message || message.startsWith("The belt could not be saved"))
    return message;
  if (
    (state.name ?? question.suggestedName) !==
    (next.name ?? question.suggestedName)
  )
    return undefined;
  return [
    "Invalid belt name.",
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
  state: SaveQuestionViewState = {},
): SaveGroupPortabilityChange | null {
  if (
    values.choice !== undefined ||
    (values.action !== undefined &&
      (values.action.length !== 1 || values.action[0] !== SAVE_QUESTION_ACTION))
  )
    return null;
  const change = applySaveSelectionMixedGroupState(question, values, state);
  if (!change) return null;

  const { impact, status, snapshot, hasCompatibleSelection } = summarizeDraft(
    question,
    change.state,
  );
  const portabilityRestored =
    hasCompatibleSelection &&
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      question,
      selectionBeforeEdit(question, values, state),
    ).hasAddresslessTools;
  const announcement = `${change.announcement} ${portabilityRestored ? "Portability restored." : status}`;
  return {
    ...change,
    impact,
    portabilityRestored,
    announcement,
    state: {
      ...change.state,
      message: messageAfterEdit(question, state, change.state),
      feedbackFor: {
        question,
        selected: change.state.selected,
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
  const { counts, status, snapshot, hasCompatibleSelection } = summarizeDraft(
    question,
    state,
  );
  const groupMessage =
    feedbackFor?.question === question &&
    feedbackFor.selected === state.selected &&
    feedbackFor.snapshot === snapshot
      ? feedbackFor.announcement
      : undefined;
  const feedback =
    groupMessage ??
    `${counts.selectedCount} of ${counts.totalCount} items selected overall. ${status}`;
  const view = saveSelectionMixedGroupStateView(question, state);
  const announcement = [view.announcement, feedback].filter(Boolean).join(" ");
  const body = [el("p", {}, feedback), ...view.body];
  if (hasCompatibleSelection)
    body.push(saveSelectionPortabilityImpact(question, state.selected));
  return { ...view, body, announcement };
}
