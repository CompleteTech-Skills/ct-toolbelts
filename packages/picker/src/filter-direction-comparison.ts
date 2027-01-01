import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  readIndexFilters,
  type IndexFilters,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export type TaskOriginSummary = "stated" | "worked-out" | "mixed" | "none";

export type DirectionComparisonOption = {
  /** Exact task filter value preserved through selection and return. */
  readonly value: string;
  /** Matching entry count under the other active filters. */
  readonly count: number;
  readonly resultIds: readonly string[];
  readonly statedCount: number;
  readonly workedOutCount: number;
  readonly originSummary: TaskOriginSummary;
  /** Origin across the supplied list when other active filters empty this option. */
  readonly sourceOriginSummary: TaskOriginSummary;
  readonly selected: boolean;
  /** Distinct accessible label naming the full task, origin, and match count. */
  readonly accessibleLabel: string;
};

export type DirectionComparisonGroup = {
  readonly wordBagKey: string;
  readonly words: readonly string[];
  readonly options: readonly DirectionComparisonOption[];
};

export type DirectionComparisonOptions = {
  readonly highlightedTask?: string;
};

export type TaskDirectionComparisonSummary = {
  readonly filters: Readonly<IndexFilters>;
  readonly groups: readonly DirectionComparisonGroup[];
  readonly highlightedTask: string | null;
  readonly highlightedTaskUnavailable: boolean;
  readonly announcement: string | null;
};

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function otherActiveFilters(filters: IndexFilters): IndexFilters {
  const other: IndexFilters = {};
  if (filters.category !== undefined) other.category = filters.category;
  if (filters.kind !== undefined) other.kind = filters.kind;
  return other;
}

function hiddenFields(
  filters: IndexFilters,
  includeTask: boolean,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (filters.category !== undefined) hidden.category = filters.category;
  if (filters.kind !== undefined) hidden.kind = filters.kind;
  if (includeTask && filters.task !== undefined) hidden.task = filters.task;
  return hidden;
}

function taskTokens(value: string): string[] {
  return value
    .normalize("NFC")
    .trim()
    .toLowerCase()
    .split(/\s+/u)
    .filter((token) => token.length > 0);
}

function wordBagKey(tokens: readonly string[]): string {
  return [...tokens].sort().join("\0");
}

function orderKey(tokens: readonly string[]): string {
  return tokens.join("\0");
}

function originSummary(
  statedCount: number,
  workedOutCount: number,
): TaskOriginSummary {
  if (statedCount > 0 && workedOutCount > 0) return "mixed";
  if (statedCount > 0) return "stated";
  if (workedOutCount > 0) return "worked-out";
  return "none";
}

function countOriginStats(entries: readonly IndexEntry[]): {
  statedCount: number;
  workedOutCount: number;
  summary: TaskOriginSummary;
} {
  let statedCount = 0;
  let workedOutCount = 0;
  for (const entry of entries) {
    const origin: FieldOrigin | undefined = entry.tasks?.origin;
    if (origin === "stated") statedCount += 1;
    else if (origin === "worked-out") workedOutCount += 1;
  }
  return {
    statedCount,
    workedOutCount,
    summary: originSummary(statedCount, workedOutCount),
  };
}

