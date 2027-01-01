import { isDeepStrictEqual } from "node:util";
import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  rankIndexEntries,
  searchIndex,
  searchValueMatchesQueryWord,
  type ScoredEntry,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import type { LocalQuerySession } from "../../core/src/local-query-pages.ts";
import { explainQueryPhraseFieldBoundaries } from "../../core/src/query-phrase-field-boundaries.ts";
import {
  startFilteredNavigation,
  type FilteredNavigationState,
} from "./filtered-result-navigation.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

// Filtered navigation checks the original characters before search applies NFKC.
const MAX_TEXT_LENGTH = 200;
const SEARCHABLE_CHARACTER = /[\p{L}\p{M}\p{N}]/u;

const OTHER_FILTER_NAMES: readonly FilterName[] = ["category", "kind"];

export type MatchedTaskEvidence = {
  readonly task: Task;
  readonly words: readonly string[];
};

export type SplitTaskCandidate = {
  readonly id: string;
  readonly name: string;
  readonly kind: IndexEntry["kind"]["value"];
  readonly taskOrigin: FieldOrigin;
  readonly tasks: readonly Task[];
  readonly matchedWords: readonly string[];
  readonly matchedTasks: readonly MatchedTaskEvidence[];
  readonly stillHiddenBy: readonly FilterName[];
};

export type FilterRecoveryValueBoundaries = {
  readonly candidates: readonly SplitTaskCandidate[];
  readonly preservedFilters: IndexFilters;
  readonly restoredCount: number;
  readonly label: string;
  readonly announcement: string;
  readonly section: ViewElement;
};

function displayName(name: string): string {
  return cleanOneLine(name.replace(/\uFEFF/g, "")).normalize("NFC");
}

function nameKey(name: string): string {
  return displayName(name.replace(/\p{Default_Ignorable_Code_Point}/gu, ""));
}

function displayId(id: string): string {
  const escape =
    id === id.normalize("NFC")
      ? /[%\s\p{Default_Ignorable_Code_Point}]/gu
      : /[%\s]|[^\p{ASCII}\p{Surrogate}]/gu;
  return id.replace(escape, encodeURIComponent);
}

