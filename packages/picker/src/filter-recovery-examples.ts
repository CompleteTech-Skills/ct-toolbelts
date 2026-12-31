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
  type ViewElement,
  type ViewNode,
} from "./picker-view.ts";

export const DEFAULT_RECOVERY_SAMPLE_SIZE = 3;

export type RecoveryEntryKind = "skill" | "tool" | "belt";

export type FilterRecoveryExample = {
  readonly id: string;
  readonly name: string;
  readonly duplicateName: boolean;
  readonly kind: RecoveryEntryKind;
  readonly kindOrigin: FieldOrigin;
  readonly category: Category | null;
  readonly categoryOrigin: FieldOrigin | null;
  readonly tasks: readonly string[];
  readonly taskOrigin: FieldOrigin | null;
  readonly inferredFields: readonly FilterName[];
};

export type FilterRecoverySuggestion = {
  readonly filter: FilterName;
  readonly found: number;
  readonly preservedFilters: Readonly<IndexFilters>;
  readonly examples: readonly FilterRecoveryExample[];
  readonly remainingCount: number;
};

export type FilterRecoveryExamplesResult = {
  readonly hasEmptyResults: boolean;
  readonly currentCount: number;
  readonly sampleSize: number;
  readonly suggestions: readonly FilterRecoverySuggestion[];
};

export type FilterRecoveryExamplesOptions = {
  readonly sampleSize?: number;
};

const FILTER_NAMES: readonly FilterName[] = ["task", "category", "kind"];

function resolveSampleSize(options: FilterRecoveryExamplesOptions): number {
  if (options.sampleSize === undefined) {
    return DEFAULT_RECOVERY_SAMPLE_SIZE;
  }
  if (!Number.isSafeInteger(options.sampleSize) || options.sampleSize < 1) {
    throw new RangeError("sampleSize must be a positive integer");
  }
  return options.sampleSize;
}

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

function hasActiveFilters(filters: IndexFilters): boolean {
  return FILTER_NAMES.some((name) => filters[name] !== undefined);
}

function collapseName(name: string): string {
  return name.trim().replace(/[ \t\n\f\r]+/g, " ");
}

function normalizeName(name: string): string {
  // Fold each code point independently to avoid contextual final sigma.
  // Only fold characters with a Unicode mapping (dotless i stays distinct).
  return collapseName(name)
    .normalize("NFD")
    .replace(/\p{Changes_When_Casefolded}/gu, (ch) => {
      // Cherokee folds to uppercase. Expansions such as ẞ → ß → SS → ss
      // need both case mappings.
      if (/\p{Script=Cherokee}/u.test(ch)) return ch.toUpperCase();
      return ch.toLowerCase().toUpperCase().toLowerCase();
    })
    .normalize("NFC");
}

