/** Companion view to review and adjust skill selections grouped by repository. */

import type { SaveQuestion } from "../../core/src/save-question.ts";
import type { ItemRef } from "../../core/src/session-events.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";
import type { SaveQuestionViewState } from "./save-belt-screen.ts";

export const SAVE_SELECTION_REPO_ACTION = "save-selection-by-repository";
export const SAVE_SELECTION_REPO_OPEN_FIELD = "review-repository";
export const SAVE_SELECTION_REPO_FIELD = "repository";
export const SAVE_SELECTION_REPO_CHOICE_FIELD = "repo-choice";

export type SaveSelectionRepositoryItem = {
  readonly index: number;
  readonly ref: ItemRef;
  readonly label: string;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly checked: boolean;
  readonly initialChecked: boolean;
  readonly changed: boolean;
};

export type SaveSelectionRepositoryGroup = {
  readonly repo: string;
  readonly items: readonly SaveSelectionRepositoryItem[];
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly initialCheckedCount: number;
  readonly changedCount: number;
};

export type SaveSelectionRepositorySummary = {
  readonly name: string;
  readonly suggestedName: string;
  readonly repositories: readonly SaveSelectionRepositoryGroup[];
  readonly totalCount: number;
  readonly selectedCount: number;
  readonly initialCheckedCount: number;
  readonly toolCount: number;
  readonly selectedToolCount: number;
  readonly droppedRefCount: number;
};

export type SaveSelectionRepositoryOpenResult = {
  readonly repo: string;
  readonly state: SaveQuestionViewState;
  readonly view: PickerView;
};

export type SaveSelectionRepositoryApplyResult = {
  readonly status: "applied" | "cancelled";
  readonly repo: string;
  readonly state: SaveQuestionViewState;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly announcement: string;
  readonly view: PickerView;
};

function refKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

function refValue(ref: ItemRef): string {
  return JSON.stringify([ref.kind, ref.id]);
}

function resolveRefs(
  question: SaveQuestion,
  entries: readonly string[],
): ItemRef[] {
  const refs: ItemRef[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(entry);
    } catch {
      continue;
    }
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      typeof parsed[1] !== "string"
    )
      continue;
    const key = `${parsed[0]}\0${parsed[1]}`;
    const item = question.items.find(
      (candidate) => refKey(candidate.ref) === key,
    );
    if (item === undefined) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    refs.push(item.ref);
  }
  return refs;
}

function currentSelection(
  question: SaveQuestion,
  state: SaveQuestionViewState,
): { selectedKeys: Set<string>; droppedRefCount: number } {
  const knownKeys = new Set(question.items.map((item) => refKey(item.ref)));
  const selectedKeys = new Set<string>();
  let droppedRefCount = 0;

  if (state.selected === undefined) {
    for (const item of question.items) {
      if (item.checked) selectedKeys.add(refKey(item.ref));
    }
    return { selectedKeys, droppedRefCount };
  }

  for (const ref of state.selected) {
    if (
      !ref ||
      typeof ref !== "object" ||
      typeof ref.kind !== "string" ||
      typeof ref.id !== "string"
    ) {
      droppedRefCount++;
      continue;
    }
    const key = refKey(ref);
    if (knownKeys.has(key)) {
      selectedKeys.add(key);
    } else {
      droppedRefCount++;
    }
  }
  return { selectedKeys, droppedRefCount };
}

function refsInQuestionOrder(
  question: SaveQuestion,
  selectedKeys: ReadonlySet<string>,
): ItemRef[] {
  const refs: ItemRef[] = [];
  for (const item of question.items) {
    if (selectedKeys.has(refKey(item.ref))) {
      refs.push({ kind: item.ref.kind, id: item.ref.id });
    }
  }
  return refs;
}

function draftFields(
  question: SaveQuestion,
  state: SaveQuestionViewState,
  selectionField: "selected" | "draft-selected",
): ViewNode[] {
  const { selectedKeys } = currentSelection(question, state);
  // Mark even an empty selection with the suggested name as a submitted draft.
  const fields = [el("input", { type: "hidden", name: "draft", value: "1" })];
  if (state.name !== undefined) {
    fields.push(
      el("input", { type: "hidden", name: "name", value: state.name }),
    );
  }
  for (const ref of refsInQuestionOrder(question, selectedKeys)) {
    fields.push(
      el("input", {
        type: "hidden",
        name: selectionField,
        value: refValue(ref),
      }),
    );
  }
  return fields;
}