function resultCountText(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function originDescription(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "inferred (worked out by Tool Belts)"
    : "stated by the source";
}

function filterDisplayLabel(name: FilterName, filters: IndexFilters): string {
  if (name === "category") return `category “${filters.category}”`;
  if (name === "kind") return `type “${filters.kind}”`;
  return `task “${filters.task}”`;
}

function copyFiltersWithoutTask(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function inspectSplitTaskEntry(
  scored: ScoredEntry,
  taskFilter: string,
  session?: LocalQuerySession,
): SplitTaskCandidate | null {
  if (!scored.hiddenBy.includes("task")) return null;
  // A refresh can replace the metadata under an existing ID.
  const entry = session ? session.details(scored.entry.id) : scored.entry;
  if (!entry || !isDeepStrictEqual(entry, scored.entry)) return null;
  const taskField = entry.tasks;
  if (!taskField || taskField.value.length < 2) return null;

  // Phrase detail only reports matched words. Check that the tasks together
  // cover every term search uses for the filter.
  const allTasks = taskField.value.map(taskText).join(" ");
  if (!searchValueMatchesQueryWord(allTasks, taskFilter)) return null;
  const detail = explainQueryPhraseFieldBoundaries([entry], entry.id, {
    text: taskFilter,
  });
  if (detail.status !== "available") return null;
  const boundary = detail.fields.find(({ field }) => field === "task");
  if (!boundary || boundary.anySingleValueAccountsForEveryMatchedWord)
    return null;

  const wordsByTask = new Map(
    boundary.values.map(({ value, matchedWords }) => [value, matchedWords]),
  );
  const matchedTasks = taskField.value.flatMap((task) => {
    const words = wordsByTask.get(taskText(task));
    return words ? [{ task: cloneTask(task), words }] : [];
  });

  const stillHiddenBy = OTHER_FILTER_NAMES.filter((name) =>
    scored.hiddenBy.includes(name),
  );

  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind.value,
    taskOrigin: taskField.origin,
    tasks: taskField.value.map(cloneTask),
    matchedWords: boundary.matchedWords,
    matchedTasks,
    stillHiddenBy,
  };
}

function remainingConstraintText(
  stillHiddenBy: readonly FilterName[],
  filters: IndexFilters,
): string {
  if (stillHiddenBy.length === 0) {
    return "Removing the task filter would show this match.";
  }
  const labels = stillHiddenBy.map((name) => filterDisplayLabel(name, filters));
  return `If you remove the task filter, this match will still be hidden by ${labels.join(" and ")}.`;
}

function summarizeOrigins(candidates: readonly SplitTaskCandidate[]): string {
  const hasInferred = candidates.some((c) => c.taskOrigin === "worked-out");
  const hasStated = candidates.some((c) => c.taskOrigin === "stated");
  if (hasInferred && hasStated) {
    return "Some task values were inferred (worked out by Tool Belts) and others were stated by the source.";
  }
  if (hasInferred) {
    return "These task values were inferred (worked out by Tool Belts).";
  }
  return "These task values were stated by the source.";
}

function buildSection(
  candidates: readonly SplitTaskCandidate[],
  text: string,
  filters: IndexFilters,
  preservedFilters: IndexFilters,
  terms: string,
  label: string,
  announcement: string,
): ViewElement {
  const heading = "Why the task filter hides matches";
  const names = new Map<string, number>();
  for (const candidate of candidates) {
    const key = nameKey(candidate.name);
    names.set(key, (names.get(key) ?? 0) + 1);
  }

  const rows = candidates.map((candidate) => {
    const name = displayName(candidate.name);
    const identity =
      names.get(nameKey(candidate.name)) === 1
        ? ""
        : ` (${displayId(candidate.id)})`;
    const pairList = candidate.matchedTasks.map(({ task, words }) =>
      el(
        "li",
        {},
        `${task.verb} — ${task.object} (matched: ${words.join(", ")})`,
      ),
    );
    return el(
      "li",
      {},
      el("h3", {}, `${name} — ${candidate.kind}${identity}`),
      el(
        "p",
        {},
        `Task values were ${originDescription(candidate.taskOrigin)}. The terms ${terms} are split across these indexed tasks.`,
      ),
      { tag: "ul", attrs: {}, children: pairList },
      el("p", {}, remainingConstraintText(candidate.stillHiddenBy, filters)),
    );
  });

  const control = actionForm(
    "filter-index",
    { text, ...preservedFilters },
    el("button", { type: "submit", id: "remove-task-filter" }, label),
  );

  return el(
    "section",
    { id: "task-value-boundary-recovery", "aria-label": heading },
    el("h2", {}, heading),
    el("p", {}, announcement),
    el("p", {}, "Your filters have not changed."),
    { tag: "ol", attrs: {}, children: rows },
    control,
  );
}

function prepareEntries(entries: readonly IndexEntry[]): IndexEntry[] {
  return entries.map((entry) => inferFields(structuredClone(entry)));
}

function buildFromEvidence(
  entries: readonly IndexEntry[],
  inputText: string,
  inputFilters: IndexFilters,
  session?: LocalQuerySession,
): FilterRecoveryValueBoundaries | null {
  const text = inputText.trim();
  const { task } = inputFilters;
  if (
    text.length > MAX_TEXT_LENGTH ||
    !SEARCHABLE_CHARACTER.test(text) ||
    task === undefined ||
    !SEARCHABLE_CHARACTER.test(task)
  ) {
    return null;
  }

  // Use only picker filters for both rankings and the submitted form.
  const preservedFilters = copyFiltersWithoutTask(inputFilters);
  const filters = { ...preservedFilters, task };
  const ranked = rankIndexEntries(entries, { text, filters });
  if (ranked.visible.length > 0) return null;

  const candidates = ranked.hidden
    .map((scored) => inspectSplitTaskEntry(scored, task, session))
    .filter((item): item is SplitTaskCandidate => item !== null);
  if (candidates.length === 0) return null;

  const restoredCount = searchIndex(entries, {
    text,
    filters: preservedFilters,
    limit: 1,
  }).total;

  const countText = resultCountText(restoredCount);
  const label = `Remove task filter (${countText})`;
  const matchWord =
    candidates.length === 1
      ? "1 hidden match has"
      : `${candidates.length} hidden matches have`;
  const blockedCount = candidates.filter(
    (c) => c.stillHiddenBy.length > 0,
  ).length;
  const blockedSentence =
    blockedCount > 0
      ? blockedCount === candidates.length
        ? " Another active filter still excludes it."
        : ` Another active filter still excludes ${blockedCount} of them.`
      : "";
  const blockedNotice =
    blockedCount > 1 && blockedCount === candidates.length
      ? " Another active filter still excludes them."
      : blockedSentence;
  // Every candidate covers the same terms in query order. The original
  // filter label can also contain words that search ignored.
  const terms = new Intl.ListFormat("en").format(
    candidates[0].matchedWords.map((word) => `“${word}”`),
  );
  const announcement = `No results match all active filters. ${matchWord} the required terms split across separate indexed tasks.${blockedNotice} For the task filter “${task}”, one indexed task must match all the search terms (${terms}). ${summarizeOrigins(candidates)} Removing the task filter previews ${countText}.`;

  return {
    candidates,
    preservedFilters,
    restoredCount,
    label,
    announcement,
    section: buildSection(
      candidates,
      text,
      filters,
      preservedFilters,
      terms,
      label,
      announcement,
    ),
  };
}

/**
 * Explain an empty task-filter result when the terms used by search match
 * separate indexed tasks of a hidden match. Raw index entries
 * need the same inference as filtered navigation. Use "prepared" for query
 * details to preserve the exact task pairs that were searched.
 */
export function buildFilterRecoveryValueBoundaries(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
  source: "raw" | "prepared" = "raw",
): FilterRecoveryValueBoundaries | null {
  const evidence = source === "prepared" ? entries : prepareEntries(entries);
  return buildFromEvidence(evidence, text, filters);
}

// The navigation form lists tasks from the current index. If the last source
// of the active task disappeared, a native select would submit "Any" instead.
function keepTaskSelected(view: PickerView, task: string): PickerView {
  function visit(node: ViewNode): ViewNode {
    if (typeof node === "string") return node;
    if (node.tag !== "select") {
      return { ...node, children: node.children.map(visit) };
    }
    if (
      node.attrs.id !== "filter-task" ||
      node.children.some(
        (option) => typeof option !== "string" && option.attrs.selected,
      )
    ) {
      return node;
    }
    return {
      ...node,
      children: [
        ...node.children,
        el("option", { value: task, selected: true }, task),
      ],
    };
  }
  return { ...view, body: view.body.map(visit) };
}

/**
 * Read the same local index used for submission once per render. Only explain
 * unchanged session entries, but count every current hit after task removal.
 * Render the returned state's view and pass that state as `previous` to
 * handleFilteredNavigation so selection uses the page the user saw.
 */
export function filterRecoveryValueBoundariesView(
  state: FilteredNavigationState,
  index: Pick<LocalIndex, "all">,
): FilteredNavigationState {
  const { text, filters, result, session, selectedEntry } = state;
  if (
    selectedEntry ||
    !result ||
    result.total > 0 ||
    !session ||
    !filters.task
  ) {
    return state;
  }

  // An array from an older caller may predate a refresh.
  if (typeof index.all !== "function") return state;
  const snapshot = index.all();
  // The last hidden match may have disappeared. Refresh the surrounding
  // navigation even when there is no longer a split task to explain.
  const current = startFilteredNavigation(
    { all: () => snapshot },
    { text, filters, limit: state.limit },
  );
  const view = keepTaskSelected(current.view, filters.task);
  const recovery =
    current.result?.total === 0 && current.result.hidden.total > 0
      ? buildFromEvidence(prepareEntries(snapshot), text, filters, session)
      : null;
  if (!recovery) return { ...current, view };

  const body = [...view.body];
  const position = body.findIndex(
    (node) =>
      typeof node !== "string" && node.attrs["aria-label"] === "Hidden matches",
  );
  body.splice(position < 0 ? body.length : position, 0, recovery.section);
  return {
    ...current,
    view: {
      ...view,
      body,
      announcement: [view.announcement, recovery.announcement]
        .filter(Boolean)
        .join(" "),
    },
  };
}
