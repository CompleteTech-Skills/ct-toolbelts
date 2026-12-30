import type { FieldOrigin, IndexEntry } from "../../../core/src/index-entry.ts";
import {
  suggestRemoval,
  type FilterName,
  type IndexFilters,
} from "../../../picker/src/index-filters.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export const APPLY_SUGGESTION_ACTION = "apply-suggestion";
export const BACK_ACTION = "back";

const REMOVE_ROW_PREFIX = "remove-filter:";
const FILTER_ORDER: readonly FilterName[] = ["task", "category", "kind"];

export type FilterRecoveryQuery = {
  text: string;
  filters: IndexFilters;
};

export type InferredFilterNotice = {
  filter: FilterName;
  value: string;
  origin: FieldOrigin;
};

export type FilterRecoverySnapshot = {
  query: FilterRecoveryQuery;
  entries: readonly IndexEntry[];
  inferred?: readonly InferredFilterNotice[];
};

export type FilterRecoveryIntent =
  | {
      type: "apply";
      removedFilter: FilterName;
      query: FilterRecoveryQuery;
    }
  | {
      type: "back";
    };

export type FilterRecoveryScreenViewOptions = {
  notice?: string;
};

export type FilterRecoveryScreen = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(snapshot: FilterRecoverySnapshot, notice?: string): void;
  snapshot(): FilterRecoverySnapshot;
};

function cloneFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function cloneInferred(
  inferred: readonly InferredFilterNotice[] | undefined,
): InferredFilterNotice[] {
  if (inferred === undefined) return [];
  return inferred.map((item) => ({
    filter: item.filter,
    value: item.value,
    origin: item.origin,
  }));
}

function cloneSnapshot(
  snapshot: FilterRecoverySnapshot,
): FilterRecoverySnapshot {
  const cloned: FilterRecoverySnapshot = {
    query: {
      text: snapshot.query.text,
      filters: cloneFilters(snapshot.query.filters),
    },
    entries: snapshot.entries.map((entry) => structuredClone(entry)),
  };
  if (snapshot.inferred !== undefined) {
    cloned.inferred = cloneInferred(snapshot.inferred);
  }
  return cloned;
}

function filterLabel(name: FilterName): string {
  return name === "kind" ? "type" : name;
}

