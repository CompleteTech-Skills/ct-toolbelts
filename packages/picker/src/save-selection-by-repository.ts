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
  readonly commit: string;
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

// A plain SaveQuestionViewState is a fresh choice. Drafts returned by these
// transitions also remember the definitions behind each selected reference.
type RepositoryDraft = SaveQuestionViewState & {
  readonly selectedDefinitions?: Readonly<Record<string, readonly string[]>>;
};

export type SaveSelectionRepositoryOpenResult = {
  readonly repo: string;
  readonly state: RepositoryDraft;
  readonly view: PickerView;
};

export type SaveSelectionRepositoryApplyResult = {
  readonly status: "applied" | "cancelled" | "review-required";
  readonly repo: string;
  readonly state: RepositoryDraft;
  readonly selectedCount: number;
  readonly totalCount: number;
  readonly announcement: string;
  readonly view: PickerView;
};

function refKey(ref: ItemRef): string {
  return JSON.stringify([ref.kind, ref.id]);
}

function freezeRef(ref: ItemRef): ItemRef {
  return Object.freeze({ kind: ref.kind, id: ref.id });
}

function one(values: ActionValues, key: string): string | null {
  const entries = values[key];
  return entries?.length === 1 ? (entries[0] ?? null) : null;
}

const CLEARED_MESSAGE =
  "Some selected items changed or disappeared. Their selections were cleared. Please review before saving.";

const CONFLICT_MESSAGE =
  "A reference matches conflicting candidates. Refresh the list and review unambiguous candidates before applying changes.";

type CandidateBinding = {
  readonly definitions: Set<string>;
  readonly skillIdentities: Set<string | null>;
};

// Compare definitions in a fixed field order, independent of labels, defaults
// and candidate order. Discovery sites are part of the reviewed definition,
// but two listings of the same skill at different sites still identify it.
function candidateBindings(
  question: SaveQuestion,
): Map<string, CandidateBinding> {
  const byRef = new Map<string, CandidateBinding>();
  for (const { ref, item } of question.items) {
    const key = refKey(ref);
    const binding = byRef.get(key) ?? {
      definitions: new Set<string>(),
      skillIdentities: new Set<string | null>(),
    };
    if (item.kind === "skill") {
      const identity = [item.name, item.repo, item.path, item.commit];
      binding.skillIdentities.add(JSON.stringify(identity));
      binding.definitions.add(
        JSON.stringify([
          ref.kind,
          ref.id,
          item.kind,
          ...identity,
          item.found_on,
        ]),
      );
    } else {
      // Several tool rows may share a reference. Only a collision with a
      // skill makes that reference ambiguous for repository edits.
      binding.skillIdentities.add(null);
      binding.definitions.add(
        JSON.stringify([
          ref.kind,
          ref.id,
          item.kind,
          item.server,
          item.package,
          item.url,
          item.tools.map((tool) => [tool.name, tool.fingerprint]),
        ]),
      );
    }
    byRef.set(key, binding);
  }
  return byRef;
}

function repositoryBinding(
  bindings: ReadonlyMap<string, CandidateBinding>,
  keys: ReadonlySet<string>,
) {
  const definitions: string[] = [];
  let conflicting = false;
  for (const [key, binding] of bindings) {
    if (!keys.has(key)) continue;
    definitions.push(...binding.definitions);
    if (binding.skillIdentities.size > 1) conflicting = true;
  }
  return { snapshot: JSON.stringify(definitions.sort()), conflicting };
}

// Group the original wire values by typed reference. Only an exact match
// against current candidate definitions can restore a submitted selection.
function submittedDefinitions(entries: readonly string[]) {
  const byRef = new Map<string, string[]>();
  for (const value of entries) {
    let fields: unknown;
    try {
      fields = JSON.parse(value);
    } catch {
      continue;
    }
    if (
      !Array.isArray(fields) ||
      typeof fields[0] !== "string" ||
      typeof fields[1] !== "string"
    )
      continue;
    const key = JSON.stringify([fields[0], fields[1]]);
    const definitions = byRef.get(key) ?? [];
    definitions.push(value);
    byRef.set(key, definitions);
  }
  return byRef;
}

