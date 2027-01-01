import {
  taskText,
  type Category,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  suggestRemoval,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type SiblingTaskOriginSummary = "stated" | "worked-out" | "mixed";

export type SiblingTaskSuggestion = {
  readonly task: string;
  readonly verb: string;
  readonly object: string;
  readonly entryCount: number;
  readonly statedEntryCount: number;
  readonly workedOutEntryCount: number;
  readonly hasStated: boolean;
  readonly includesWorkedOut: boolean;
  readonly originSummary: SiblingTaskOriginSummary;
};

export type FilterRemovalSuggestion = {
  readonly filter: FilterName;
  readonly found: number;
};

export type SiblingTaskRecoverySummary = {
  readonly activeTask: string | null;
  readonly verb: string | null;
  readonly category: Category | null;
  readonly kind: "skill" | "tool" | "belt" | null;
  readonly activeMatchCount: number;
  readonly recoveryTriggered: boolean;
  readonly siblings: readonly SiblingTaskSuggestion[];
  readonly removalSuggestions: readonly FilterRemovalSuggestion[];
  readonly announcement: string;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function constraintFilters(filters: IndexFilters): IndexFilters {
  const constraints: IndexFilters = {};
  if (filters.category !== undefined) constraints.category = filters.category;
  if (filters.kind !== undefined) constraints.kind = filters.kind;
  return constraints;
}

function hiddenFilters(
  filters: IndexFilters,
  omit?: FilterName,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  for (const name of ["task", "category", "kind"] as const) {
    const value = filters[name];
    if (name !== omit && value !== undefined) hidden[name] = value;
  }
  return hidden;
}

function extractVerb(task: string): string | null {
  const trimmed = task.trimStart();
  if (trimmed.length === 0) return null;
  const match = trimmed.match(/^(\S+)/);
  return match ? match[1].toLowerCase() : null;
}

function originSummary(
  statedCount: number,
  workedOutCount: number,
): SiblingTaskOriginSummary {
  if (statedCount > 0 && workedOutCount > 0) return "mixed";
  if (workedOutCount > 0) return "worked-out";
  return "stated";
}

function originPhrase(
  summary: SiblingTaskOriginSummary,
  statedCount: number,
  workedOutCount: number,
): string {
  if (summary === "worked-out") {
    return "worked out by Tool Belts";
  }
  if (summary === "mixed") {
    return `mixed provenance (${statedCount} stated, ${workedOutCount} worked out by Tool Belts)`;
  }
  return "stated by the source";
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function describeActiveConstraints(filters: IndexFilters): string {
  const parts: string[] = [];
  if (filters.category !== undefined) {
    parts.push(`category ${filters.category}`);
  }
  if (filters.kind !== undefined) {
    parts.push(`type ${filters.kind}`);
  }
  return parts.length === 0 ? "the current filters" : parts.join(" and ");
}

/**
 * Find other indexed tasks that share the active task's verb and return at
 * least one distinct entry under the current category and type filters.
 *
 * Does not mutate active filters or entries, does not infer synonyms, and
 * keeps original task labels from the indexed entries.
 */
export function findSiblingTaskRecovery(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): SiblingTaskRecoverySummary {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const activeTask = activeFilters.task ?? null;
  const activeMatches = applyIndexFilters(snapshot, activeFilters);
  const activeMatchCount = new Set(activeMatches.map((entry) => entry.id)).size;
  const removalSuggestions = suggestRemoval(snapshot, activeFilters);

  if (activeTask === null || activeMatchCount > 0) {
    return {
      activeTask,
      verb: activeTask === null ? null : extractVerb(activeTask),
      category: activeFilters.category ?? null,
      kind: activeFilters.kind ?? null,
      activeMatchCount,
      recoveryTriggered: false,
      siblings: [],
      removalSuggestions,
      announcement: `${countLabel(activeMatchCount, "result", "results")}.`,
    };
  }

  const verb = extractVerb(activeTask);
  if (verb === null) {
    const firstRemoval = removalSuggestions[0];
    return {
      activeTask,
      verb: null,
      category: activeFilters.category ?? null,
      kind: activeFilters.kind ?? null,
      activeMatchCount: 0,
      recoveryTriggered: true,
      siblings: [],
      removalSuggestions,
      announcement: firstRemoval
        ? `0 results for "${activeTask}". Remove the ${firstRemoval.filter} filter (${countLabel(firstRemoval.found, "result", "results")}).`
        : `0 results for "${activeTask}". No sibling tasks found.`,
    };
  }

  const activeTaskLower = activeTask.toLowerCase();
  const candidates = new Map<
    string,
    { label: string; verb: string; object: string }
  >();

  for (const entry of snapshot) {
    for (const task of entry.tasks?.value ?? []) {
      if (task.verb.toLowerCase() !== verb) continue;
      const label = taskText(task);
      const key = label.toLowerCase();
      if (key === activeTaskLower) continue;
      if (!candidates.has(key)) {
        candidates.set(key, {
          label,
          verb: task.verb,
          object: task.object,
        });
      }
    }
  }

  const constraints = constraintFilters(activeFilters);
  const siblings: SiblingTaskSuggestion[] = [];

  for (const candidate of candidates.values()) {
    const matches = applyIndexFilters(snapshot, {
      ...constraints,
      task: candidate.label,
    });
    if (matches.length === 0) continue;

    const distinctIds = new Set<string>();
    const statedIds = new Set<string>();
    const workedOutIds = new Set<string>();

    for (const entry of matches) {
      distinctIds.add(entry.id);
      const origin: FieldOrigin | undefined = entry.tasks?.origin;
      if (origin === "worked-out") {
        workedOutIds.add(entry.id);
      } else if (origin === "stated") {
        statedIds.add(entry.id);
      }
    }

    const entryCount = distinctIds.size;
    if (entryCount === 0) continue;

    const statedEntryCount = statedIds.size;
    const workedOutEntryCount = workedOutIds.size;
    const summary = originSummary(statedEntryCount, workedOutEntryCount);

    siblings.push({
      task: candidate.label,
      verb: candidate.verb,
      object: candidate.object,
      entryCount,
      statedEntryCount,
      workedOutEntryCount,
      hasStated: statedEntryCount > 0,
      includesWorkedOut: workedOutEntryCount > 0,
      originSummary: summary,
    });
  }

  siblings.sort(
    (left, right) =>
      right.entryCount - left.entryCount ||
      compareText(left.task.toLowerCase(), right.task.toLowerCase()) ||
      compareText(left.task, right.task),
  );

  const firstRemoval = removalSuggestions[0];
  let announcement: string;
  if (siblings.length > 0) {
    announcement = `0 results for "${activeTask}". ${countLabel(siblings.length, "sibling task", "sibling tasks")} with verb "${verb}" ${siblings.length === 1 ? "matches" : "match"} ${describeActiveConstraints(activeFilters)}.`;
  } else if (firstRemoval !== undefined) {
    announcement = `0 results for "${activeTask}". No other tasks with verb "${verb}" match ${describeActiveConstraints(activeFilters)}. Remove the ${firstRemoval.filter} filter (${countLabel(firstRemoval.found, "result", "results")}).`;
  } else {
    announcement = `0 results for "${activeTask}". No other tasks with verb "${verb}" match ${describeActiveConstraints(activeFilters)}.`;
  }

  return {
    activeTask,
    verb,
    category: activeFilters.category ?? null,
    kind: activeFilters.kind ?? null,
    activeMatchCount: 0,
    recoveryTriggered: true,
    siblings,
    removalSuggestions,
    announcement,
  };
}

function renderRemovalActions(
  filters: IndexFilters,
  suggestions: readonly FilterRemovalSuggestion[],
): ViewNode[] {
  if (suggestions.length === 0) {
    return [
      actionForm(
        "filter-index",
        {},
        el(
          "button",
          { type: "submit", "aria-label": "Remove all filters" },
          "Remove all filters",
        ),
      ),
    ];
  }
  return suggestions.map((suggestion) => {
    const label = `Remove the ${suggestion.filter} filter (${countLabel(suggestion.found, "result", "results")})`;
    return actionForm(
      "filter-index",
      hiddenFilters(filters, suggestion.filter),
      el("button", { type: "submit", "aria-label": label }, label),
    );
  });
}

function renderActiveFiltersSummary(filters: IndexFilters): ViewNode {
  const items: ViewNode[] = [];
  if (filters.task !== undefined) {
    items.push(el("li", {}, `Task: ${filters.task}`));
  }
  if (filters.category !== undefined) {
    items.push(el("li", {}, `Category: ${filters.category}`));
  }
  if (filters.kind !== undefined) {
    items.push(el("li", {}, `Type: ${filters.kind}`));
  }
  return el(
    "section",
    {
      id: "active-filters-summary",
      "aria-labelledby": "active-filters-heading",
    },
    el("h2", { id: "active-filters-heading" }, "Active filters"),
    items.length === 0
      ? el("p", {}, "No active filters.")
      : el("ul", {}, ...items),
  );
}

/**
 * Render a standalone, keyboard-readable PickerView presenting sibling task
 * recovery options (same verb, original labels, distinct counts, and
 * worked-out evidence marks) or retaining filter removal suggestions when no
 * sibling fits. Does not mutate active filters.
 */
export function siblingTaskRecoveryView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): PickerView {
  const activeFilters = copyFilters(filters);
  const summary = findSiblingTaskRecovery(entries, activeFilters);
  const body: ViewNode[] = [renderActiveFiltersSummary(activeFilters)];

  if (!summary.recoveryTriggered) {
    body.push(
      el(
        "section",
        {
          id: "sibling-task-recovery",
          "aria-labelledby": "sibling-task-recovery-heading",
        },
        el(
          "h2",
          { id: "sibling-task-recovery-heading" },
          "Sibling task recovery",
        ),
        el(
          "p",
          {},
          summary.activeTask === null
            ? "Choose an exact task filter to check for sibling tasks with the same verb."
            : `${countLabel(summary.activeMatchCount, "result", "results")} matched "${summary.activeTask}". No sibling task recovery is needed.`,
        ),
      ),
    );
    return {
      title: "Sibling task recovery",
      body,
      announcement: summary.announcement,
    };
  }

  const constraintText = describeActiveConstraints(activeFilters);

  if (summary.siblings.length > 0) {
    const siblingItems = summary.siblings.map((sibling) => {
      const origin = originPhrase(
        sibling.originSummary,
        sibling.statedEntryCount,
        sibling.workedOutEntryCount,
      );
      const countText = countLabel(
        sibling.entryCount,
        "distinct entry",
        "distinct entries",
      );
      const buttonLabel = `${sibling.task} (${countText}; ${origin})`;
      return el(
        "li",
        {},
        actionForm(
          "filter-index",
          { ...hiddenFilters(activeFilters, "task"), task: sibling.task },
          el(
            "button",
            {
              type: "submit",
              "aria-label": `Switch task filter to ${sibling.task}, ${countText}, ${origin}`,
            },
            buttonLabel,
          ),
        ),
      );
    });

    body.push(
      el(
        "section",
        {
          id: "sibling-task-recovery",
          "aria-labelledby": "sibling-task-recovery-heading",
        },
        el(
          "h2",
          { id: "sibling-task-recovery-heading" },
          `Other tasks starting with "${summary.verb}"`,
        ),
        el(
          "p",
          {},
          `No results matched "${summary.activeTask}". These other indexed tasks with the same verb match ${constraintText}. Your active filters have not been changed.`,
        ),
        el("ul", {}, ...siblingItems),
      ),
    );
  } else {
    body.push(
      el(
        "section",
        {
          id: "sibling-task-recovery",
          "aria-labelledby": "sibling-task-recovery-heading",
        },
        el(
          "h2",
          { id: "sibling-task-recovery-heading" },
          "No matching sibling tasks",
        ),
        el(
          "p",
          {},
          summary.verb === null
            ? `No results matched "${summary.activeTask}". Remove a filter to see results.`
            : `No results matched "${summary.activeTask}", and no other indexed task with verb "${summary.verb}" matches ${constraintText}. Remove a filter to see results.`,
        ),
        ...renderRemovalActions(activeFilters, summary.removalSuggestions),
      ),
    );
  }

  return {
    title: "Sibling task recovery",
    body,
    announcement: summary.announcement,
  };
}