function originLabel(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function resultCountText(count: number): string {
  return `${count} ${count === 1 ? "result" : "results"}`;
}

function removeRowId(filter: FilterName): string {
  return `${REMOVE_ROW_PREFIX}${filter}`;
}

function findInferredNotice(
  inferred: readonly InferredFilterNotice[] | undefined,
  filter: FilterName,
  value: string | undefined,
): InferredFilterNotice | undefined {
  if (inferred === undefined || value === undefined) return undefined;
  return inferred.find(
    (item) =>
      item.filter === filter &&
      item.value.toLowerCase() === value.toLowerCase(),
  );
}

function formatInferredNotice(item: InferredFilterNotice): string {
  return `${filterLabel(item.filter)}: ${item.value} (${originLabel(item.origin)})`;
}

function formatActiveFiltersSummary(
  filters: IndexFilters,
  inferred: readonly InferredFilterNotice[] | undefined,
): string | null {
  const parts: string[] = [];
  for (const name of FILTER_ORDER) {
    const value = filters[name];
    if (value === undefined) continue;
    const notice = findInferredNotice(inferred, name, value);
    const suffix =
      notice !== undefined ? ` (${originLabel(notice.origin)})` : "";
    parts.push(`${filterLabel(name)}=${value}${suffix}`);
  }
  if (parts.length === 0) return null;
  return `Active filters: ${parts.join(", ")}`;
}

function toSuggestionRow(
  suggestion: { filter: FilterName; found: number },
  filters: IndexFilters,
  inferred: readonly InferredFilterNotice[] | undefined,
): ScreenRow {
  const label = filterLabel(suggestion.filter);
  const removedValue = filters[suggestion.filter];
  const notice = findInferredNotice(inferred, suggestion.filter, removedValue);
  const originSuffix =
    notice !== undefined ? ` (${originLabel(notice.origin)})` : "";
  const detail =
    removedValue !== undefined
      ? `removes ${label}: ${removedValue}${originSuffix}`
      : `removes ${label} filter`;
  return {
    id: removeRowId(suggestion.filter),
    text: `Remove ${label} filter (${resultCountText(suggestion.found)})`,
    detail,
    selected: false,
  };
}

export function filterRecoveryScreenView(
  snapshot: FilterRecoverySnapshot,
  options: FilterRecoveryScreenViewOptions = {},
): ScreenView {
  const suggestions = suggestRemoval(snapshot.entries, snapshot.query.filters);
  const notices: string[] = [];

  if (suggestions.length > 0) {
    notices.push("No results match these filters. Choose a filter to remove.");
  } else {
    notices.push(
      "No results match these filters. No single filter removal restores results.",
    );
  }

  const activeFiltersLine = formatActiveFiltersSummary(
    snapshot.query.filters,
    snapshot.inferred,
  );
  if (activeFiltersLine !== null) {
    notices.push(activeFiltersLine);
  }

  if (snapshot.inferred !== undefined) {
    for (const item of snapshot.inferred) {
      const matchesActive =
        snapshot.query.filters[item.filter]?.toLowerCase() ===
        item.value.toLowerCase();
      if (!matchesActive) {
        notices.push(`Inferred ${formatInferredNotice(item)}`);
      }
    }
  }

  if (options.notice !== undefined && options.notice !== "") {
    notices.push(options.notice);
  }

  const rows: ScreenRow[] = suggestions.map((suggestion) =>
    toSuggestionRow(suggestion, snapshot.query.filters, snapshot.inferred),
  );

  const actions: ScreenAction[] = [
    {
      id: APPLY_SUGGESTION_ACTION,
      label: "Remove selected filter",
      enabled: rows.length > 0,
      confirm: false,
    },
    {
      id: BACK_ACTION,
      label: "Back",
      enabled: true,
      confirm: false,
    },
  ];

  return {
    title: "Recover empty filter results",
    query: snapshot.query.text,
    notices,
    rows,
    actions,
  };
}

export function resolveFilterRecoveryEvent(
  event: ScreenEvent,
  snapshot: FilterRecoverySnapshot,
): FilterRecoveryIntent | null {
  if (event.type === "close") {
    return { type: "back" };
  }
  if (event.type !== "action") {
    return null;
  }
  if (event.actionId === BACK_ACTION) {
    return { type: "back" };
  }
  if (event.actionId !== APPLY_SUGGESTION_ACTION || event.rowId === null) {
    return null;
  }
  if (!event.rowId.startsWith(REMOVE_ROW_PREFIX)) {
    return null;
  }
  const candidate = event.rowId.slice(REMOVE_ROW_PREFIX.length);
  if (!FILTER_ORDER.includes(candidate as FilterName)) {
    return null;
  }
  const removedFilter = candidate as FilterName;
  const suggestions = suggestRemoval(snapshot.entries, snapshot.query.filters);
  if (!suggestions.some((suggestion) => suggestion.filter === removedFilter)) {
    return null;
  }

  const nextFilters = cloneFilters(snapshot.query.filters);
  delete nextFilters[removedFilter];
  return {
    type: "apply",
    removedFilter,
    query: {
      text: snapshot.query.text,
      filters: nextFilters,
    },
  };
}

export function createFilterRecoveryScreen(
  initialSnapshot: FilterRecoverySnapshot,
  emit: (intent: FilterRecoveryIntent) => void,
  options: FilterRecoveryScreenViewOptions = {},
): FilterRecoveryScreen {
  let current = cloneSnapshot(initialSnapshot);
  let queryDraft = current.query.text;
  let lastSnapshotQuery = current.query.text;
  let focusedPart: "query" | "rows" | "actions" = "query";
  const screen = createScreen(
    filterRecoveryScreenView(current, options),
    (event) => {
      if (event.type === "query") {
        queryDraft = event.text;
        current = {
          ...current,
          query: { ...current.query, text: event.text },
        };
        screen.update(filterRecoveryScreenView(current, options));
        return;
      }
      const intent = resolveFilterRecoveryEvent(event, current);
      if (intent !== null) {
        emit(intent);
      }
    },
  );

  return {
    render(width: number): string[] {
      return screen.render(width);
    },
    handleInput(data: string): void {
      const wasQueryFocused = focusedPart === "query";
      if (wasQueryFocused) {
        if (data === "\x7f" || data === "\b") {
          const points = Array.from(queryDraft);
          points.pop();
          queryDraft = points.join("");
        } else if (data === " ") {
          queryDraft += " ";
        } else if (
          data !== "\r" &&
          data !== "\x1b" &&
          data !== "\t" &&
          data !== "\x1b[Z" &&
          !data.startsWith("\x1b") &&
          !/[\x9b]/.test(data)
        ) {
          queryDraft += data.replace(
            /[\u0000-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]+/g,
            " ",
          );
        }
      }
      screen.handleInput(data);
      if (data === "\t") {
        focusedPart =
          focusedPart === "query"
            ? "rows"
            : focusedPart === "rows"
              ? "actions"
              : "query";
      } else if (data === "\x1b[Z") {
        focusedPart =
          focusedPart === "query"
            ? "actions"
            : focusedPart === "actions"
              ? "rows"
              : "query";
      }
      if (wasQueryFocused && current.query.text !== queryDraft) {
        current = {
          ...current,
          query: { ...current.query, text: queryDraft },
        };
      }
    },
    refresh(nextSnapshot: FilterRecoverySnapshot, notice?: string): void {
      const next = cloneSnapshot(nextSnapshot);
      if (next.query.text === lastSnapshotQuery) {
        next.query.text = queryDraft;
      } else {
        queryDraft = next.query.text;
      }
      lastSnapshotQuery = nextSnapshot.query.text;
      const view = filterRecoveryScreenView(next, { notice });
      current = next;
      screen.update(view);
    },
    snapshot(): FilterRecoverySnapshot {
      return cloneSnapshot(current);
    },
  };
}