function currentSelection(
  question: SaveQuestion,
  state: RepositoryDraft,
  bindings = candidateBindings(question),
  fallback?: readonly string[],
  blockedKeys?: ReadonlySet<string>,
) {
  const selected = new Map<string, readonly string[]>();
  let droppedRefCount = 0;

  function include(key: string, previous?: readonly string[]) {
    const binding = bindings.get(key);
    if (!binding) {
      droppedRefCount++;
      return;
    }
    const current = [...binding.definitions];
    const original = previous && new Set(previous);
    if (
      !original ||
      (original.size === current.length &&
        current.every((value) => original.has(value)))
    ) {
      selected.set(key, current);
      return;
    }

    // A blocked edit must leave the original draft intact. Keep only
    // its old definitions, never the conflicting additions.
    if (
      blockedKeys?.has(key) &&
      binding.skillIdentities.size > 1 &&
      current.some((value) => original.has(value))
    ) {
      selected.set(key, [...original]);
    } else {
      droppedRefCount++;
    }
  }

  if (state.selected !== undefined) {
    for (const ref of state.selected) {
      if (!ref || typeof ref.kind !== "string" || typeof ref.id !== "string") {
        droppedRefCount++;
        continue;
      }
      const key = refKey(ref);
      include(key, state.selectedDefinitions?.[key]);
    }
  } else if (fallback !== undefined) {
    for (const [key, definitions] of submittedDefinitions(fallback)) {
      include(key, definitions);
    }
  } else {
    for (const item of question.items) {
      if (item.checked) include(refKey(item.ref));
    }
  }
  return { selected, droppedRefCount };
}

function draftSelection(
  question: SaveQuestion,
  definitions: ReadonlyMap<string, readonly string[]>,
) {
  const selected: ItemRef[] = [];
  const remaining = new Set(definitions.keys());
  for (const { ref } of question.items) {
    if (remaining.delete(refKey(ref))) {
      selected.push({ kind: ref.kind, id: ref.id });
    }
  }
  return { selected, selectedDefinitions: Object.fromEntries(definitions) };
}

function draftFields(
  question: SaveQuestion,
  state: RepositoryDraft,
  selectionField: "selected" | "draft-selected",
  bindings = candidateBindings(question),
): ViewNode[] {
  const { selected } = currentSelection(question, state, bindings);
  // Mark even an empty selection with the suggested name as a submitted draft.
  const fields = [el("input", { type: "hidden", name: "draft", value: "1" })];
  if (state.name !== undefined) {
    fields.push(
      el("input", { type: "hidden", name: "name", value: state.name }),
    );
  }
  for (const definitions of selected.values()) {
    for (const value of definitions) {
      fields.push(el("input", { type: "hidden", name: selectionField, value }));
    }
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
 * Uses typed `ItemRef` identity and checks any saved candidate definitions.
 * Distinguishes an explicitly cleared selection (`selected: []`) from an
 * omitted selection (`selected: undefined`). Never mutates `question` or
 * `state`.
 */
export function summarizeSaveSelectionByRepository(
  question: SaveQuestion,
  state: RepositoryDraft = {},
): SaveSelectionRepositorySummary {
  const { selected, droppedRefCount } = currentSelection(question, state);
  const byRepo = new Map<string, SaveSelectionRepositoryItem[]>();
  let totalCount = 0;
  let selectedCount = 0;
  let initialCheckedCount = 0;
  let toolCount = 0;
  let selectedToolCount = 0;

  question.items.forEach((entry, index) => {
    totalCount++;
    const checked = selected.has(refKey(entry.ref));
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
      commit: entry.item.commit,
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
  state: RepositoryDraft = {},
): PickerView {
  const summary = summarizeSaveSelectionByRepository(question, state);
  return renderOverview(question, state, summary);
}

function renderOverview(
  question: SaveQuestion,
  state: RepositoryDraft,
  summary: SaveSelectionRepositorySummary,
): PickerView {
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
  state: RepositoryDraft = {},
): PickerView | null {
  const summary = summarizeSaveSelectionByRepository(question, state);
  const group = summary.repositories.find((entry) => entry.repo === repo);
  if (!group) return null;

  const bindings = candidateBindings(question);
  const reviewed = repositoryBinding(
    bindings,
    new Set(group.items.map((item) => refKey(item.ref))),
  );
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
    ...draftFields(question, state, "draft-selected", bindings),
    ...(reviewed.conflicting
      ? [el("p", { role: "status" }, CONFLICT_MESSAGE)]
      : []),
    el(
      "fieldset",
      reviewed.conflicting ? { disabled: true } : {},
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
              value: refKey(item.ref),
              ...(item.checked ? { checked: true } : {}),
              "aria-describedby": statusId,
            }),
            item.label,
            " ",
            el("code", {}, item.path),
            " at ",
            el("code", {}, item.commit),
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
        ...(reviewed.conflicting ? { disabled: true } : {}),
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
        { [SAVE_SELECTION_REPO_FIELD]: repo, reviewed: reviewed.snapshot },
        ...children,
      ),
    ],
    announcement: reviewed.conflicting
      ? CONFLICT_MESSAGE
      : (state.message ?? null),
  };
}

/**
 * Open a single repository review view from the overview form submission.
 * Returns `null` if no valid repository was requested.
 */
