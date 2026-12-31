import { taskText, type IndexEntry } from "../../core/src/index-entry.ts";
import type { TaskFilterExample } from "./filter-task-spelling-collisions.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export type TaskCompletion = {
  readonly value: string;
  readonly count: number;
  readonly example: TaskFilterExample;
};

/** The prefix narrows the choices. Choosing one replaces the active task. */
export function buildTaskCompletionPreview(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  prefix = "",
): TaskCompletion[] {
  const { category, kind, task } = filters;
  // Lowercasing a prefix can turn Σ into final ς before the next letter
  // is typed. Treat both sigmas alike only when matching prefixes.
  const start = prefix.toLowerCase().replaceAll("ς", "σ");
  const active = task?.toLowerCase();
  const groups = new Map<
    string,
    { value: string; candidates: Map<string, IndexEntry> }
  >();

  // Keep source order and avoid scanning the entire index for every completion.
  for (const entry of applyIndexFilters(entries, { category, kind })) {
    for (const item of entry.tasks?.value ?? []) {
      const phrase = taskText(item);
      const key = phrase.toLowerCase();
      if (!key.replaceAll("ς", "σ").startsWith(start)) continue;
      let group = groups.get(key);
      if (!group) {
        group = {
          value: task !== undefined && active === key ? task : phrase,
          candidates: new Map(),
        };
        groups.set(key, group);
      }
      if (!group.candidates.has(entry.id))
        group.candidates.set(entry.id, entry);
    }
  }

  const choices: TaskCompletion[] = [];
  for (const { value, candidates } of groups.values()) {
    const matches = applyIndexFilters([...candidates.values()], {
      task: value,
    });
    const first = matches[0];
    if (!first?.tasks) continue;
    choices.push({
      value,
      count: matches.length,
      example: {
        id: first.id,
        name: first.name,
        kind: first.kind.value,
        taskOrigin: first.tasks.origin,
      },
    });
  }
  return choices;
}

// Reuse the same number when a same-name example appears more than once.
function exampleNumbers(choices: readonly TaskCompletion[]): string[] {
  const groups = new Map<string, Map<string, number>>();
  const numbers = choices.map(({ example }) => {
    const key = example.name
      .normalize("NFC")
      .trim()
      .replace(/\s+/gu, " ")
      .toLowerCase();
    const group = groups.get(key) ?? new Map<string, number>();
    groups.set(key, group);
    const number = group.get(example.id) ?? group.size + 1;
    group.set(example.id, number);
    return { group, number };
  });
  return numbers.map(({ group, number }) =>
    group.size > 1 ? `, item ${number}` : "",
  );
}

function completionButtons(choices: readonly TaskCompletion[], prefix: string) {
  const namesakes = exampleNumbers(choices);
  return choices.map(({ value, count, example }, index) => {
    // A generated suffix could also be the end of a real task.
    const ordinal = `Choice ${index + 1}. `;
    const origin =
      example.taskOrigin === "worked-out"
        ? "task worked out by Tool Belts"
        : "task stated by the source";
    const details = ` — ${count} ${count === 1 ? "result" : "results"}. For example, ${example.name} (${example.kind}${namesakes[index]}), ${origin}.`;
    // Only elide a long prefix already printed above the list. Keep every ending.
    const shorten =
      prefix.length > 40 &&
      value.startsWith(prefix) &&
      value.length > prefix.length;
    return el(
      "li",
      {},
      el(
        "button",
        {
          type: "submit",
          name: "task",
          value,
          ...(shorten ? { "aria-label": ordinal + value + details } : {}),
        },
        ordinal,
        shorten ? "…" + value.slice(prefix.length) : value,
        details,
      ),
    );
  });
}

export function taskCompletionPreviewView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  prefix = "",
): PickerView {
  const choices = buildTaskCompletionPreview(entries, filters, prefix);
  const hidden: Record<string, string> = {};
  if (filters.category !== undefined) hidden.category = filters.category;
  if (filters.kind !== undefined) hidden.kind = filters.kind;
  const empty =
    "No matching tasks. Try a shorter prefix or change the filters.";
  return {
    title: "Choose a task",
    body: [
      el(
        "h2",
        {},
        prefix ? `Tasks starting with “${prefix}”` : "Available tasks",
      ),
      choices.length === 0
        ? el("p", {}, empty)
        : actionForm(
            "filter-index",
            hidden,
            el("ul", {}, ...completionButtons(choices, prefix)),
          ),
    ],
    announcement:
      choices.length === 0
        ? empty
        : `${choices.length} matching ${choices.length === 1 ? "task" : "tasks"}`,
  };
}