function usedStatusText(initialChecked: boolean): string {
  return initialChecked ? "Used in this session" : "Unused in this session";
}

function checkedStatusText(checked: boolean): string {
  return checked ? "Selected" : "Not selected";
}

function formatCount(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * Summarize skill candidates grouped by repository against the current draft.
 *
 * Uses typed `ItemRef` identity strictly, never display name or folder path,
 * and distinguishes an explicitly cleared selection (`selected: []`) from an
 * omitted selection (`selected: undefined`). Never mutates `question` or
 * `state`.
 */
export function summarizeSaveSelectionByRepository(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): SaveSelectionRepositorySummary {
  const { selectedKeys, droppedRefCount } = currentSelection(question, state);
  const byRepo = new Map<string, SaveSelectionRepositoryItem[]>();
  let totalCount = 0;
  let selectedCount = 0;
  let initialCheckedCount = 0;
  let toolCount = 0;
  let selectedToolCount = 0;

  question.items.forEach((entry, index) => {
    totalCount++;
    const checked = selectedKeys.has(refKey(entry.ref));
    if (checked) selectedCount++;
    if (entry.checked) initialCheckedCount++;

    if (entry.item.kind === "tool") {
      toolCount += entry.item.tools.length;
      if (checked) selectedToolCount += entry.item.tools.length;
      return;
    }

    const itemSummary: SaveSelectionRepositoryItem = Object.freeze({
      index,
      ref: freezeRef(entry.ref),
      label: entry.label,
      name: entry.item.name,
      repo: entry.item.repo,
      path: entry.item.path,
      checked,
      initialChecked: entry.checked,
      changed: checked !== entry.checked,
    });
    const list = byRepo.get(entry.item.repo);
    if (list) {
      list.push(itemSummary);
    } else {
      byRepo.set(entry.item.repo, [itemSummary]);
    }
  });

  const repositories: SaveSelectionRepositoryGroup[] = [];
  for (const [repo, items] of byRepo) {
    let repoSelected = 0;
    let repoInitial = 0;
    let repoChanged = 0;
    for (const item of items) {
      if (item.checked) repoSelected++;
      if (item.initialChecked) repoInitial++;
      if (item.changed) repoChanged++;
    }
    repositories.push(
      Object.freeze({
        repo,
        items: Object.freeze(items),
        selectedCount: repoSelected,
        totalCount: items.length,
        initialCheckedCount: repoInitial,
        changedCount: repoChanged,
      }),
    );
  }

  return Object.freeze({
    name: state.name ?? question.suggestedName,
    suggestedName: question.suggestedName,
    repositories: Object.freeze(repositories),
    totalCount,
    selectedCount,
    initialCheckedCount,
    toolCount,
    selectedToolCount,
    droppedRefCount,
  });
}

/**
 * Render the companion overview showing every repository group, each skill's
 * path, current checked state, and original used-item default.
 *
 * This view does not include a final save button; saving only happens through
 * the ordinary `saveQuestionView` / `submitSaveQuestion` flow.
 */
export function saveSelectionByRepositoryOverviewView(
  question: SaveQuestion,
  state: SaveQuestionViewState = {},
): PickerView {
  const summary = summarizeSaveSelectionByRepository(question, state);

  const children: ViewNode[] = [
    el("h2", {}, "Skills by repository"),
    el("p", {}, "Draft name: ", el("code", {}, summary.name)),
    el(
      "p",
      {},
      `${summary.selectedCount} of ${summary.totalCount} items selected overall (${formatCount(summary.selectedToolCount, "server tool", "server tools")} selected).`,
    ),
  ];

  if (state.message !== undefined && state.message.length > 0) {
    children.push(el("p", { role: "status" }, state.message));
  }

  if (summary.droppedRefCount > 0) {
    children.push(
      el(
        "p",
        { role: "status" },
        `${formatCount(summary.droppedRefCount, "previous selection is", "previous selections are")} no longer in the candidate set.`,
      ),
    );
  }

  const formChildren = draftFields(question, state, "selected");

  if (summary.repositories.length === 0) {
    children.push(el("p", {}, "No skill repositories in this draft."));
  } else {
    for (const group of summary.repositories) {
      formChildren.push(
        el(
          "section",
          { "aria-label": group.repo },
          el("h3", {}, group.repo),
          el(
            "p",
            {},
            `${group.selectedCount} of ${group.totalCount} selected (${group.initialCheckedCount} used in this session).`,
          ),
          el(
            "ul",
            {},
            ...group.items.map((item) =>
              el(
                "li",
                {},
                el("strong", {}, item.label),
                " ",
                el("code", {}, item.path),
                el("small", {}, ` (${item.ref.kind}: ${item.ref.id})`),
                " — ",
                el("span", {}, checkedStatusText(item.checked)),
                " ",
                el("small", {}, `(${usedStatusText(item.initialChecked)})`),
              ),
            ),
          ),
          el(
            "button",
            {
              type: "submit",
              name: SAVE_SELECTION_REPO_OPEN_FIELD,
              value: group.repo,
              formnovalidate: true,
            },
            `Review ${group.repo}`,
          ),
        ),
      );
    }
    children.push(actionForm(SAVE_SELECTION_REPO_ACTION, {}, ...formChildren));
  }

  return {
    title: "Skills by repository",
    body: children,
    announcement: state.message ?? null,
  };
}

/**
 * Render the focused review form for one repository while keeping the draft
 * name and every unrelated selection (other repositories and server tools).
 *
 * Returns `null` when `repo` is not present in `question`.
 */
export function saveSelectionRepositoryReviewView(
  question: SaveQuestion,
  repo: string,
  state: SaveQuestionViewState = {},
): PickerView | null {
  const summary = summarizeSaveSelectionByRepository(question, state);
  const group = summary.repositories.find((entry) => entry.repo === repo);
  if (!group) return null;

  const unrelatedSkillCount = summary.repositories
    .filter((entry) => entry.repo !== repo)
    .reduce((sum, entry) => sum + entry.selectedCount, 0);

  const children: ViewNode[] = [
    el("h2", {}, `Review repository: ${repo}`),
    el("p", {}, "Draft name: ", el("code", {}, summary.name)),
    el(
      "p",
      {},
      `Other selections kept: ${formatCount(unrelatedSkillCount, "skill", "skills")} in other repositories and ${formatCount(summary.selectedToolCount, "server tool", "server tools")}.`,
    ),
    ...draftFields(question, state, "draft-selected"),
    el(
      "fieldset",
      {},
      el("legend", {}, `Skills in ${repo}`),
      ...group.items.map((item) => {
        const statusId = `save-repo-item-status-${item.index}`;
        return el(
          "div",
          {},
          el(
            "label",
            {},
            el("input", {
              type: "checkbox",
              name: "selected",
              value: refValue(item.ref),
              ...(item.checked ? { checked: true } : {}),
              "aria-describedby": statusId,
            }),
            item.label,
            " ",
            el("code", {}, item.path),
            el("small", {}, ` (${item.ref.kind}: ${item.ref.id})`),
          ),
          " ",
          el("small", { id: statusId }, usedStatusText(item.initialChecked)),
        );
      }),
    ),
    el(
      "button",
      {
        type: "submit",
        name: SAVE_SELECTION_REPO_CHOICE_FIELD,
        value: "apply",
      },
      "Apply changes and return",
    ),
    el(
      "button",
      {
        type: "submit",
        name: SAVE_SELECTION_REPO_CHOICE_FIELD,
        value: "cancel",
        formnovalidate: true,
      },
      "Cancel and return",
    ),
  ];

  return {
    title: `Review ${repo}`,
    body: [
      actionForm(
        SAVE_SELECTION_REPO_ACTION,
        { [SAVE_SELECTION_REPO_FIELD]: repo },
        ...children,
      ),
    ],
    announcement: state.message ?? null,
  };
}

/**
 * Open a single repository review view from the overview form submission.
 * Returns `null` if no valid repository was requested.
 */
export function openSaveSelectionRepositoryReview(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState = {},
): SaveSelectionRepositoryOpenResult | null {
  if (one(values, "action") !== SAVE_SELECTION_REPO_ACTION) return null;
  const repo = one(values, SAVE_SELECTION_REPO_OPEN_FIELD);
  if (repo === null) return null;

  // The overview has no editable draft fields. Its snapshot only fills gaps.
  const hasSubmittedForm =
    one(values, "draft") === "1" ||
    Object.hasOwn(values, "selected") ||
    Object.hasOwn(values, "name");
  const selected =
    state.selected === undefined && hasSubmittedForm
      ? resolveRefs(question, values.selected ?? [])
      : refsInQuestionOrder(
          question,
          currentSelection(question, state).selectedKeys,
        );
  const name = state.name ?? one(values, "name") ?? undefined;
  const nextState: SaveQuestionViewState = {
    ...state,
    ...(name === undefined ? {} : { name }),
    selected,
  };
  const view = saveSelectionRepositoryReviewView(question, repo, nextState);
  if (!view) return null;
  return { repo, state: nextState, view };
}

/**
 * Apply or cancel edits from one repository review form.
 *
 * On `apply`, only items belonging to the reviewed repository are updated from
 * `values.selected`; the draft name and every unrelated selection (including
 * other repositories and server tools) are preserved. On `cancel`, the draft
 * state is returned without applying any checkbox changes from the form.
 */
export function applySaveSelectionRepositoryReview(
  question: SaveQuestion,
  values: ActionValues,
  state: SaveQuestionViewState = {},
): SaveSelectionRepositoryApplyResult | null {
  if (one(values, "action") !== SAVE_SELECTION_REPO_ACTION) return null;
  const repo = one(values, SAVE_SELECTION_REPO_FIELD);
  const choice = one(values, SAVE_SELECTION_REPO_CHOICE_FIELD);
  if (repo === null || (choice !== "apply" && choice !== "cancel")) {
    return null;
  }

  const repoItems = question.items.flatMap((item, index) =>
    item.item.kind === "skill" && item.item.repo === repo
      ? [{ item, index }]
      : [],
  );
  if (repoItems.length === 0) return null;

  // The review's original refs are a fallback when no draft was passed back.
  // Keep them separate from the edited checkboxes, including on cancel.
  const draft = { ...state };
  const hasDraft = one(values, "draft") === "1";
  if (hasDraft) {
    draft.selected ??= resolveRefs(question, values["draft-selected"] ?? []);
  }
  const name = one(values, "name");
  if (name !== null && (hasDraft || choice === "apply")) draft.name ??= name;

  const repoKeys = new Set(repoItems.map((entry) => refKey(entry.item.ref)));
  const { selectedKeys: stateSelectedKeys } = currentSelection(question, draft);

  if (choice === "cancel") {
    const selected = refsInQuestionOrder(question, stateSelectedKeys);
    const selectedCount = repoItems.filter((entry) =>
      stateSelectedKeys.has(refKey(entry.item.ref)),
    ).length;
    const announcement = `${repo}: review cancelled. ${selectedCount} of ${repoItems.length} selected; draft unchanged.`;
    const nextState: SaveQuestionViewState = {
      ...draft,
      selected,
      message: announcement,
    };
    return {
      status: "cancelled",
      repo,
      state: nextState,
      selectedCount,
      totalCount: repoItems.length,
      announcement,
      view: saveSelectionByRepositoryOverviewView(question, nextState),
    };
  }

  const unrelatedKeys = new Set<string>();
  for (const ref of refsInQuestionOrder(question, stateSelectedKeys)) {
    const key = refKey(ref);
    if (!repoKeys.has(key)) {
      unrelatedKeys.add(key);
    }
  }

  const submittedRepoKeys = new Set<string>();
  for (const ref of resolveRefs(question, values.selected ?? [])) {
    const key = refKey(ref);
    if (repoKeys.has(key)) {
      submittedRepoKeys.add(key);
    }
  }

  const nextSelectedKeys = new Set<string>([
    ...unrelatedKeys,
    ...submittedRepoKeys,
  ]);
  const selected = refsInQuestionOrder(question, nextSelectedKeys);
  const selectedCount = submittedRepoKeys.size;
  const announcement = `${repo}: ${selectedCount} of ${repoItems.length} selected. ${selected.length} of ${question.items.length} items selected overall.`;
  const nextState: SaveQuestionViewState = {
    ...draft,
    selected,
    message: announcement,
  };

  return {
    status: "applied",
    repo,
    state: nextState,
    selectedCount,
    totalCount: repoItems.length,
    announcement,
    view: saveSelectionByRepositoryOverviewView(question, nextState),
  };
}