function countText(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function originPhrase(
  statedCount: number,
  workedOutCount: number,
  summary: TaskOriginSummary,
): string {
  if (summary === "stated") {
    return `${statedCount} stated by the source`;
  }
  if (summary === "worked-out") {
    return `${workedOutCount} worked out by Tool Belts`;
  }
  if (summary === "mixed") {
    return `${statedCount} stated by the source, ${workedOutCount} worked out by Tool Belts`;
  }
  return "unavailable under current filters";
}

function sourceOriginHint(summary: TaskOriginSummary): string {
  if (summary === "stated") return "task stated by the source in full list";
  if (summary === "worked-out")
    return "task worked out by Tool Belts in full list";
  if (summary === "mixed")
    return "task stated by the source and worked out by Tool Belts in full list";
  return "no task evidence";
}

function formatAccessibleLabel(
  value: string,
  count: number,
  statedCount: number,
  workedOutCount: number,
  summary: TaskOriginSummary,
  sourceSummary: TaskOriginSummary,
  index: number,
  total: number,
): string {
  const originText =
    count === 0
      ? `${originPhrase(statedCount, workedOutCount, summary)} (${sourceOriginHint(sourceSummary)})`
      : originPhrase(statedCount, workedOutCount, summary);
  return `${value} — ${countText(count)}; ${originText}; option ${index + 1} of ${total}`;
}

function matchesTaskKey(value: string, key: string): boolean {
  return value.toLowerCase() === key;
}

/**
 * Group task filters that contain the same words in different orders so a
 * keyboard user can compare complete task text, origin evidence, and match
 * counts under the other active filters before committing a choice.
 */
export function buildTaskDirectionComparisons(
  entries: readonly IndexEntry[],
  filters: IndexFilters = {},
  options: DirectionComparisonOptions = {},
): TaskDirectionComparisonSummary {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const scopeFilters = otherActiveFilters(activeFilters);
  const categoryScope: IndexFilters =
    activeFilters.category !== undefined
      ? { category: activeFilters.category }
      : {};
  const categoryEntries = applyIndexFilters(snapshot, categoryScope);

  // Collect unique lowercase task keys seen in the current category scope so
  // options emptied by a type filter remain visible for comparison.
  const valueByKey = new Map<string, string>();
  for (const entry of categoryEntries) {
    for (const task of entry.tasks?.value ?? []) {
      const value = taskText(task);
      const key = value.toLowerCase();
      if (!valueByKey.has(key)) valueByKey.set(key, value);
    }
  }

  // If an active or highlighted task matches a known key, preserve its exact spelling.
  const highlightedTask = options.highlightedTask ?? activeFilters.task ?? null;
  const activeKey = activeFilters.task?.toLowerCase();
  const highlightedKey = highlightedTask?.toLowerCase();
  const highlightedTaskUnavailable =
    highlightedKey !== undefined && !valueByKey.has(highlightedKey);

  if (activeKey !== undefined && valueByKey.has(activeKey)) {
    valueByKey.set(activeKey, activeFilters.task!);
  }

  const byBag = new Map<
    string,
    {
      words: string[];
      entries: Array<{ key: string; value: string; order: string }>;
    }
  >();
  for (const [key, value] of valueByKey.entries()) {
    const tokens = taskTokens(value);
    if (tokens.length < 2) continue;
    const bag = wordBagKey(tokens);
    const order = orderKey(tokens);
    let group = byBag.get(bag);
    if (group === undefined) {
      group = { words: [...tokens].sort(), entries: [] };
      byBag.set(bag, group);
    }
    group.entries.push({ key, value, order });
  }

  const groups: DirectionComparisonGroup[] = [];
  for (const [bag, group] of byBag.entries()) {
    const distinctOrders = new Set(group.entries.map((item) => item.order));
    if (distinctOrders.size < 2) continue;

    const total = group.entries.length;
    const comparisonOptions: DirectionComparisonOption[] = group.entries.map(
      (item, index) => {
        const matches = applyIndexFilters(snapshot, {
          ...scopeFilters,
          task: item.value,
        });
        const sourceMatches = applyIndexFilters(categoryEntries, {
          task: item.value,
        });
        const activeStats = countOriginStats(matches);
        const sourceStats = countOriginStats(sourceMatches);
        const selected =
          activeKey !== undefined && matchesTaskKey(item.value, activeKey);

        return {
          value: item.value,
          count: matches.length,
          resultIds: matches.map((entry) => entry.id),
          statedCount: activeStats.statedCount,
          workedOutCount: activeStats.workedOutCount,
          originSummary: activeStats.summary,
          sourceOriginSummary: sourceStats.summary,
          selected,
          accessibleLabel: formatAccessibleLabel(
            item.value,
            matches.length,
            activeStats.statedCount,
            activeStats.workedOutCount,
            activeStats.summary,
            sourceStats.summary,
            index,
            total,
          ),
        };
      },
    );

    groups.push({
      wordBagKey: bag,
      words: group.words,
      options: comparisonOptions,
    });
  }

  let announcement: string | null = null;
  if (highlightedTaskUnavailable && highlightedTask !== null) {
    announcement = `The highlighted task "${highlightedTask}" is no longer available in the refreshed list. ${groups.length} ${groups.length === 1 ? "comparison group" : "comparison groups"} shown.`;
  } else if (groups.length > 0) {
    announcement = `${groups.length} task direction ${groups.length === 1 ? "comparison group" : "comparison groups"} available. Choose an option before applying.`;
  } else {
    announcement = "No opposite-order task filters to compare.";
  }

  return {
    filters: activeFilters,
    groups,
    highlightedTask,
    highlightedTaskUnavailable,
    announcement,
  };
}

/**
 * Validate a committed direction comparison choice while preserving the exact
 * submitted task value and other active filters.
 */
export function readDirectionComparisonSelection(
  values: ActionValues,
  previousFilters: IndexFilters = {},
): { ok: true; filters: IndexFilters } | { ok: false; message: string } {
  const parsed = readIndexFilters(values);
  if (!parsed.ok) return parsed;
  const filters: IndexFilters = {
    ...(previousFilters.category !== undefined
      ? { category: previousFilters.category }
      : {}),
    ...(previousFilters.kind !== undefined
      ? { kind: previousFilters.kind }
      : {}),
    ...parsed.filters,
  };
  return { ok: true, filters };
}

function renderGroup(
  group: DirectionComparisonGroup,
  groupIndex: number,
): ViewNode {
  const legendText = `Compare word order: ${group.words.join(" ")}`;
  const rows: ViewNode[] = group.options.map((option, optionIndex) => {
    const inputId = `direction-option-${groupIndex}-${optionIndex}`;
    return el(
      "div",
      {},
      el("input", {
        id: inputId,
        type: "radio",
        name: "task",
        value: option.value,
        ...(option.selected ? { checked: true } : {}),
      }),
      el("label", { for: inputId }, option.accessibleLabel),
    );
  });

  return el("fieldset", {}, el("legend", {}, legendText), ...rows);
}

/**
 * Render a keyboard-friendly comparison view allowing a user to move across
 * same-word task filters with different word orders before committing a choice,
 * or return with the exact previous task filter intact.
 */
export function taskDirectionComparisonView(
  entries: readonly IndexEntry[],
  filters: IndexFilters = {},
  options: DirectionComparisonOptions = {},
): PickerView {
  const summary = buildTaskDirectionComparisons(entries, filters, options);
  const body: ViewNode[] = [
    el("h2", {}, "Compare task word order"),
    el(
      "p",
      {},
      "These task filters contain the same words in different orders. Compare the complete task, origin, and matching result count before applying.",
    ),
  ];

  if (summary.highlightedTaskUnavailable && summary.highlightedTask !== null) {
    body.push(
      el(
        "p",
        { role: "status" },
        `The highlighted task "${summary.highlightedTask}" is no longer available in the refreshed list.`,
      ),
    );
  }

  if (summary.groups.length === 0) {
    body.push(
      el(
        "p",
        {},
        "No opposite-order task filters are available under the current list.",
      ),
    );
  } else {
    body.push(
      actionForm(
        "filter-index",
        hiddenFields(summary.filters, false),
        ...summary.groups.map((group, index) => renderGroup(group, index)),
        el("button", { type: "submit" }, "Apply task filter"),
      ),
    );
  }

  body.push(
    actionForm(
      "filter-index",
      hiddenFields(summary.filters, true),
      el("button", { type: "submit" }, "Return without changing task filter"),
    ),
  );

  return {
    title: "Compare task word order",
    body,
    announcement: summary.announcement,
  };
}
