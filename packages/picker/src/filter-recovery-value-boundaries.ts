import { isDeepStrictEqual } from "node:util";
import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "../../core/src/index-entry.ts";
import {
  cleanOneLine,
  hasEffectiveQueryText,
  rankIndexEntries,
  searchIndex,
  searchValueMatchesQueryWord,
  type ScoredEntry,
} from "../../core/src/index-search.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LocalIndex } from "../../core/src/local-index.ts";
import type { LocalQuerySession } from "../../core/src/local-query-pages.ts";
import type { FilteredNavigationState } from "./filtered-result-navigation.ts";
import type { FilterName, IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

const WORD_RE = /[\p{L}\p{M}\p{N}]+/gu;
const STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "by",
  "for",
  "from",
  "in",
  "is",
  "it",
  "of",
  "on",
  "or",
  "that",
  "the",
  "to",
  "with",
]);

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

function hiddenFieldsWithoutTask(
  text: string,
  preservedFilters: IndexFilters,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (text !== "") hidden.text = text;
  if (preservedFilters.category !== undefined) {
    hidden.category = preservedFilters.category;
  }
  if (preservedFilters.kind !== undefined) {
    hidden.kind = preservedFilters.kind;
  }
  return hidden;
}

function effectiveTaskWords(taskFilter: string): string[] {
  const normalized = taskFilter.normalize("NFKC").toLowerCase();
  const raw = normalized.match(WORD_RE) ?? [];
  if (raw.length === 0) return [];
  const nonStop = raw.filter((word) => !STOP_WORDS.has(word));
  const chosen = nonStop.length > 0 ? nonStop : raw;
  const seen = new Set<string>();
  const words: string[] = [];
  for (const word of chosen) {
    if (seen.has(word)) continue;
    seen.add(word);
    words.push(word);
  }
  return words;
}

function cloneTask(task: Task): Task {
  return { verb: task.verb, object: task.object };
}

function inspectSplitTaskEntry(
  scored: ScoredEntry,
  taskWords: readonly string[],
  session?: LocalQuerySession,
): SplitTaskCandidate | null {
  if (!scored.hiddenBy.includes("task")) return null;
  // A refresh can replace the metadata under an existing ID.
  const entry = session ? session.details(scored.entry.id) : scored.entry;
  if (!entry || !isDeepStrictEqual(entry, scored.entry)) return null;
  const taskField = entry.tasks;
  if (!taskField || taskField.value.length < 2) return null;

  const matchedByWord = new Set<string>();
  const matchedTasks: MatchedTaskEvidence[] = [];

  for (const task of taskField.value) {
    const text = taskText(task);
    const words = taskWords.filter((word) =>
      searchValueMatchesQueryWord(text, word),
    );
    if (words.length === 0) continue;
    // A single task matching every word should not be treated as split.
    if (words.length === taskWords.length) return null;
    for (const word of words) matchedByWord.add(word);
    matchedTasks.push({ task: cloneTask(task), words });
  }

  if (matchedByWord.size !== taskWords.length || matchedTasks.length < 2) {
    return null;
  }

  const stillHiddenBy = OTHER_FILTER_NAMES.filter((name) =>
    scored.hiddenBy.includes(name),
  );

  return {
    id: entry.id,
    name: entry.name,
    kind: entry.kind.value,
    taskOrigin: taskField.origin,
    tasks: taskField.value.map(cloneTask),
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
  restoredCount: number,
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
        `Task values were ${originDescription(candidate.taskOrigin)}. The words in task “${filters.task}” are spread across separate indexed tasks:`,
      ),
      el("ul", {}, ...pairList),
      el("p", {}, remainingConstraintText(candidate.stillHiddenBy, filters)),
    );
  });

  const control = actionForm(
    "filter-index",
    hiddenFieldsWithoutTask(text, preservedFilters),
    el("button", { type: "submit", id: "remove-task-filter" }, label),
  );

  return el(
    "section",
    { id: "task-value-boundary-recovery", "aria-label": heading },
    el("h2", {}, heading),
    el("p", {}, announcement),
    el(
      "p",
      {},
      `A task filter only matches when one indexed task contains all the words. Your filters have not changed. Preview without the task filter: ${resultCountText(restoredCount)}.`,
    ),
    el("ol", {}, ...rows),
    control,
  );
}

function prepareEntries(entries: readonly IndexEntry[]): IndexEntry[] {
  return entries.map((entry) => inferFields(structuredClone(entry)));
}

function buildFromEvidence(
  entries: readonly IndexEntry[],
  text: string,
  filters: IndexFilters,
  session?: LocalQuerySession,
): FilterRecoveryValueBoundaries | null {
  if (
    filters.task === undefined ||
    !hasEffectiveQueryText(filters.task) ||
    !hasEffectiveQueryText(text)
  ) {
    return null;
  }

  const taskWords = effectiveTaskWords(filters.task);
  if (taskWords.length < 2) return null;

  const ranked = rankIndexEntries(entries, { text, filters });
  if (ranked.visible.length > 0) return null;

  const candidates = ranked.hidden
    .map((scored) => inspectSplitTaskEntry(scored, taskWords, session))
    .filter((item): item is SplitTaskCandidate => item !== null);
  if (candidates.length === 0) return null;

  const preservedFilters = copyFiltersWithoutTask(filters);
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
  const announcement = `The “${filters.task}” task filter returns 0 results because ${matchWord} those words spread across separate indexed tasks. ${summarizeOrigins(candidates)} Removing the task filter previews ${countText}.${blockedNotice}`;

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
      restoredCount,
      label,
      announcement,
    ),
  };
}

/**
 * Explain an empty task-filter result when all words of the task filter are
 * present across separate indexed tasks of a hidden match. Raw index entries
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

/**
 * Read the same local index used for submission once per render. Only explain
 * unchanged session entries, but count every current hit after task removal.
 */
export function filterRecoveryValueBoundariesView(
  state: FilteredNavigationState,
  index: Pick<LocalIndex, "all">,
): PickerView {
  const { view, text, filters, result, session, selectedEntry } = state;
  if (
    selectedEntry ||
    !result ||
    result.total > 0 ||
    !result.hidden.total ||
    !session ||
    !filters.task
  ) {
    return view;
  }

  // An array from an older caller may predate a refresh.
  if (typeof index.all !== "function") return view;
  const previewEntries = prepareEntries(index.all());
  const recovery = buildFromEvidence(previewEntries, text, filters, session);
  if (!recovery) return view;

  const body = [...view.body];
  const position = body.findIndex(
    (node) =>
      typeof node !== "string" && node.attrs["aria-label"] === "Hidden matches",
  );
  body.splice(position < 0 ? body.length : position, 0, recovery.section);
  return {
    ...view,
    body,
    announcement: [view.announcement, recovery.announcement]
      .filter(Boolean)
      .join(" "),
  };
}
