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
  INVALID_SELECTION_MESSAGE,
  MULTIPLE_NAMES_MESSAGE,
  NAME_TAKEN_MESSAGE,
  SAVE_QUESTION_ACTION,
  type SaveQuestionViewState,
} from "./save-belt-screen.ts";
import {
  reviewRowKeys,
  type SaveReviewContext,
} from "./save-review-selection-rebase.ts";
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

export type SaveGroupPortabilityState = SaveQuestionViewState &
  SaveReviewContext & {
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
  const { selectedCandidates } = state;
  const tracked = new Set([
    ...conflicts,
    ...Object.keys(selectedCandidates ?? {}),
  ]);
  const rowKeys = reviewRowKeys(question, tracked);
  const candidates = { byRef, ambiguousRows, original, tracked, rowKeys };
  if (!tracked.size) return { question, state, ...candidates };

  // Resolve the previous checkbox choices before collapsing a reference back
  // to a single row. A surviving sibling must never inherit a missing check.
  const selected = new Set(state.selected?.map(refKey));
  const matches = question.items.map((row, index) => {
    const key = refKey(row.ref);
    return (
      selected.has(key) &&
      (selectedCandidates?.[key]?.includes(rowKeys[index]) ?? true)
    );
  });
  // Save expands compatible references. If the expansion would include an
  // unchecked replacement, require a fresh check of that reference.
  question.items.forEach((row, index) => {
    const key = refKey(row.ref);
    if (!conflicts.has(key) && !matches[index]) selected.delete(key);
  });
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
    if (matches[index]) formSelection.push(ref);
    return { ...row, ref };
  });
  return {
    question: { ...question, items },
    state: { ...state, selected: state.selected && formSelection },
    ...candidates,
  };
}

type GroupDraft = ReturnType<typeof groupDraft>;

function selectedCandidates(draft: GroupDraft, selected: readonly ItemRef[]) {
  const keys = new Set(selected.map(refKey));
  const definitions: Record<string, string[]> = {};
  for (const [index, row] of draft.question.items.entries()) {
    const key = refKey(draft.original(row.ref));
    if (!draft.tracked.has(key)) continue;
    const candidates = (definitions[key] ??= []);
    if (keys.has(refKey(row.ref))) candidates.push(draft.rowKeys[index]);
  }
  for (const values of Object.values(definitions)) Object.freeze(values);
  return Object.freeze(definitions);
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

  return validationProblems(
    merged.items,
    state.name ?? question.suggestedName,
    impact.hasAddresslessTools,
  );
}

function beltText(items: readonly BeltItem[], name: string) {
  return JSON.stringify(
    { format_version: 1, name, version: "1.0.0", items },
    null,
    2,
  );
}

// Match Save's serialized size and validate independently of name errors.
function validationProblems(
  items: readonly BeltItem[],
  name: string,
  local: boolean,
) {
  const result = readBelt(beltText(items, name), local ? "local" : "portable");
  if (result.ok) return [];
  return [
    ...new Set(
      result.problems
        .filter((problem) => problem.field !== "name")
        .map((problem) => formatProblem(problem, items)),
    ),
  ];
}

function ambiguityMessage(draft: GroupDraft, ref: ItemRef) {
  const problem =
    draft.byRef.get(refKey(ref))?.length === 1
      ? "contains conflicting revisions"
      : "matches conflicting candidates";
  return `Selected item ${ref.kind}:${ref.id} ${problem}. Refresh the list.`;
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
  const problems = ambiguous
    ? [ambiguityMessage(draft, ambiguous)]
    : selectionProblems(draft, state, impact, selected);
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

// Save joins submission errors into one string. Revalidate the current draft
// separately: a discarded form index cannot be inferred from its remaining rows.
function currentFormMessage(
  question: SaveQuestion,
  state: SaveGroupPortabilityState,
  next?: SaveQuestionViewState,
) {
  const { message } = state;
  if (!message || message.startsWith("The belt could not be saved"))
    return message;
  const name = (next ?? state).name ?? question.suggestedName;
  const rejectedName =
    state.rejectedName ?? state.name ?? question.suggestedName;
  if (message === NAME_TAKEN_MESSAGE)
    return name === rejectedName ? message : undefined;

  const errors: string[] = [];
  if (
    message.startsWith("Invalid belt name.") &&
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name)
  )
    errors.push("Invalid belt name.");
  if (message.startsWith(MULTIPLE_NAMES_MESSAGE) && name === rejectedName)
    errors.push(MULTIPLE_NAMES_MESSAGE);
  if (!next && message.endsWith(INVALID_SELECTION_MESSAGE))
    errors.push(INVALID_SELECTION_MESSAGE);
  return errors.join(" ") || undefined;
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

  const { impact, status, snapshot, hasCompatibleSelection } = summarizeDraft(
    draft,
    change.state,
  );
  const portabilityRestored =
    hasCompatibleSelection &&
    !impact.hasAddresslessTools &&
    summarizeSaveSelectionPortabilityImpact(
      draft.question,
      selectionBeforeEdit(draft.question, values, draft.state),
    ).hasAddresslessTools;
  const announcement = `${change.announcement} ${portabilityRestored ? "Portability restored." : status}`;
  const selected = change.state.selected?.map((ref) =>
    Object.freeze({ ...draft.original(ref) }),
  );
  const message = currentFormMessage(question, state, change.state);
  return {
    ...change,
    group: { ...change.group, refs: change.group.refs.map(draft.original) },
    impact,
    portabilityRestored,
    announcement,
    state: {
      ...change.state,
      selected,
      message,
      rejectedName:
        message === NAME_TAKEN_MESSAGE
          ? (change.state.name ?? question.suggestedName)
          : undefined,
      selectedCandidates: selectedCandidates(
        draft,
        change.state.selected ?? [],
      ),
      feedbackFor: {
        question,
        selected,
        snapshot,
        announcement,
      },
    },
  };
}

