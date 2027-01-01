import {
  taskText,
  type Category,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  indexFilterView,
  type IndexFilters,
} from "./index-filters.ts";
import {
  actionForm,
  el,
  type ActionValues,
  type PickerView,
  type ViewNode,
} from "./picker-view.ts";

export const BROWSE_TASK_OBJECTS_ACTION = "browse-task-objects";
const MAX_OBJECT_LENGTH = 120;
const ALLOWED_ACTION_KEYS = new Set([
  "action",
  "object",
  "category",
  "kind",
  "task",
]);

export type TaskObjectOriginSummary = "stated" | "worked-out" | "mixed";

export type TaskObjectOption = {
  readonly task: string;
  readonly verb: string;
  readonly object: string;
  readonly count: number;
  readonly statedCount: number;
  readonly workedOutCount: number;
  readonly hasStated: boolean;
  readonly includesWorkedOut: boolean;
  readonly originSummary: TaskObjectOriginSummary;
  readonly selected: boolean;
};

export type TaskObjectGroup = {
  readonly key: string;
  readonly object: string;
  readonly entryCount: number;
  readonly taskCount: number;
  readonly statedEntryCount: number;
  readonly workedOutEntryCount: number;
  readonly hasStated: boolean;
  readonly includesWorkedOut: boolean;
  readonly originSummary: TaskObjectOriginSummary;
  readonly tasks: readonly TaskObjectOption[];
};

export type TaskObjectBrowseOptions = {
  readonly selectedObject?: string;
};

export type TaskObjectBrowseSummary = {
  readonly category: Category | null;
  readonly kind: "skill" | "tool" | "belt" | null;
  readonly activeTask: string | null;
  readonly selectedObject: string | null;
  readonly selectedGroup: TaskObjectGroup | null;
  readonly objectUnavailable: boolean;
  readonly missingObjectLabel: string | null;
  readonly groups: readonly TaskObjectGroup[];
  readonly announcement: string | null;
  readonly entryCountWithoutTasks: number;
};

type GroupAccumulator = {
  readonly key: string;
  readonly object: string;
  readonly entryOrigins: Map<IndexEntry, FieldOrigin>;
  readonly tasks: Map<string, Task>;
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

function retainedHiddenFields(
  filters: IndexFilters,
  includeTask: boolean,
): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (filters.category !== undefined) hidden.category = filters.category;
  if (filters.kind !== undefined) hidden.kind = filters.kind;
  if (includeTask && filters.task !== undefined) hidden.task = filters.task;
  return hidden;
}

function originSummaryFromCounts(
  statedCount: number,
  workedOutCount: number,
): TaskObjectOriginSummary {
  if (statedCount > 0 && workedOutCount > 0) return "mixed";
  if (workedOutCount > 0) return "worked-out";
  return "stated";
}

