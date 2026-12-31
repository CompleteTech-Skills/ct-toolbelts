import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  hasEffectiveQueryText,
  searchIndex,
} from "../../core/src/index-search.ts";
import { type FilterName, type IndexFilters } from "./index-filters.ts";
import { el, type ViewElement } from "./picker-view.ts";

export type SingleValueDeadEndStatus =
  | "no-matches"
  | "unlabelled"
  | "single-value"
  | "single-value-with-unlabelled"
  | "multiple-values";

export type MetadataOriginStatus =
  "none" | "stated-only" | "mixed" | "worked-out-only";

export type FilterValueCount = {
  readonly value: string;
  readonly count: number;
  readonly statedCount: number;
  readonly workedOutCount: number;
};

export type FilterSingleValueHint = {
  readonly filter: FilterName;
  readonly activeValue: string | null;
  readonly otherActiveFilters: readonly FilterName[];
  readonly status: SingleValueDeadEndStatus;
  readonly isDeadEnd: boolean;
  readonly totalMatches: number;
  readonly labelledCount: number;
  readonly unlabelledCount: number;
  readonly singleValue: string | null;
  readonly values: readonly FilterValueCount[];
  readonly targetOriginStatus: MetadataOriginStatus;
  readonly statedTargetCount: number;
  readonly workedOutTargetCount: number;
  readonly workedOutConstraintFilters: readonly FilterName[];
  readonly reliesOnWorkedOutMetadata: boolean;
  readonly message: string;
};

export type FilterSingleValueDeadEndsResult = {
  readonly text: string;
  readonly hasQueryText: boolean;
  readonly activeFilters: readonly FilterName[];
  readonly hints: readonly FilterSingleValueHint[];
  readonly deadEnds: readonly FilterSingleValueHint[];
};

export type SingleValueDeadEndsOptions = {
  readonly text?: string;
};

const FILTER_NAMES: readonly FilterName[] = ["task", "kind", "category"];
const SEARCH_CHUNK_SIZE = 50;

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  if (filters.category !== undefined) copy.category = filters.category;
  return copy;
}

function omitFilter(filters: IndexFilters, omit: FilterName): IndexFilters {
  const copy = copyFilters(filters);
  delete copy[omit];
  return copy;
}

function activeFilterNames(filters: IndexFilters): FilterName[] {
  return FILTER_NAMES.filter((name) => {
    const value = filters[name];
    return name === "task" ? hasEffectiveQueryText(value) : value !== undefined;
  });
}

function filterDisplayName(filter: FilterName): string {
  return filter === "kind" ? "type" : filter;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function formatList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function collectFullLocalMatches(
  snapshot: readonly IndexEntry[],
  fixedFilters: IndexFilters,
  text: string,
): IndexEntry[] {
  const hasText = hasEffectiveQueryText(text);
  const effectiveFilters = copyFilters(fixedFilters);
  if (
    effectiveFilters.task !== undefined &&
    !hasEffectiveQueryText(effectiveFilters.task)
  ) {
    delete effectiveFilters.task;
  }
  if (!hasText && Object.keys(effectiveFilters).length === 0) {
    return [...snapshot];
  }

  const byId = new Map(snapshot.map((entry) => [entry.id, entry]));
  const matchedIds = new Set<string>();
  const matched: IndexEntry[] = [];
  for (let start = 0; start < snapshot.length; start += SEARCH_CHUNK_SIZE) {
    const chunk = snapshot.slice(start, start + SEARCH_CHUNK_SIZE);
    const result = searchIndex(chunk, {
      ...(hasText ? { text } : {}),
      ...(Object.keys(effectiveFilters).length > 0
        ? { filters: effectiveFilters }
        : {}),
      limit: SEARCH_CHUNK_SIZE,
    });
    for (const hit of result.hits) {
      if (!matchedIds.has(hit.id)) {
        matchedIds.add(hit.id);
        const entry = byId.get(hit.id);
        if (entry !== undefined) matched.push(entry);
      }
    }
  }

  return matched;
}

function fieldOriginOf(
  entry: IndexEntry,
  filter: FilterName,
): FieldOrigin | null {
  if (filter === "kind") return entry.kind.origin;
  if (filter === "category") return entry.category?.origin ?? null;
  return entry.tasks !== undefined && entry.tasks.value.length > 0
    ? entry.tasks.origin
    : null;
}

function distinctEntryValues(
  entry: IndexEntry,
  filter: FilterName,
): Array<{ key: string; value: string }> {
  if (filter === "kind") {
    const value = entry.kind.value;
    return [{ key: value, value }];
  }
  if (filter === "category") {
    if (entry.category === undefined) return [];
    const value = entry.category.value;
    return [{ key: value, value }];
  }
  const tasks = entry.tasks?.value ?? [];
  const seen = new Set<string>();
  const result: Array<{ key: string; value: string }> = [];
  for (const task of tasks) {
    const value = taskText(task);
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ key, value });
  }
  return result;
}

