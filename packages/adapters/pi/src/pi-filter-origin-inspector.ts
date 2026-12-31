import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
  type Marked,
  type Task,
} from "../../../core/src/index-entry.ts";
import type {
  FilterName,
  IndexFilters,
} from "../../../picker/src/index-filters.ts";
import {
  createScreen,
  type ScreenAction,
  type ScreenEvent,
  type ScreenRow,
  type ScreenView,
} from "./screen.ts";

export const INSPECT_FILTER_RESULT_ACTION = "inspect-filter-result";
export const INSPECT_TASK_ACTION = "inspect-task";
export const BACK_TO_FILTER_RESULTS_ACTION = "back-to-filter-results";

export type PiFilterOriginInspectorIntent =
  | { type: "return-to-result"; entryId: string }
  | { type: "entry-unavailable"; entryId: string }
  | { type: "close" };

export type PiFilterOriginInspectorOptions = {
  entries: readonly IndexEntry[];
  filters: IndexFilters;
  initialEntryId?: string;
};

export type PiFilterOriginInspector = {
  render(width: number): string[];
  handleInput(data: string): void;
  refresh(entries: readonly IndexEntry[], filters?: IndexFilters): void;
  selectedId(): string | null;
  activeEntryId(): string | null;
  mode(): "results" | "details";
};

const FILTER_ORDER: readonly FilterName[] = ["task", "category", "kind"];
const FILTER_LABELS: Readonly<Record<FilterName, string>> = {
  task: "task",
  category: "category",
  kind: "type",
};

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

function cloneFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function cloneMarked<T>(
  field: Marked<T>,
  copyValue: (value: T) => T,
): Marked<T> {
  return {
    value: copyValue(field.value),
    origin: field.origin,
  };
}

function cloneEntry(entry: IndexEntry): IndexEntry {
  const copy: IndexEntry = {
    id: entry.id,
    name: entry.name,
    kind: cloneMarked(entry.kind, (value) => value),
    sources: cloneMarked(entry.sources, (value) => [...value]),
    private: entry.private,
    mayBeSaved: entry.mayBeSaved,
  };
  if (entry.description !== undefined) copy.description = entry.description;
  if (entry.version !== undefined) copy.version = entry.version;
  if (entry.tasks !== undefined) {
    copy.tasks = cloneMarked(entry.tasks, (tasks) =>
      tasks.map((task) => ({ verb: task.verb, object: task.object })),
    );
  }
  if (entry.category !== undefined) {
    copy.category = cloneMarked(entry.category, (value) => value);
  }
  if (entry.useCases !== undefined) {
    copy.useCases = cloneMarked(entry.useCases, (value) => [...value]);
  }
  if (entry.provider !== undefined) {
    copy.provider = cloneMarked(entry.provider, (value) => value);
  }
  if (entry.sourceTags !== undefined) copy.sourceTags = [...entry.sourceTags];
  if (entry.sourceCategories !== undefined) {
    copy.sourceCategories = [...entry.sourceCategories];
  }
  return copy;
}

function activeFiltersNotice(filters: IndexFilters): string {
  const parts: string[] = [];
  for (const name of FILTER_ORDER) {
    const value = filters[name];
    if (value !== undefined && value !== "") {
      parts.push(`${FILTER_LABELS[name]}=${value}`);
    }
  }
  return parts.length === 0
    ? "Active filters: none"
    : `Active filters: ${parts.join(", ")}`;
}

function taskMatchesFilter(task: Task, filters: IndexFilters): boolean {
  if (filters.task === undefined) return false;
  return taskText(task).toLowerCase() === filters.task.toLowerCase();
}

function categorySummary(entry: IndexEntry): string {
  if (entry.category === undefined) {
    return "Category: not provided (missing)";
  }
  return `Category: ${entry.category.value} (${originText(entry.category.origin)})`;
}

function tasksSummary(entry: IndexEntry): string {
  const tasks = entry.tasks?.value ?? [];
  if (entry.tasks === undefined || tasks.length === 0) {
    return "Tasks: not provided (missing)";
  }
  const label = tasks.length === 1 ? "1 task" : `${tasks.length} tasks`;
  return `Tasks: ${label} (${originText(entry.tasks.origin)})`;
}

function buildResultsView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  selectedId: string | null,
  notice: string,
): ScreenView {
  const notices = [activeFiltersNotice(filters)];
  if (notice !== "") notices.push(notice);
  const rows: ScreenRow[] = entries.map((entry) => ({
    id: entry.id,
    text: `${entry.name} [${entry.kind.value}: ${originText(entry.kind.origin)}]`,
    detail: `ID: ${entry.id} | ${categorySummary(entry)} | ${tasksSummary(entry)}`,
    selected: selectedId === entry.id,
  }));
  const actions: ScreenAction[] = [
    {
      id: INSPECT_FILTER_RESULT_ACTION,
      label: "Inspect details",
      enabled: entries.length > 0,
      confirm: false,
    },
  ];
  return {
    title: "Filtered index results",
    query: "",
    notices,
    rows,
    actions,
  };
}