// Give the change listener validation results and opaque equality keys. It
// needs neither the server addresses nor the underlying revisions to compare them.
function checkboxReview(draft: GroupDraft, message?: string) {
  const ids = new Map<string, number>();
  const id = (...parts: string[]) => {
    const key = JSON.stringify(parts);
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key);
  };
  // Each extra entry or tool adds its indented JSON and a comma and newline.
  const bytes = (value: unknown, indent: number) =>
    new TextEncoder().encode(
      JSON.stringify(value, null, 2).replace(/^/gm, " ".repeat(indent)),
    ).length + 2;
  const rows = draft.question.items.map(({ ref, item, checked }) => {
    const ambiguous = draft.ambiguousRows.get(refKey(ref));
    const common = {
      used: checked,
      group: item.kind === "skill" ? "Skills" : item.server + " tools",
      ref: id(refKey(ref)),
      ambiguous: ambiguous && ambiguityMessage(draft, ambiguous.ref),
    };
    const merged = mergeBeltItems([], [item]).items[0];
    const local =
      merged.kind === "tool" &&
      merged.package === undefined &&
      merged.url === undefined;
    const problems = validationProblems([merged], "draft", local);
    const entry = { ...common, problem: problems[0], bytes: bytes(merged, 4) };
    if (merged.kind === "skill")
      return {
        ...entry,
        key: id("skill", merged.repo, merged.path),
        version: id(merged.commit),
        label: merged.name,
      };
    const tools = merged.tools.map((tool) => ({
      name: tool.name,
      pin: id(tool.fingerprint),
      bytes: bytes(tool, 8),
    }));
    return {
      ...entry,
      key: id("tool", merged.server),
      version: id(JSON.stringify([merged.package, merged.url])),
      server: merged.server,
      local,
      tools,
      bytes: entry.bytes - tools.reduce((sum, tool) => sum + tool.bytes, 0),
    };
  });
  const notice = message?.endsWith(INVALID_SELECTION_MESSAGE)
    ? INVALID_SELECTION_MESSAGE
    : undefined;
  const error = notice ? message?.slice(0, -notice.length).trim() : message;
  return JSON.stringify({
    rows,
    notice,
    error,
    rejectedName:
      error && !error.startsWith("The belt could not be saved")
        ? (draft.state.name ?? draft.question.suggestedName)
        : undefined,
    // Replacing [] with a nonempty indented array adds two more spaces.
    baseBytes: beltText([], "").length + 2,
  });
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
  const impact = hasCompatibleSelection
    ? saveSelectionPortabilityImpact(draft.question, draft.state.selected)
    : el("section", { "aria-label": "Portability impact", hidden: true });
  const body = view.body.map((node) => {
    if (typeof node === "string" || node.tag !== "form") return node;
    const children = node.children.flatMap((child) => {
      if (
        typeof child === "string" ||
        child.tag !== "p" ||
        child.children[0] !==
          "For each server, select tools from only one origin."
      )
        return [child];
      return selectedRows.length
        ? []
        : [el("p", { "data-save-origin-hint": "" }, ...child.children)];
    });
    return {
      ...node,
      attrs: {
        ...node.attrs,
        "data-save-review": checkboxReview(
          draft,
          view.announcement ?? undefined,
        ),
      },
      children: [
        el("p", { "data-save-feedback": "" }, feedback),
        ...children,
        impact,
      ],
    };
  });
  return { ...view, body, announcement };
}
