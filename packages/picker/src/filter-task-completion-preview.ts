import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import type { TaskFilterExample } from "./filter-task-spelling-collisions.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import { actionForm, el, type PickerView } from "./picker-view.ts";

export type TaskCompletion = {
  readonly value: string;
  readonly count: number;
  readonly example: TaskFilterExample & { readonly kindOrigin: FieldOrigin };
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
        kindOrigin: first.kind.origin,
        taskOrigin: first.tasks.origin,
      },
    });
  }
  return choices;
}

// Reuse the same number when a same-name example appears more than once.
function exampleLabels(choices: readonly TaskCompletion[]): string[] {
  const groups = new Map<string, Map<string, number>>();
  const labels = choices.map(({ example }) => {
    const text = displayText(example.name).replaceAll("\u200B", "");
    // Keep joiners and variation selectors in visible names, but ignore them
    // when checking for blank names and matching otherwise identical names.
    const comparable = text.replace(
      /[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
      "",
    );
    // U+2800 (Braille Pattern Blank) is a symbol but displays as an empty cell.
    const visible = /[^\s\p{Cc}\p{M}\u2800]/u.test(comparable);
    const name = visible ? text : "Unnamed item";
    const key = (visible ? comparable : name)
      .normalize("NFC")
      .trim()
      .replace(/\s+/gu, " ")
      .toLowerCase();
    const group = groups.get(key) ?? new Map<string, number>();
    groups.set(key, group);
    const number = group.get(example.id) ?? group.size + 1;
    group.set(example.id, number);
    return { name, kind: example.kind, group, number };
  });
  return labels.map(({ name, kind, group, number }) => {
    const suffix = group.size > 1 ? `, item ${number}` : "";
    return `${name} (${kind}${suffix})`;
  });
}

// HTML replaces NUL and FormData replaces lone surrogates. Unicode mode
// keeps valid pairs intact. Only use the replaced text for display.
function displayText(value: string): string {
  return value.replace(/[\u0000\p{Surrogate}]/gu, "\uFFFD");
}

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "worked out by Tool Belts"
    : "stated by the source";
}

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, {
  granularity: "grapheme",
});

function completionList(choices: readonly TaskCompletion[], prefix: string) {
  const labels = exampleLabels(choices);
  let unavailable = 0;
  const items = choices.map(({ value, count, example }, index) => {
    // A generated suffix could also be the end of a real task.
    const ordinal = `Choice ${index + 1}. `;
    const details = ` — ${count} ${count === 1 ? "result" : "results"}. For example, ${labels[index]}, type ${originText(example.kindOrigin)} and task ${originText(example.taskOrigin)}.`;
    const displayed = displayText(value);
    if (displayed !== value) {
      unavailable++;
      return el(
        "li",
        {},
        ordinal,
        "Unavailable. This task contains a character that cannot be submitted exactly. ",
        displayed,
        details,
      );
    }
    // Check the full task so a combining mark cannot move onto the ellipsis.
    const shorten =
      prefix.length > 40 &&
      value.startsWith(prefix) &&
      value.length > prefix.length &&
      GRAPHEME_SEGMENTER.segment(value).containing(prefix.length)?.index ===
        prefix.length;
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
  // Passing one argument per choice to el can exceed the engine's argument limit.
  return { list: { tag: "ul", attrs: {}, children: items }, unavailable };
}

export function taskCompletionPreviewView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
  prefix = "",
): PickerView {
  const choices = buildTaskCompletionPreview(entries, filters, prefix);
  const displayedPrefix = displayText(prefix);
  const heading = el(
    "h2",
    {},
    prefix ? `Tasks starting with “${displayedPrefix}”` : "Available tasks",
  );
  const title = "Choose a task";
  if (choices.length === 0) {
    const empty =
      "No matching tasks. Try a shorter prefix or change the filters.";
    return { title, body: [heading, el("p", {}, empty)], announcement: empty };
  }

  const { list, unavailable } = completionList(choices, displayedPrefix);
  const hidden: Record<string, string> = {};
  if (filters.category !== undefined) hidden.category = filters.category;
  if (filters.kind !== undefined) hidden.kind = filters.kind;
  const summary = `${choices.length} matching ${choices.length === 1 ? "task" : "tasks"}`;
  return {
    title,
    body: [
      heading,
      unavailable === choices.length
        ? list
        : actionForm("filter-index", hidden, list),
    ],
    announcement: unavailable
      ? `${summary}, ${unavailable} unavailable`
      : summary,
  };
}