function buildDetailsView(
  entry: IndexEntry,
  filters: IndexFilters,
  selectedTaskIndex: number | null,
  notice: string,
): ScreenView {
  const notices = [activeFiltersNotice(filters), `Entry ID: ${entry.id}`];
  const tasks = entry.tasks?.value ?? [];
  if (
    selectedTaskIndex !== null &&
    entry.tasks !== undefined &&
    selectedTaskIndex >= 0 &&
    selectedTaskIndex < tasks.length
  ) {
    const task = tasks[selectedTaskIndex]!;
    const matchText =
      filters.task === undefined
        ? ""
        : taskMatchesFilter(task, filters)
          ? " | matches active task filter"
          : " | does not match active task filter";
    notices.push(
      `Inspecting task ${selectedTaskIndex + 1} of ${tasks.length}: ${taskText(task)} (${originText(entry.tasks.origin)})${matchText}`,
    );
  }
  if (notice !== "") notices.push(notice);

  const rows: ScreenRow[] = [
    {
      id: "field:kind",
      text: `Type: ${entry.kind.value}`,
      detail: originText(entry.kind.origin),
      selected: false,
    },
    entry.category === undefined
      ? {
          id: "field:category",
          text: "Category: not provided (missing)",
          detail: "No category value recorded",
          selected: false,
        }
      : {
          id: "field:category",
          text: `Category: ${entry.category.value}`,
          detail: originText(entry.category.origin),
          selected: false,
        },
  ];

  if (entry.tasks === undefined || tasks.length === 0) {
    rows.push({
      id: "field:tasks",
      text: "Tasks: not provided (missing)",
      detail: "No task values recorded",
      selected: false,
    });
  } else {
    for (let index = 0; index < tasks.length; index += 1) {
      const task = tasks[index]!;
      const filterSuffix =
        filters.task === undefined
          ? ""
          : taskMatchesFilter(task, filters)
            ? " [matches active task filter]"
            : "";
      rows.push({
        id: `task:${index}`,
        text: `Task: ${taskText(task)}${filterSuffix}`,
        detail: `${originText(entry.tasks.origin)} (verb: ${task.verb}, object: ${task.object})`,
        selected: selectedTaskIndex === index,
      });
    }
  }

  const actions: ScreenAction[] = [
    {
      id: INSPECT_TASK_ACTION,
      label: "Inspect task",
      enabled: entry.tasks !== undefined && tasks.length > 0,
      confirm: false,
    },
    {
      id: BACK_TO_FILTER_RESULTS_ACTION,
      label: "Back to results",
      enabled: true,
      confirm: false,
    },
  ];

  return {
    title: `Field origins: ${entry.name}`,
    query: "",
    notices,
    rows,
    actions,
  };
}

function parseTaskRowId(rowId: string | null): number | null {
  if (rowId === null || !rowId.startsWith("task:")) return null;
  const raw = rowId.slice("task:".length);
  if (!/^\d+$/.test(raw)) return null;
  return Number(raw);
}

/**
 * A read-only Pi keyboard detail view for inspecting stated versus worked-out
 * field origins on populated filter results. Returns null when no results exist.
 */