function originPhrase(
  summary: TaskObjectOriginSummary,
  statedCount: number,
  workedOutCount: number,
): string {
  if (summary === "worked-out") {
    return "worked out by Tool Belts";
  }
  if (summary === "mixed") {
    return `includes worked-out values (${statedCount} stated, ${workedOutCount} worked out by Tool Belts)`;
  }
  return "stated by the source";
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function normalizeSelectedObject(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Validate query/form values for selecting or clearing a task object group.
 * Refuses unknown keys, invalid actions, duplicate values, non-strings, and
 * object names longer than the index entry task object limit.
 */
export function readTaskObjectBrowseSelection(
  values: ActionValues,
): { ok: true; object?: string } | { ok: false; message: string } {
  const keys = Object.keys(values);
  if (
    keys.some((key) => !ALLOWED_ACTION_KEYS.has(key)) ||
    (Object.hasOwn(values, "action") &&
      (values.action?.length !== 1 ||
        values.action[0] !== BROWSE_TASK_OBJECTS_ACTION))
  ) {
    return { ok: false, message: "Unknown object browse action" };
  }
  if (!Object.hasOwn(values, "object")) {
    return { ok: true };
  }
  const supplied = values.object;
  if (!Array.isArray(supplied) || supplied.length !== 1) {
    return { ok: false, message: "Choose one task object" };
  }
  const raw = supplied[0];
  if (typeof raw !== "string") {
    return { ok: false, message: "Invalid task object" };
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }
  if (trimmed.length > MAX_OBJECT_LENGTH) {
    return {
      ok: false,
      message: `Task objects must be at most ${MAX_OBJECT_LENGTH} characters`,
    };
  }
  return { ok: true, object: trimmed };
}

function buildGroupOption(
  snapshot: readonly IndexEntry[],
  constraints: IndexFilters,
  activeTaskLower: string | undefined,
  task: Task,
): TaskObjectOption {
  const fullTask = taskText(task);
  const matches = applyIndexFilters(snapshot, {
    ...constraints,
    task: fullTask,
  });

  let statedCount = 0;
  let workedOutCount = 0;
  for (const entry of matches) {
    if (entry.tasks?.origin === "worked-out") {
      workedOutCount += 1;
    } else if (entry.tasks?.origin === "stated") {
      statedCount += 1;
    }
  }

  return {
    task: fullTask,
    verb: task.verb,
    object: task.object,
    count: matches.length,
    statedCount,
    workedOutCount,
    hasStated: statedCount > 0,
    includesWorkedOut: workedOutCount > 0,
    originSummary: originSummaryFromCounts(statedCount, workedOutCount),
    selected:
      activeTaskLower !== undefined &&
      fullTask.toLowerCase() === activeTaskLower,
  };
}

/**
 * Derive task object groups directly from marked (verb, object) pairs under
 * the active category and type constraints without altering query semantics,
 * index storage, or inference rules.
 */
export function buildTaskObjectBrowse(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: TaskObjectBrowseOptions = {},
): TaskObjectBrowseSummary {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const constraints = constraintFilters(activeFilters);
  const activeTaskLower = activeFilters.task?.toLowerCase();
  const scopedEntries = applyIndexFilters(snapshot, constraints);

  const grouped = new Map<string, GroupAccumulator>();
  let entryCountWithoutTasks = 0;

  for (const entry of scopedEntries) {
    const markedTasks = entry.tasks;
    if (markedTasks === undefined || markedTasks.value.length === 0) {
      entryCountWithoutTasks += 1;
      continue;
    }

    for (const task of markedTasks.value) {
      const object = task.object.trim();
      const objectKey = object.toLowerCase();
      let accumulator = grouped.get(objectKey);
      if (accumulator === undefined) {
        accumulator = {
          key: objectKey,
          object,
          entryOrigins: new Map<IndexEntry, FieldOrigin>(),
          tasks: new Map<string, Task>(),
        };
        grouped.set(objectKey, accumulator);
      }

      if (!accumulator.entryOrigins.has(entry)) {
        accumulator.entryOrigins.set(entry, markedTasks.origin);
      }

      const taskKey = taskText(task).toLowerCase();
      if (!accumulator.tasks.has(taskKey)) {
        accumulator.tasks.set(taskKey, task);
      }
    }
  }

  const groups: TaskObjectGroup[] = [...grouped.values()]
    .sort((left, right) => compareText(left.key, right.key))
    .map((accumulator) => {
      let statedEntryCount = 0;
      let workedOutEntryCount = 0;
      for (const origin of accumulator.entryOrigins.values()) {
        if (origin === "worked-out") {
          workedOutEntryCount += 1;
        } else {
          statedEntryCount += 1;
        }
      }

      const tasks = [...accumulator.tasks.values()]
        .map((task) =>
          buildGroupOption(snapshot, constraints, activeTaskLower, task),
        )
        .filter((option) => option.count > 0)
        .sort(
          (left, right) =>
            compareText(left.task.toLowerCase(), right.task.toLowerCase()) ||
            compareText(left.verb, right.verb) ||
            compareText(left.object, right.object),
        );

      return {
        key: accumulator.key,
        object: accumulator.object,
        entryCount: accumulator.entryOrigins.size,
        taskCount: tasks.length,
        statedEntryCount,
        workedOutEntryCount,
        hasStated: statedEntryCount > 0,
        includesWorkedOut: workedOutEntryCount > 0,
        originSummary: originSummaryFromCounts(
          statedEntryCount,
          workedOutEntryCount,
        ),
        tasks,
      };
    });

  const selectedObject = normalizeSelectedObject(options.selectedObject);
  const selectedGroup =
    selectedObject === null
      ? null
      : (groups.find((group) => group.key === selectedObject.toLowerCase()) ??
        null);
  const objectUnavailable = selectedObject !== null && selectedGroup === null;
  const missingObjectLabel = objectUnavailable ? selectedObject : null;

  const announcement = objectUnavailable
    ? groups.length === 0
      ? `Object "${missingObjectLabel}" is no longer available after refresh. No task objects are available for the current filters.`
      : `Object "${missingObjectLabel}" is no longer available after refresh. Showing all objects.`
    : null;

  return {
    category: activeFilters.category ?? null,
    kind: activeFilters.kind ?? null,
    activeTask: activeFilters.task ?? null,
    selectedObject,
    selectedGroup,
    objectUnavailable,
    missingObjectLabel,
    groups,
    announcement,
    entryCountWithoutTasks,
  };
}

function backToAllObjectsForm(filters: IndexFilters): ViewNode {
  return actionForm(
    BROWSE_TASK_OBJECTS_ACTION,
    retainedHiddenFields(filters, true),
    el(
      "button",
      { id: "back-to-all-objects", type: "submit" },
      "Back to all objects",
    ),
  );
}

function objectListSection(
  groups: readonly TaskObjectGroup[],
  filters: IndexFilters,
  includeHeading: boolean,
): ViewNode[] {
  const nodes: ViewNode[] = [];
  if (includeHeading) {
    nodes.push(
      el("h2", { id: "task-object-browse-heading" }, "Browse tasks by object"),
    );
  }
  if (groups.length === 0) {
    nodes.push(
      el("p", {}, "No task objects are available for the current filters."),
    );
    return nodes;
  }

  nodes.push(
    el(
      "p",
      {},
      "Choose an object to see the full selectable tasks, counts, and whether matches include worked-out values.",
    ),
  );
  nodes.push(
    el(
      "ul",
      {},
      ...groups.map((group) => {
        const label = `${group.object} (${countLabel(group.entryCount, "entry", "entries")}, ${countLabel(group.taskCount, "task", "tasks")}; ${originPhrase(group.originSummary, group.statedEntryCount, group.workedOutEntryCount)})`;
        return el(
          "li",
          {},
          actionForm(
            BROWSE_TASK_OBJECTS_ACTION,
            {
              ...retainedHiddenFields(filters, true),
              object: group.object,
            },
            el("button", { type: "submit" }, label),
          ),
        );
      }),
    ),
  );
  return nodes;
}

function selectedObjectSection(
  group: TaskObjectGroup,
  filters: IndexFilters,
): ViewNode {
  const retained = retainedHiddenFields(filters, false);
  const heading = el(
    "h2",
    { id: "task-object-browse-heading" },
    `Tasks for ${group.object}`,
  );
  const summaryText = `${countLabel(group.entryCount, "entry", "entries")} across ${countLabel(group.taskCount, "task", "tasks")}; ${originPhrase(group.originSummary, group.statedEntryCount, group.workedOutEntryCount)}.`;

  const taskItems = group.tasks.map((option) => {
    const label = `${option.task}${option.selected ? " (selected)" : ""} (${countLabel(option.count, "entry", "entries")}; ${originPhrase(option.originSummary, option.statedCount, option.workedOutCount)})`;
    return el(
      "li",
      {},
      actionForm(
        "filter-index",
        { ...retained, task: option.task },
        el("button", { type: "submit" }, label),
      ),
    );
  });

  return el(
    "section",
    {
      id: "task-object-browse",
      "aria-labelledby": "task-object-browse-heading",
    },
    heading,
    backToAllObjectsForm(filters),
    el("p", {}, summaryText),
    el("ul", {}, ...taskItems),
  );
}

/**
 * Render the existing index filter view with an accessible section for
 * browsing indexed tasks by object, reusing the existing task filter action
 * for the final choice while retaining category and type constraints.
 */
export function taskObjectBrowseView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  options: TaskObjectBrowseOptions = {},
): PickerView {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const baseView = indexFilterView(snapshot, activeFilters);
  const summary = buildTaskObjectBrowse(snapshot, activeFilters, options);

  let section: ViewNode;
  if (summary.selectedGroup !== null) {
    section = selectedObjectSection(summary.selectedGroup, activeFilters);
  } else if (summary.objectUnavailable && summary.missingObjectLabel !== null) {
    section = el(
      "section",
      {
        id: "task-object-browse",
        "aria-labelledby": "task-object-browse-heading",
      },
      el("h2", { id: "task-object-browse-heading" }, "Browse tasks by object"),
      el("p", { id: "task-object-unavailable" }, summary.announcement ?? ""),
      backToAllObjectsForm(activeFilters),
      ...objectListSection(summary.groups, activeFilters, false),
    );
  } else {
    section = el(
      "section",
      {
        id: "task-object-browse",
        "aria-labelledby": "task-object-browse-heading",
      },
      ...objectListSection(summary.groups, activeFilters, true),
    );
  }

  const body = baseView.body.slice();
  body.splice(Math.min(2, body.length), 0, section);

  const announcement =
    summary.announcement === null
      ? baseView.announcement
      : baseView.announcement === null
        ? summary.announcement
        : `${summary.announcement} ${baseView.announcement}`;

  return {
    title: baseView.title,
    body,
    announcement,
  };
}
