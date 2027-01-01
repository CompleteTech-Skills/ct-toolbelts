import {
  taskText,
  type Category,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import {
  applyIndexFilters,
  indexFilterView,
  taskOptions,
  type IndexFilters,
} from "./index-filters.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

export type TaskEvidenceStatus = "stated" | "inferred-only";

export type CategoryTaskOriginBreakdown = {
  readonly statedCategoryStatedTask: number;
  readonly statedCategoryInferredTask: number;
  readonly inferredCategoryStatedTask: number;
  readonly inferredCategoryInferredTask: number;
};

export type CategoryTaskOptionProvenance = {
  readonly value: string;
  readonly selected: boolean;
  readonly total: number;
  readonly statedTaskCount: number;
  readonly inferredTaskCount: number;
  readonly status: TaskEvidenceStatus;
  readonly breakdown: CategoryTaskOriginBreakdown;
};

export type CategoryTaskProvenanceSummary = {
  readonly browsingCategory: boolean;
  readonly category: Category | null;
  readonly kind: "skill" | "tool" | "belt" | null;
  readonly activeTask: string | null;
  readonly activeResultCount: number;
  readonly options: readonly CategoryTaskOptionProvenance[];
};

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function countLabel(count: number): string {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

function formatBreakdownText(breakdown: CategoryTaskOriginBreakdown): string {
  const parts: string[] = [];
  if (breakdown.statedCategoryStatedTask > 0) {
    parts.push(
      `stated category and stated task: ${breakdown.statedCategoryStatedTask}`,
    );
  }
  if (breakdown.statedCategoryInferredTask > 0) {
    parts.push(
      `stated category and inferred task: ${breakdown.statedCategoryInferredTask}`,
    );
  }
  if (breakdown.inferredCategoryStatedTask > 0) {
    parts.push(
      `inferred category and stated task: ${breakdown.inferredCategoryStatedTask}`,
    );
  }
  if (breakdown.inferredCategoryInferredTask > 0) {
    parts.push(
      `inferred category and inferred task: ${breakdown.inferredCategoryInferredTask}`,
    );
  }
  return parts.join("; ");
}

function formatOptionSummary(option: CategoryTaskOptionProvenance): string {
  if (option.status === "inferred-only") {
    return `${option.value} — ${countLabel(option.total)}, inferred task labels only`;
  }
  return `${option.value} — ${countLabel(option.total)}, ${option.statedTaskCount} stated, ${option.inferredTaskCount} inferred`;
}

function statusDescription(status: TaskEvidenceStatus): string {
  return status === "inferred-only"
    ? "inferred task labels only (worked out by Tool Belts)"
    : "at least one stated task label";
}

type MutableOriginCounts = {
  statedCategoryStatedTask: number;
  statedCategoryInferredTask: number;
  inferredCategoryStatedTask: number;
  inferredCategoryInferredTask: number;
};

function emptyOriginCounts(): MutableOriginCounts {
  return {
    statedCategoryStatedTask: 0,
    statedCategoryInferredTask: 0,
    inferredCategoryStatedTask: 0,
    inferredCategoryInferredTask: 0,
  };
}

/**
 * Derive task provenance counts while browsing a category from the supplied
 * entries and active filters using the existing picker filter rules.
 * Each matching entry is counted at most once per task option.
 */
export function buildCategoryTaskProvenance(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): CategoryTaskProvenanceSummary {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const activeResultCount = applyIndexFilters(snapshot, activeFilters).length;

  if (activeFilters.category === undefined) {
    return {
      browsingCategory: false,
      category: null,
      kind: activeFilters.kind ?? null,
      activeTask: activeFilters.task ?? null,
      activeResultCount,
      options: [],
    };
  }

  const totals = new Map<string, MutableOriginCounts>();
  const values = new Map<string, string>();
  for (const entry of snapshot) {
    const matchesScope =
      entry.category?.value === activeFilters.category &&
      (activeFilters.kind === undefined ||
        entry.kind.value === activeFilters.kind);
    const categoryOrigin = entry.category?.origin;
    const tasks = entry.tasks;
    const taskOrigin = tasks?.origin;
    const seenTasks = new Set<string>();
    for (const task of tasks?.value ?? []) {
      const value = taskText(task);
      const key = value.toLowerCase();
      const previousValue = values.get(key);
      if (previousValue === undefined || value < previousValue) {
        values.set(key, value);
      }
      if (!matchesScope) continue;
      if (seenTasks.has(key)) continue;
      seenTasks.add(key);
      let counts = totals.get(key);
      if (counts === undefined) {
        counts = emptyOriginCounts();
        totals.set(key, counts);
      }
      if (categoryOrigin === "stated" && taskOrigin === "stated") {
        counts.statedCategoryStatedTask += 1;
      } else if (categoryOrigin === "stated" && taskOrigin === "worked-out") {
        counts.statedCategoryInferredTask += 1;
      } else if (categoryOrigin === "worked-out" && taskOrigin === "stated") {
        counts.inferredCategoryStatedTask += 1;
      } else if (
        categoryOrigin === "worked-out" &&
        taskOrigin === "worked-out"
      ) {
        counts.inferredCategoryInferredTask += 1;
      }
    }
  }

  const options = [...values.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => {
      const breakdown = totals.get(key) ?? emptyOriginCounts();
      const statedTaskCount =
        breakdown.statedCategoryStatedTask +
        breakdown.inferredCategoryStatedTask;
      const inferredTaskCount =
        breakdown.statedCategoryInferredTask +
        breakdown.inferredCategoryInferredTask;
      return {
        value,
        selected:
          activeFilters.task !== undefined &&
          value.toLowerCase() === activeFilters.task.toLowerCase(),
        total: statedTaskCount + inferredTaskCount,
        statedTaskCount,
        inferredTaskCount,
        status:
          statedTaskCount > 0
            ? ("stated" as const)
            : ("inferred-only" as const),
        breakdown,
      };
    })
    .filter((option) => option.total > 0);

  return {
    browsingCategory: true,
    category: activeFilters.category,
    kind: activeFilters.kind ?? null,
    activeTask: activeFilters.task ?? null,
    activeResultCount,
    options,
  };
}

function annotateTaskSelect(
  node: ViewNode,
  byValue: ReadonlyMap<string, CategoryTaskOptionProvenance>,
): ViewNode {
  if (typeof node === "string") return node;
  if (node.tag === "select" && node.attrs.name === "task") {
    return {
      ...node,
      children: node.children.map((child) => {
        if (typeof child === "string" || child.tag !== "option") return child;
        const value = child.attrs.value;
        if (typeof value !== "string" || value === "") return child;
        const provenance = byValue.get(value);
        const label =
          provenance === undefined
            ? `${value} — 0 entries`
            : formatOptionSummary(provenance);
        return {
          ...child,
          children: [label],
        };
      }),
    };
  }
  return {
    ...node,
    children: node.children.map((child) => annotateTaskSelect(child, byValue)),
  };
}

function provenanceSection(
  summary: CategoryTaskProvenanceSummary,
): ViewNode | null {
  if (!summary.browsingCategory || summary.category === null) {
    return null;
  }

  const heading = el(
    "h2",
    { id: "category-task-provenance-heading" },
    `Task label origins in ${summary.category}`,
  );
  const scope =
    summary.kind === null
      ? "Counts reflect the supplied entries for the active category and count each matching entry once per task option."
      : `Counts reflect the supplied entries for the active category and type (${summary.kind}), and count each matching entry once per task option.`;

  if (summary.options.length === 0) {
    return el(
      "section",
      {
        id: "category-task-provenance",
        "aria-labelledby": "category-task-provenance-heading",
      },
      heading,
      el("p", {}, scope),
      el("p", {}, "No task options match the active category and filters."),
    );
  }

  const items = summary.options.map((option) =>
    el(
      "li",
      {},
      `${option.value}${option.selected ? " (selected)" : ""}: `,
      `${countLabel(option.total)}; ${statusDescription(option.status)}. `,
      `Joint origin breakdown — ${formatBreakdownText(option.breakdown)}.`,
    ),
  );

  return el(
    "section",
    {
      id: "category-task-provenance",
      "aria-labelledby": "category-task-provenance-heading",
    },
    heading,
    el("p", {}, scope),
    el("ul", {}, ...items),
  );
}

/**
 * Render the existing index filter view enriched with accessible text-only
 * category task provenance labels and joint origin counts when browsing a
 * category. Submitted option values, selected state, announcement text, and
 * empty-result recovery are preserved unchanged.
 */
export function categoryTaskProvenanceView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): PickerView {
  const snapshot = entries.slice();
  const activeFilters = copyFilters(filters);
  const baseView = indexFilterView(snapshot, activeFilters);
  const summary = buildCategoryTaskProvenance(snapshot, activeFilters);

  if (!summary.browsingCategory) {
    return baseView;
  }

  const byValue = new Map(summary.options.map((item) => [item.value, item]));
  const body = baseView.body.map((node) => annotateTaskSelect(node, byValue));
  const section = provenanceSection(summary);
  if (section !== null) {
    const insertAt = Math.min(2, body.length);
    body.splice(insertAt, 0, section);
  }

  return {
    title: baseView.title,
    body,
    announcement: baseView.announcement,
  };
}