export function createPiFilterOriginInspector(
  options: PiFilterOriginInspectorOptions,
  emit: (intent: PiFilterOriginInspectorIntent) => void,
): PiFilterOriginInspector | null {
  if (options.entries.length === 0) return null;

  let entries = options.entries.map(cloneEntry);
  let filters = cloneFilters(options.filters);
  let currentMode: "results" | "details" = "results";
  let selectedId: string | null = null;
  let activeEntryId: string | null = null;
  let selectedTaskIndex: number | null = null;
  let notice = "";
  let detailsScreen: ReturnType<typeof createScreen> | null = null;

  const findEntry = (id: string | null): IndexEntry | undefined =>
    id === null ? undefined : entries.find((entry) => entry.id === id);

  const returnToResults = (entryId: string): void => {
    const stillPresent = findEntry(entryId) !== undefined;
    currentMode = "results";
    detailsScreen = null;
    activeEntryId = null;
    selectedTaskIndex = null;
    if (stillPresent) {
      selectedId = entryId;
      notice = "";
      resultsScreen.update(
        buildResultsView(entries, filters, selectedId, notice),
      );
      emit({ type: "return-to-result", entryId });
    } else {
      selectedId = null;
      notice =
        "The inspected entry is no longer available in the refreshed results.";
      resultsScreen.update(
        buildResultsView(entries, filters, selectedId, notice),
      );
      emit({ type: "entry-unavailable", entryId });
    }
  };

  const openDetails = (entry: IndexEntry): void => {
    selectedId = entry.id;
    activeEntryId = entry.id;
    selectedTaskIndex = null;
    notice = "";
    currentMode = "details";
    resultsScreen.update(buildResultsView(entries, filters, selectedId, ""));
    detailsScreen = createScreen(
      buildDetailsView(entry, filters, selectedTaskIndex, notice),
      handleDetailsEvent,
    );
  };

  const handleResultsEvent = (event: ScreenEvent): void => {
    if (event.type === "close") {
      emit({ type: "close" });
      return;
    }
    if (event.type === "toggle") {
      const entry = findEntry(event.rowId);
      if (entry === undefined) return;
      selectedId = selectedId === entry.id ? null : entry.id;
      notice = "";
      resultsScreen.update(
        buildResultsView(entries, filters, selectedId, notice),
      );
      return;
    }
    if (
      event.type !== "action" ||
      event.actionId !== INSPECT_FILTER_RESULT_ACTION
    ) {
      return;
    }
    const target = findEntry(event.rowId ?? selectedId);
    if (target === undefined) return;
    openDetails(target);
  };

  const handleDetailsEvent = (event: ScreenEvent): void => {
    const entry = findEntry(activeEntryId);
    if (entry === undefined) {
      if (activeEntryId !== null) returnToResults(activeEntryId);
      return;
    }
    if (event.type === "close") {
      returnToResults(entry.id);
      return;
    }
    if (event.type === "toggle") {
      const taskIndex = parseTaskRowId(event.rowId);
      if (
        taskIndex === null ||
        entry.tasks === undefined ||
        taskIndex >= entry.tasks.value.length
      ) {
        return;
      }
      selectedTaskIndex = selectedTaskIndex === taskIndex ? null : taskIndex;
      notice = "";
      detailsScreen?.update(
        buildDetailsView(entry, filters, selectedTaskIndex, notice),
      );
      return;
    }
    if (event.type !== "action") return;
    if (event.actionId === BACK_TO_FILTER_RESULTS_ACTION) {
      returnToResults(entry.id);
      return;
    }
    if (event.actionId === INSPECT_TASK_ACTION) {
      const taskIndex = parseTaskRowId(event.rowId);
      if (
        taskIndex === null ||
        entry.tasks === undefined ||
        taskIndex >= entry.tasks.value.length
      ) {
        notice = "Focus a task row to inspect its origin.";
      } else {
        selectedTaskIndex = taskIndex;
        notice = "";
      }
      detailsScreen?.update(
        buildDetailsView(entry, filters, selectedTaskIndex, notice),
      );
    }
  };

  const resultsScreen = createScreen(
    buildResultsView(entries, filters, selectedId, notice),
    handleResultsEvent,
  );

  if (options.initialEntryId !== undefined) {
    const initial = findEntry(options.initialEntryId);
    if (initial !== undefined) {
      openDetails(initial);
    }
  }

  const refresh = (
    nextEntries: readonly IndexEntry[],
    nextFilters?: IndexFilters,
  ): void => {
    entries = nextEntries.map(cloneEntry);
    if (nextFilters !== undefined) {
      filters = cloneFilters(nextFilters);
    }

    if (currentMode === "details" && activeEntryId !== null) {
      const refreshed = findEntry(activeEntryId);
      if (refreshed === undefined) {
        const missingId = activeEntryId;
        currentMode = "results";
        detailsScreen = null;
        activeEntryId = null;
        selectedTaskIndex = null;
        selectedId = null;
        notice =
          entries.length === 0
            ? "The inspected entry is no longer available and no results remain after refresh."
            : "The inspected entry is no longer available in the refreshed results.";
        resultsScreen.update(
          buildResultsView(entries, filters, selectedId, notice),
        );
        emit({ type: "entry-unavailable", entryId: missingId });
        return;
      }
      const taskCount = refreshed.tasks?.value.length ?? 0;
      if (selectedTaskIndex !== null && selectedTaskIndex >= taskCount) {
        selectedTaskIndex = null;
        notice = "The previously inspected task is no longer listed.";
      } else {
        notice = "Entry refreshed.";
      }
      resultsScreen.update(buildResultsView(entries, filters, selectedId, ""));
      detailsScreen?.update(
        buildDetailsView(refreshed, filters, selectedTaskIndex, notice),
      );
      return;
    }

    if (selectedId !== null && findEntry(selectedId) === undefined) {
      const missingId = selectedId;
      selectedId = null;
      notice =
        entries.length === 0
          ? "The selected entry is no longer available and no results remain after refresh."
          : "The selected entry is no longer available in the refreshed results.";
      resultsScreen.update(
        buildResultsView(entries, filters, selectedId, notice),
      );
      emit({ type: "entry-unavailable", entryId: missingId });
      return;
    }

    notice =
      entries.length === 0
        ? "No results remain after refresh."
        : "Results refreshed.";
    resultsScreen.update(
      buildResultsView(entries, filters, selectedId, notice),
    );
  };

  return {
    render: (width) =>
      (currentMode === "details" && detailsScreen !== null
        ? detailsScreen
        : resultsScreen
      ).render(width),
    handleInput: (data) => {
      (currentMode === "details" && detailsScreen !== null
        ? detailsScreen
        : resultsScreen
      ).handleInput(data);
    },
    refresh,
    selectedId: () => selectedId,
    activeEntryId: () => activeEntryId,
    mode: () => currentMode,
  };
}