function originStatus(
  statedCount: number,
  workedOutCount: number,
): MetadataOriginStatus {
  if (statedCount === 0 && workedOutCount === 0) return "none";
  if (workedOutCount === 0) return "stated-only";
  if (statedCount === 0) return "worked-out-only";
  return "mixed";
}

function provenanceSuffix(
  filterLabel: string,
  targetOriginStatus: MetadataOriginStatus,
  statedTargetCount: number,
  workedOutTargetCount: number,
  workedOutConstraintFilters: readonly FilterName[],
): string {
  const parts: string[] = [];
  if (targetOriginStatus === "worked-out-only") {
    parts.push(
      `the ${filterLabel} labels rely only on worked-out metadata (${workedOutTargetCount} worked out)`,
    );
  } else if (targetOriginStatus === "mixed") {
    parts.push(
      `the ${filterLabel} labels include worked-out metadata (${statedTargetCount} stated, ${workedOutTargetCount} worked out)`,
    );
  }
  if (workedOutConstraintFilters.length > 0) {
    const names = workedOutConstraintFilters.map(filterDisplayName);
    parts.push(
      `the active ${formatList(names)} filter${names.length === 1 ? " relies" : "s rely"} on worked-out metadata`,
    );
  }
  return parts.length === 0 ? "" : ` Note: ${parts.join("; ")}.`;
}

function buildMessage(
  filter: FilterName,
  status: SingleValueDeadEndStatus,
  singleValue: string | null,
  totalMatches: number,
  labelledCount: number,
  unlabelledCount: number,
  distinctCount: number,
  otherActiveFilters: readonly FilterName[],
  hasQueryText: boolean,
  targetOriginStatus: MetadataOriginStatus,
  statedTargetCount: number,
  workedOutTargetCount: number,
  workedOutConstraintFilters: readonly FilterName[],
): string {
  const label = filterDisplayName(filter);
  const constraints: string[] = [];
  if (otherActiveFilters.length > 0) {
    constraints.push(
      `the active ${formatList(otherActiveFilters.map(filterDisplayName))} filter${otherActiveFilters.length === 1 ? "" : "s"}`,
    );
  }
  if (hasQueryText) {
    constraints.push("the current words");
  }
  const scope =
    constraints.length > 0
      ? `With ${formatList(constraints)} kept fixed`
      : "Across the local results";
  const provenance = provenanceSuffix(
    label,
    targetOriginStatus,
    statedTargetCount,
    workedOutTargetCount,
    workedOutConstraintFilters,
  );

  switch (status) {
    case "no-matches":
      return `${scope}, no local results match, so no ${label} choices remain.`;
    case "unlabelled":
      return `${scope}, all ${countLabel(totalMatches)} have no labelled ${label} value.${provenance}`;
    case "single-value":
      return `${scope}, only one ${label} value appears across all ${countLabel(totalMatches)}: ${singleValue}.${provenance}`;
    case "single-value-with-unlabelled":
      return `${scope}, only one labelled ${label} value appears (${singleValue} in ${countLabel(labelledCount)}), while ${countLabel(unlabelledCount)} have no ${label} label.${provenance}`;
    case "multiple-values":
      return `${scope}, ${distinctCount} ${label} values remain across ${countLabel(labelledCount)}${unlabelledCount > 0 ? ` (${countLabel(unlabelledCount)} unlabelled)` : ""}.${provenance}`;
  }
}

