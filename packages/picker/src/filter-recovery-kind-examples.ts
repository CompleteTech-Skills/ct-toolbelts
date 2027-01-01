import type { FieldOrigin, IndexEntry } from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  suggestRemoval,
  type FilterName,
  type IndexFilters,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export type EntryKind = "skill" | "tool" | "belt";

export type RecoveryKindExample = {
  readonly id: string;
  readonly name: string;
  readonly kind: EntryKind;
  readonly taskOrigin: FieldOrigin | null;
  readonly categoryOrigin: FieldOrigin | null;
};

export type FilterRemovalKindRecovery = {
  readonly filter: FilterName;
  readonly found: number;
  readonly examples: readonly RecoveryKindExample[];
};

export type FilterRecoveryKindExamplesResult = {
  readonly hasEmptyResults: boolean;
  readonly currentCount: number;
  readonly suggestions: readonly FilterRemovalKindRecovery[];
};

const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function omitFilter(filters: IndexFilters, omit: FilterName): IndexFilters {
  const copy = copyFilters(filters);
  delete copy[omit];
  return copy;
}

function hiddenFilters(
  filters: IndexFilters,
  omit: FilterName,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  for (const name of FILTER_NAMES) {
    const value = filters[name];
    if (name !== omit && value !== undefined) {
      hidden[name] = value;
    }
  }
  return hidden;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function originLabel(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "inferred (worked out by Tool Belts)"
    : "stated by the source";
}

function exampleDescription(
  example: RecoveryKindExample,
  without: IndexFilters,
): ViewNode[] {
  const parts: ViewNode[] = [`${example.name} (${example.kind})`];
  if (example.taskOrigin !== null && without.task !== undefined) {
    parts.push(
      ` — matching task (${without.task}): ${originLabel(example.taskOrigin)}`,
    );
  }
  if (example.categoryOrigin !== null && without.category !== undefined) {
    parts.push(
      ` — matching category (${without.category}): ${originLabel(example.categoryOrigin)}`,
    );
  }
  return parts;
}

/**
 * Evaluate each productive single filter removal against one snapshot of
 * entries and return the first matching example of each available kind,
 * preserving the existing order from applyIndexFilters and ranking from
 * suggestRemoval.
 */
export function buildFilterRecoveryKindExamples(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): FilterRecoveryKindExamplesResult {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const currentCount = applyIndexFilters(snapshot, activeFilters).length;
  if (currentCount > 0) {
    return {
      hasEmptyResults: false,
      currentCount,
      suggestions: [],
    };
  }

  const productive = suggestRemoval(snapshot, activeFilters);
  const suggestions: FilterRemovalKindRecovery[] = productive.map(
    ({ filter, found }) => {
      const without = omitFilter(activeFilters, filter);
      const matches = applyIndexFilters(snapshot, without);
      const seenKinds = new Set<EntryKind>();
      const examples: RecoveryKindExample[] = [];

      for (const entry of matches) {
        const kind = entry.kind.value;
        if (seenKinds.has(kind)) continue;
        seenKinds.add(kind);
        examples.push({
          id: entry.id,
          name: entry.name,
          kind,
          taskOrigin:
            without.task !== undefined ? (entry.tasks?.origin ?? null) : null,
          categoryOrigin:
            without.category !== undefined
              ? (entry.category?.origin ?? null)
              : null,
        });
      }

      return { filter, found, examples };
    },
  );

  return {
    hasEmptyResults: true,
    currentCount: 0,
    suggestions,
  };
}

/**
 * Render a standalone picker section showing the first matching entry of each
 * available kind for every productive single filter removal. Returns null when
 * the active filters already produce results.
 */
export function filterRecoveryKindExamplesSection(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): ViewElement | null {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const result = buildFilterRecoveryKindExamples(snapshot, activeFilters);
  if (!result.hasEmptyResults) {
    return null;
  }

  const heading = el(
    "h2",
    { id: "filter-recovery-kind-examples-heading" },
    "Filter removal examples",
  );

  if (result.suggestions.length === 0) {
    return el(
      "section",
      {
        id: "filter-recovery-kind-examples",
        "aria-labelledby": "filter-recovery-kind-examples-heading",
      },
      heading,
      el("p", {}, "No single filter removal returns any results."),
      actionForm(
        "filter-index",
        {},
        el(
          "button",
          { type: "submit", id: "filter-recovery-clear-all" },
          "Remove all filters",
        ),
      ),
    );
  }

  const groups = result.suggestions.map((suggestion) => {
    const without = omitFilter(activeFilters, suggestion.filter);
    const resultsText = countLabel(suggestion.found);
    const listItems = suggestion.examples.map((example) =>
      el(
        "li",
        { id: `filter-recovery-example-${suggestion.filter}-${example.kind}` },
        ...exampleDescription(example, without),
      ),
    );

    return el(
      "section",
      { id: `filter-recovery-group-${suggestion.filter}` },
      el("h3", {}, `Remove the ${suggestion.filter} filter (${resultsText})`),
      el("ul", {}, ...listItems),
      actionForm(
        "filter-index",
        hiddenFilters(activeFilters, suggestion.filter),
        el(
          "button",
          {
            type: "submit",
            id: `filter-recovery-remove-${suggestion.filter}`,
          },
          `Remove the ${suggestion.filter} filter (${resultsText})`,
        ),
      ),
    );
  });

  return el(
    "section",
    {
      id: "filter-recovery-kind-examples",
      "aria-labelledby": "filter-recovery-kind-examples-heading",
    },
    heading,
    el(
      "p",
      {},
      "Removing one filter would return these first matching examples by kind:",
    ),
    ...groups,
  );
}