function escapeCodeUnit(ch: string): string {
  return `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
}

// Escape text that HTML would collapse or replace, and literal backslashes
// so written escapes stay distinct. Keep single word spaces readable.
function displayValue(value: string): string {
  return value.replace(
    /\\|\s+|[\0\p{Surrogate}]/gu,
    (part: string, offset: number) => {
      if (part === "\\") return "\\\\";
      if (part === " " && offset > 0 && offset + 1 < value.length) return part;
      return Array.from(part, escapeCodeUnit).join("");
    },
  );
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function originLabel(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "inferred (worked out by Tool Belts)"
    : "stated by the source";
}

function preservedFilterSummary(preserved: Readonly<IndexFilters>): string {
  const parts: string[] = [];
  for (const name of FILTER_NAMES) {
    const value = preserved[name];
    if (value !== undefined) {
      parts.push(`${name}: ${displayValue(value)}`);
    }
  }
  if (parts.length === 0) {
    return "No other filters remain active.";
  }
  return parts.length === 1
    ? `Keeps active filter: ${parts[0]}.`
    : `Keeps active filters: ${parts.join(", ")}.`;
}

function exampleNodes(example: FilterRecoveryExample): ViewNode[] {
  // Keep the final ID field unambiguous even if a name or ID contains "[id: ".
  // Use printable ASCII for IDs so invisible or canonically equivalent text
  // stays distinct. Match UTF-16 units so each half of a pair gets an escape.
  const id = displayValue(example.id)
    .replace(/[^\x20-\x7e]/g, escapeCodeUnit)
    .replaceAll("[", "\\[")
    .replaceAll("]", "\\]");
  const parts: ViewNode[] = [
    displayValue(collapseName(example.name)),
    " ",
    el("code", {}, `[id: ${id}]`),
    ` — type: ${example.kind} (${originLabel(example.kindOrigin)})`,
  ];
  if (example.category !== null && example.categoryOrigin !== null) {
    parts.push(
      ` — category: ${example.category} (${originLabel(example.categoryOrigin)})`,
    );
  }
  if (example.tasks.length > 0 && example.taskOrigin !== null) {
    const origin = originLabel(example.taskOrigin);
    parts.push(
      " — tasks:",
      el(
        "ul",
        {},
        ...example.tasks.map((task) =>
          el("li", {}, `${displayValue(task)} (${origin})`),
        ),
      ),
    );
  } else {
    parts.push(" — tasks: none listed");
  }
  return parts;
}

/**
 * Compose suggestRemoval and applyIndexFilters to build a concrete sample of
 * actual matching entries for each productive single filter removal, preserving
 * every other selected filter and existing suggestion ranking.
 * Throws RangeError for an invalid sample size or a task filter containing
 * nulls or unpaired surrogates that cannot survive form submission.
 */
export function buildFilterRecoveryExamples(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: FilterRecoveryExamplesOptions = {},
): FilterRecoveryExamplesResult {
  const sampleSize = resolveSampleSize(options);
  const activeFilters = copyFilters(filters);
  // HTML replaces nulls and FormData replaces unpaired surrogates with U+FFFD.
  if (
    activeFilters.task !== undefined &&
    /[\0\p{Surrogate}]/u.test(activeFilters.task)
  ) {
    throw new RangeError(
      "Task filter cannot contain nulls or unpaired surrogates",
    );
  }
  const snapshot = entries.slice();
  const currentCount = applyIndexFilters(snapshot, activeFilters).length;
  if (currentCount > 0) {
    return {
      hasEmptyResults: false,
      currentCount,
      sampleSize,
      suggestions: [],
    };
  }

  const ranked = suggestRemoval(snapshot, activeFilters);
  const nameCounts = new Map<string, number>();
  const groups = ranked.map(({ filter, found }) => {
    const preservedFilters = omitFilter(activeFilters, filter);
    const matches = applyIndexFilters(snapshot, preservedFilters);
    for (const entry of matches) {
      const key = normalizeName(entry.name);
      nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
    }
    return { filter, found, preservedFilters, matches };
  });

  const suggestions: FilterRecoverySuggestion[] = groups.map(
    ({ filter, found, preservedFilters, matches }) => {
      const sampled = matches.slice(0, sampleSize);
      const examples: FilterRecoveryExample[] = sampled.map((entry) => {
        const tasks = entry.tasks?.value.map(taskText) ?? [];
        const taskOrigin =
          tasks.length > 0 ? (entry.tasks?.origin ?? null) : null;
        const category = entry.category?.value ?? null;
        const categoryOrigin = entry.category?.origin ?? null;
        const kindOrigin = entry.kind.origin;
        const inferredFields: FilterName[] = [];
        if (taskOrigin === "worked-out") inferredFields.push("task");
        if (categoryOrigin === "worked-out") inferredFields.push("category");
        if (kindOrigin === "worked-out") inferredFields.push("kind");

        return {
          id: entry.id,
          name: entry.name,
          duplicateName: (nameCounts.get(normalizeName(entry.name)) ?? 0) > 1,
          kind: entry.kind.value,
          kindOrigin,
          category,
          categoryOrigin,
          tasks,
          taskOrigin,
          inferredFields,
        };
      });

      return {
        filter,
        found,
        preservedFilters,
        examples,
        remainingCount: Math.max(0, matches.length - examples.length),
      };
    },
  );

  return {
    hasEmptyResults: true,
    currentCount: 0,
    sampleSize,
    suggestions,
  };
}

/**
 * Render a standalone picker section giving keyboard users concrete examples
 * of what each productive filter removal suggestion would reveal. Returns null
 * when the current filters already return results. Uses the same input
 * validation as buildFilterRecoveryExamples.
 */
export function filterRecoveryExamplesSection(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: FilterRecoveryExamplesOptions = {},
): ViewElement | null {
  const activeFilters = copyFilters(filters);
  const result = buildFilterRecoveryExamples(entries, activeFilters, options);
  if (!result.hasEmptyResults) {
    return null;
  }

  const heading = el(
    "h2",
    { id: "filter-recovery-examples-heading" },
    "Filter removal examples",
  );

  if (result.suggestions.length === 0) {
    const hasFilters = hasActiveFilters(activeFilters);
    const children: ViewNode[] = [
      heading,
      el(
        "p",
        {},
        hasFilters
          ? "No single filter removal returns any results."
          : "No entries match right now. Removing filters will not return any results.",
      ),
    ];
    if (hasFilters) {
      children.push(
        actionForm(
          "filter-index",
          {},
          el(
            "button",
            { type: "submit", id: "filter-recovery-examples-clear-all" },
            "Remove all filters",
          ),
        ),
      );
    }
    return el(
      "section",
      {
        id: "filter-recovery-examples",
        "aria-labelledby": "filter-recovery-examples-heading",
      },
      ...children,
    );
  }

  const groups = result.suggestions.map((suggestion) => {
    const resultsText = countLabel(suggestion.found);
    const groupHeadingId = `filter-recovery-examples-heading-${suggestion.filter}`;
    const listItems = suggestion.examples.map((example, index) =>
      el(
        "li",
        { id: `filter-recovery-examples-item-${suggestion.filter}-${index}` },
        ...exampleNodes(example),
      ),
    );
    const groupChildren: ViewNode[] = [
      el(
        "h3",
        { id: groupHeadingId },
        `Remove the ${suggestion.filter} filter (${resultsText})`,
      ),
      el("p", {}, preservedFilterSummary(suggestion.preservedFilters)),
      el(
        "ul",
        {
          "aria-label": `Sample matches after removing the ${suggestion.filter} filter`,
        },
        ...listItems,
      ),
    ];
    if (suggestion.remainingCount > 0) {
      groupChildren.push(
        el(
          "p",
          {},
          suggestion.remainingCount === 1
            ? "1 additional match beyond this sample."
            : `${suggestion.remainingCount} additional matches beyond this sample.`,
        ),
      );
    }
    groupChildren.push(
      actionForm(
        "filter-index",
        hiddenFilters(activeFilters, suggestion.filter),
        el(
          "button",
          {
            type: "submit",
            id: `filter-recovery-examples-remove-${suggestion.filter}`,
          },
          `Remove the ${suggestion.filter} filter (${resultsText})`,
        ),
      ),
    );

    return el(
      "section",
      {
        id: `filter-recovery-examples-group-${suggestion.filter}`,
        "aria-labelledby": groupHeadingId,
      },
      ...groupChildren,
    );
  });

  return el(
    "section",
    {
      id: "filter-recovery-examples",
      "aria-labelledby": "filter-recovery-examples-heading",
    },
    heading,
    el(
      "p",
      {},
      "Removing one filter keeps every other active filter and shows a short sample of matching entries.",
    ),
    ...groups,
  );
}