export function openSaveSelectionRepositoryReview(
  question: SaveQuestion,
  values: ActionValues,
  state: RepositoryDraft = {},
): SaveSelectionRepositoryOpenResult | null {
  if (one(values, "action") !== SAVE_SELECTION_REPO_ACTION) return null;
  const repo = one(values, SAVE_SELECTION_REPO_OPEN_FIELD);
  if (repo === null) return null;

  // The overview has no editable draft fields. Its snapshot only fills gaps.
  const hasSubmittedForm =
    one(values, "draft") === "1" ||
    Object.hasOwn(values, "selected") ||
    Object.hasOwn(values, "name");
  const { selected, droppedRefCount } = currentSelection(
    question,
    state,
    candidateBindings(question),
    hasSubmittedForm ? (values.selected ?? []) : undefined,
  );
  const name = state.name ?? one(values, "name") ?? undefined;
  const nextState: RepositoryDraft = {
    ...state,
    ...(name === undefined ? {} : { name }),
    ...draftSelection(question, selected),
    ...(droppedRefCount ? { message: CLEARED_MESSAGE } : {}),
  };
  const view = saveSelectionRepositoryReviewView(question, repo, nextState);
  if (!view) return null;
  return { repo, state: nextState, view };
}

/**
 * Apply or cancel edits from one repository review form.
 *
 * On `apply`, only items belonging to the reviewed repository are updated from
 * `values.selected`. On `cancel`, checkbox edits are discarded. Both preserve
 * the draft name and unrelated selections whose definitions still match.
 * Pass the returned state through unchanged, or supply a fresh
 * `SaveQuestionViewState` for selections made against the current question.
 * A missing, changed or ambiguous review requires a fresh form before edits.
 */
export function applySaveSelectionRepositoryReview(
  question: SaveQuestion,
  values: ActionValues,
  state: RepositoryDraft = {},
): SaveSelectionRepositoryApplyResult | null {
  if (one(values, "action") !== SAVE_SELECTION_REPO_ACTION) return null;
  const repo = one(values, SAVE_SELECTION_REPO_FIELD);
  const choice = one(values, SAVE_SELECTION_REPO_CHOICE_FIELD);
  if (repo === null || (choice !== "apply" && choice !== "cancel")) {
    return null;
  }

  const repoItems = question.items.filter(
    ({ item }) => item.kind === "skill" && item.repo === repo,
  );
  if (repoItems.length === 0) return null;

  const bindings = candidateBindings(question);
  const repoKeys = new Set(repoItems.map((entry) => refKey(entry.ref)));
  const reviewed = repositoryBinding(bindings, repoKeys);

  // Only fill gaps from the original draft, never from edited checkboxes.
  const hasDraft = one(values, "draft") === "1";
  const name = state.name ?? (hasDraft ? one(values, "name") : null);
  const { selected, droppedRefCount } = currentSelection(
    question,
    state,
    bindings,
    hasDraft ? (values["draft-selected"] ?? []) : undefined,
    choice === "apply" && reviewed.conflicting ? repoKeys : undefined,
  );
  let status: SaveSelectionRepositoryApplyResult["status"];
  if (choice === "cancel") {
    status = "cancelled";
  } else if (
    reviewed.conflicting ||
    one(values, "reviewed") !== reviewed.snapshot
  ) {
    status = "review-required";
  } else {
    status = "applied";
    const submitted = new Set(values.selected ?? []);
    for (const key of repoKeys) {
      const binding = bindings.get(key);
      if (submitted.has(key) && binding)
        selected.set(key, [...binding.definitions]);
      else selected.delete(key);
    }
  }

  // A blocked draft can retain definitions for recovery that are no longer
  // selected in the current overview.
  const draft: RepositoryDraft = {
    ...state,
    ...(name === null ? {} : { name }),
    ...draftSelection(question, selected),
  };
  const summary = summarizeSaveSelectionByRepository(question, draft);
  const group = summary.repositories.find((entry) => entry.repo === repo);
  if (!group) return null;
  const { selectedCount, totalCount } = group;
  const counts = `${selectedCount} of ${totalCount} selected`;
  let announcement: string;
  if (status === "review-required") {
    announcement = reviewed.conflicting
      ? CONFLICT_MESSAGE
      : `${repo}: The skills have changed or the review is missing. Please review again before applying changes.`;
  } else if (status === "cancelled") {
    announcement = droppedRefCount
      ? `${repo}: review cancelled. ${counts}.`
      : `${repo}: review cancelled. ${counts}; draft unchanged.`;
  } else {
    announcement = `${repo}: ${counts}. ${summary.selectedCount} of ${summary.totalCount} items selected overall.`;
  }
  if (droppedRefCount > 0) {
    announcement += ` ${CLEARED_MESSAGE}`;
  }
  const nextState = { ...draft, message: announcement };

  return {
    status,
    repo,
    state: nextState,
    selectedCount,
    totalCount,
    announcement,
    view: renderOverview(question, nextState, summary),
  };
}
