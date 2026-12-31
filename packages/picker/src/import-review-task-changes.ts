import type { ImportResult } from "../../core/src/import-preview.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type TextChange = Readonly<
  | { status: "absent"; previous: null; current: null }
  | { status: "added"; previous: null; current: string }
  | { status: "removed"; previous: string; current: null }
  | { status: "unchanged" | "changed"; previous: string; current: string }
>;

type TaskChanges = {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly previousCount: number | null;
  readonly currentCount: number | null;
  readonly reordered: boolean;
};

export type ImportReviewTaskChanges =
  | {
      readonly status: "unavailable";
      readonly readOnly: true;
      readonly message: string;
    }
  | {
      readonly status: "compared";
      readonly readOnly: true;
      readonly beltName: string;
      readonly previousVersion: string;
      readonly currentVersion: string;
      readonly tasks: TaskChanges;
      readonly category: TextChange;
      readonly description: TextChange;
    };

function compareText(previous?: string, current?: string): TextChange {
  if (previous === undefined) {
    return current === undefined
      ? { status: "absent", previous: null, current: null }
      : { status: "added", previous: null, current };
  }
  if (current === undefined)
    return { status: "removed", previous, current: null };
  return {
    status: previous === current ? "unchanged" : "changed",
    previous,
    current,
  };
}

function compareTasks(
  previous?: readonly string[],
  current?: readonly string[],
): TaskChanges {
  // Task labels are distinct in the belt format. Keep each side's source order.
  const before = new Set(previous);
  const after = new Set(current);
  const oldLabels = [...before];
  const newLabels = [...after];
  const added = newLabels.filter((task) => !before.has(task));
  const removed = oldLabels.filter((task) => !after.has(task));
  return {
    added,
    removed,
    previousCount: previous === undefined ? null : before.size,
    currentCount: current === undefined ? null : after.size,
    reordered:
      !added.length &&
      !removed.length &&
      newLabels.some((task, i) => task !== oldLabels[i]),
  };
}

/** Compare the original belt wording independently of item revisions and preview summaries. */
export function compareImportReviewTaskChanges(
  previous: ImportResult,
  current: ImportResult,
): ImportReviewTaskChanges {
  if (previous.status !== "preview" || current.status !== "preview") {
    return {
      status: "unavailable",
      readOnly: true,
      message: "This comparison needs two successful previews.",
    };
  }
  const before = previous.belt;
  const after = current.belt;
  if (before.name !== after.name) {
    return {
      status: "unavailable",
      readOnly: true,
      message:
        "These previews have different belt names. Review them separately.",
    };
  }
  return {
    status: "compared",
    readOnly: true,
    beltName: before.name,
    previousVersion: before.version,
    currentVersion: after.version,
    tasks: compareTasks(before.tasks, after.tasks),
    category: compareText(before.category, after.category),
    description: compareText(before.description, after.description),
  };
}

// Escape literal backslashes first so they stay distinct from control and direction escapes.
function wording(value: string): ViewNode {
  const text = value
    .replaceAll("\\", "\\\\")
    .replace(
      /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/gu,
      (c) =>
        c === "\n" ? c : "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  return el("pre", {}, el("span", {}, text));
}

function textDetails(label: string, change: TextChange): ViewNode[] {
  const { status, previous, current } = change;
  if (status === "absent") {
    return [
      el("h2", {}, label),
      el("p", {}, `Neither preview provides a ${label.toLowerCase()}.`),
    ];
  }
  const heading = el("h2", {}, `${label} ${status}`);
  if (status === "changed") {
    return [
      heading,
      el(
        "dl",
        {},
        el("dt", {}, "Previous"),
        el("dd", {}, wording(previous)),
        el("dt", {}, "Current"),
        el("dd", {}, wording(current)),
      ),
    ];
  }
  return [heading, wording(status === "removed" ? previous : current)];
}

function taskSummary(tasks: TaskChanges): string {
  const { previousCount, currentCount, added, removed, reordered } = tasks;
  if (previousCount === null && currentCount === null)
    return "Neither preview lists tasks.";
  if (currentCount === null) return "The task list was removed.";
  if (previousCount === null) {
    return currentCount === 0
      ? "The current preview adds an empty task list."
      : "The previous preview omitted the task list.";
  }
  if (currentCount === 0 && previousCount === 0)
    return "Both previews have an empty task list.";
  if (reordered) return "The same tasks appear in a different order.";
  if (!added.length && !removed.length) return "The tasks are unchanged.";
  return `${added.length} added and ${removed.length} removed.`;
}

function taskDetails({ added, removed }: TaskChanges): ViewNode[] {
  const nodes: ViewNode[] = [];
  for (const [heading, labels] of [
    ["Added tasks", added],
    ["Removed tasks", removed],
  ] as const) {
    if (labels.length) {
      nodes.push(
        el("h3", {}, heading),
        el("ul", {}, ...labels.map((label) => el("li", {}, wording(label)))),
      );
    }
  }
  return nodes;
}

export function importReviewTaskChangesView(
  comparison: ImportReviewTaskChanges,
): PickerView {
  const title = "What the belt says it does";
  if (comparison.status === "unavailable") {
    return {
      title,
      body: [el("p", {}, comparison.message)],
      announcement: comparison.message,
    };
  }
  const {
    beltName,
    previousVersion,
    currentVersion,
    tasks,
    category,
    description,
  } = comparison;
  const summary = taskSummary(tasks);
  const versions = `${beltName} — previous version ${previousVersion}, current version ${currentVersion}.`;
  return {
    title,
    body: [
      el("p", {}, versions),
      el(
        "p",
        {},
        "Review the skills and tools separately in the current preview.",
      ),
      el("h2", {}, "Tasks"),
      el("p", {}, summary),
      ...taskDetails(tasks),
      ...textDetails("Category", category),
      ...textDetails("Description", description),
    ],
    announcement: `${versions} Tasks. ${summary} Category ${category.status}. Description ${description.status}.`,
  };
}