function deriveHintForFilter(
  snapshot: readonly IndexEntry[],
  filters: IndexFilters,
  text: string,
  hasQueryText: boolean,
  filter: FilterName,
): FilterSingleValueHint {
  const fixedFilters = omitFilter(filters, filter);
  const otherActiveFilters = activeFilterNames(fixedFilters);
  const matches = collectFullLocalMatches(snapshot, fixedFilters, text);
  const activeValue = filters[filter] ?? null;

  const valueBuckets = new Map<
    string,
    {
      value: string;
      count: number;
      statedCount: number;
      workedOutCount: number;
    }
  >();
  let labelledCount = 0;
  let unlabelledCount = 0;
  let statedTargetCount = 0;
  let workedOutTargetCount = 0;
  const workedOutConstraints = new Set<FilterName>();

  for (const entry of matches) {
    for (const constraint of otherActiveFilters) {
      if (fieldOriginOf(entry, constraint) === "worked-out") {
        workedOutConstraints.add(constraint);
      }
    }

    const values = distinctEntryValues(entry, filter);
    if (values.length === 0) {
      unlabelledCount += 1;
      continue;
    }

    labelledCount += 1;
    const origin = fieldOriginOf(entry, filter);
    if (origin === "worked-out") {
      workedOutTargetCount += 1;
    } else if (origin === "stated") {
      statedTargetCount += 1;
    }

    for (const { key, value } of values) {
      let bucket = valueBuckets.get(key);
      if (bucket === undefined) {
        bucket = { value, count: 0, statedCount: 0, workedOutCount: 0 };
        valueBuckets.set(key, bucket);
      }
      bucket.count += 1;
      if (origin === "worked-out") {
        bucket.workedOutCount += 1;
      } else if (origin === "stated") {
        bucket.statedCount += 1;
      }
    }
  }

  const values: FilterValueCount[] = [...valueBuckets.values()].sort(
    (left, right) =>
      right.count - left.count ||
      left.value.toLowerCase().localeCompare(right.value.toLowerCase()),
  );

  let status: SingleValueDeadEndStatus;
  if (matches.length === 0) {
    status = "no-matches";
  } else if (values.length === 0) {
    status = "unlabelled";
  } else if (values.length === 1 && unlabelledCount === 0) {
    status = "single-value";
  } else if (values.length === 1) {
    status = "single-value-with-unlabelled";
  } else {
    status = "multiple-values";
  }

  const singleValue = values.length === 1 ? values[0]!.value : null;
  const targetOriginStatus = originStatus(
    statedTargetCount,
    workedOutTargetCount,
  );
  const workedOutConstraintFilters = FILTER_NAMES.filter((name) =>
    workedOutConstraints.has(name),
  );
  const reliesOnWorkedOutMetadata =
    workedOutTargetCount > 0 || workedOutConstraintFilters.length > 0;
  const hasOtherConstraint = otherActiveFilters.length > 0 || hasQueryText;
  const isDeadEnd =
    hasOtherConstraint &&
    (status === "single-value" || status === "single-value-with-unlabelled");

  const message = buildMessage(
    filter,
    status,
    singleValue,
    matches.length,
    labelledCount,
    unlabelledCount,
    values.length,
    otherActiveFilters,
    hasQueryText,
    targetOriginStatus,
    statedTargetCount,
    workedOutTargetCount,
    workedOutConstraintFilters,
  );

  return {
    filter,
    activeValue,
    otherActiveFilters,
    status,
    isDeadEnd,
    totalMatches: matches.length,
    labelledCount,
    unlabelledCount,
    singleValue,
    values,
    targetOriginStatus,
    statedTargetCount,
    workedOutTargetCount,
    workedOutConstraintFilters,
    reliesOnWorkedOutMetadata,
    message,
  };
}

/**
 * Derive read-only hints for task, kind, and category by keeping the other
 * active filters and current words fixed and checking the full local result set.
 * Does not mutate entries or filters.
 */
export function buildFilterSingleValueDeadEnds(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: SingleValueDeadEndsOptions = {},
): FilterSingleValueDeadEndsResult {
  const snapshot = entries.slice();
  const activeFiltersCopy = copyFilters(filters);
  const text = typeof options.text === "string" ? options.text : "";
  const hasQueryText = hasEffectiveQueryText(text);
  const activeFilters = activeFilterNames(activeFiltersCopy);

  const hints = FILTER_NAMES.map((filter) =>
    deriveHintForFilter(
      snapshot,
      activeFiltersCopy,
      text,
      hasQueryText,
      filter,
    ),
  );
  const deadEnds = hints.filter((hint) => hint.isDeadEnd);

  return {
    text,
    hasQueryText,
    activeFilters,
    hints,
    deadEnds,
  };
}

/**
 * Render accessible, read-only text explaining when active filters and current
 * words leave only one possible value (or no labelled values) in another filter.
 * Never changes any selection and never adds form actions.
 */
export function filterSingleValueDeadEndsSection(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: SingleValueDeadEndsOptions = {},
): ViewElement | null {
  const result = buildFilterSingleValueDeadEnds(entries, filters, options);
  const relevant = result.hints.filter(
    (hint) =>
      hint.status === "single-value" ||
      hint.status === "single-value-with-unlabelled" ||
      hint.status === "unlabelled",
  );
  if (relevant.length === 0) {
    return null;
  }

  const scopeParts: string[] = [];
  if (result.activeFilters.length > 0) {
    scopeParts.push(
      `active filters (${result.activeFilters.map(filterDisplayName).join(", ")})`,
    );
  }
  if (result.hasQueryText) {
    scopeParts.push(`search words ("${result.text.trim()}")`);
  }
  const scopeText =
    scopeParts.length > 0
      ? `Read-only check across the full local result set keeping ${scopeParts.join(" and ")} fixed. No selections were changed.`
      : "Read-only check across the full local result set. No selections were changed.";

  return el(
    "section",
    {
      id: "filter-single-value-dead-ends",
      "aria-labelledby": "filter-single-value-dead-ends-heading",
    },
    el(
      "h2",
      { id: "filter-single-value-dead-ends-heading" },
      "Single-value filter hints",
    ),
    el("p", {}, scopeText),
    el(
      "ul",
      {},
      ...relevant.map((hint) =>
        el(
          "li",
          { id: `filter-single-value-hint-${hint.filter}` },
          hint.message,
        ),
      ),
    ),
  );
}
