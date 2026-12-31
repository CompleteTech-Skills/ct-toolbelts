import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";
import {
  actionForm,
  el,
  type PickerView,
  type ViewElement,
} from "./picker-view.ts";

type TaskOrigins = {
  /** Unique matching entries whose tasks field is stated by the source. */
  readonly stated: number;
  /** Unique matching entries whose tasks field is worked out by Tool Belts. */
  readonly workedOut: number;
  /** Combined origin across matching entries. */
  readonly labelOrigin: FieldOrigin | "mixed";
};

export type TaskCooccurrenceOption = TaskOrigins & {
  /** First encountered spelling of the task label. */
  readonly task: string;
  /** Lower-case canonical key used for case-insensitive matching. */
  readonly key: string;
  /** Exact preview filters. Only tasks preserved by HTML forms can be submitted. */
  readonly filters: IndexFilters;
  /** Unique entries matching the proposed replacement filters. */
  readonly total: number;
  /** Unique current matching entries that remain visible. */
  readonly remaining: number;
  /** Unique additional entries that become visible. */
  readonly additional: number;
  /** Sorted unique entry IDs matching the proposed replacement filters. */
  readonly matchedIds: readonly string[];
  /** Sorted unique entry IDs retained from the current matching set. */
  readonly remainingIds: readonly string[];
  /** Sorted unique entry IDs newly added by switching to this task. */
  readonly additionalIds: readonly string[];
  /** Unique current matching entries carrying this task with stated origin. */
  readonly currentStated: number;
  /** Unique current matching entries carrying this task with worked-out origin. */
  readonly currentWorkedOut: number;
  /** True when at least one matching entry has worked-out tasks. */
  readonly hasWorkedOutLabel: boolean;
};

export type BrowseTaskCooccurrence = {
  /** Unchanged copy of the active filters used for the current set. */
  readonly activeFilters: IndexFilters;
  /** True when category browsing is active. */
  readonly hasCategory: boolean;
  /** True when filters.task is set but matches no entry in the snapshot. */
  readonly activeTaskMissing: boolean;
  /** Origins of the active task, only when it has current matches. */
  readonly activeOrigins: TaskOrigins | undefined;
  /** Unique entry count for the current matching set. */
  readonly currentTotal: number;
  /** Sorted unique entry IDs for the current matching set. */
  readonly currentIds: readonly string[];
  /** Other tasks attached to current matching entries. */
  readonly options: readonly TaskCooccurrenceOption[];
};

function copyFilters(filters: IndexFilters): IndexFilters {
  const copy: IndexFilters = {};
  if (filters.task !== undefined) copy.task = filters.task;
  if (filters.category !== undefined) copy.category = filters.category;
  if (filters.kind !== undefined) copy.kind = filters.kind;
  return copy;
}

function baseScopeFilters(filters: IndexFilters): IndexFilters {
  const scope: IndexFilters = {};
  if (filters.category !== undefined) scope.category = filters.category;
  if (filters.kind !== undefined) scope.kind = filters.kind;
  return scope;
}

function hiddenFilterValues(filters: IndexFilters): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (filters.category !== undefined) hidden.category = filters.category;
  if (filters.kind !== undefined) hidden.kind = filters.kind;
  if (filters.task !== undefined) hidden.task = filters.task;
  return hidden;
}

function countByIdAndOrigin(entries: readonly IndexEntry[]): {
  ids: Set<string>;
  origins: TaskOrigins;
} {
  const ids = new Set<string>();
  let stated = 0;
  let workedOut = 0;
  for (const entry of entries) {
    if (ids.has(entry.id)) continue;
    ids.add(entry.id);
    if (entry.tasks?.origin === "worked-out") workedOut += 1;
    else if (entry.tasks?.origin === "stated") stated += 1;
  }
  return {
    ids,
    origins: {
      stated,
      workedOut,
      labelOrigin:
        stated > 0 && workedOut > 0
          ? "mixed"
          : workedOut > 0
            ? "worked-out"
            : "stated",
    },
  };
}

function entryWord(count: number): string {
  return count === 1 ? "entry" : "entries";
}

function originSummary(option: TaskOrigins): string {
  if (option.labelOrigin === "worked-out") {
    return "worked out by Tool Belts";
  }
  if (option.labelOrigin === "mixed") {
    return `mixed origins: ${option.stated} stated, ${option.workedOut} worked out by Tool Belts`;
  }
  return "stated by the source";
}

function optionButtonLabel(option: TaskCooccurrenceOption): string {
  const remainingText =
    option.remaining === 1 ? "1 stays" : `${option.remaining} stay`;
  const additionalText = `${option.additional} added`;
  const totalText = `${option.total} total`;
  return `Switch task to ${option.task} (${originSummary(option)}) — ${remainingText}, ${additionalText}, ${totalText}`;
}

// HTML replaces NUL and UTF-8/FormData replace unpaired surrogates. In
// Unicode mode a valid surrogate pair is a single code point outside this range.
const unrepresentable = /[\u0000\ud800-\udfff]/gu;

function codePointLabel(character: string): string {
  return `[U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}]`;
}

function visibleText(text: string): string {
  // Ignore invisible distinctions only for display comparisons. Remove them
  // before NFC so they cannot separate a letter from a combining mark.
  return text
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFC")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();
}

function keyboardText(label: string): string {
  return label.replace(/\s+/gu, " ").trim();
}

const labelNormalizers = [visibleText, keyboardText];

function explicitSpelling(task: string): string {
  // Escape literal brackets too, so a task cannot mimic the annotations.
  return task.replace(/ +|[^!-~]|[\[\]]/gu, (part) => {
    if (part === " ") return " [1 space] ";
    if (part.startsWith(" ")) return ` [${part.length} spaces] `;
    if (part === "\t") return " [tab] ";
    return codePointLabel(part);
  });
}

// An example or spelling can match part of another task's original label.
// Check the complete set both as displayed and as read in keyboard order,
// where U+FEFF counts as whitespace instead of disappearing.
function distinguishFinalLabels(labels: Map<string, string>): void {
  const duplicates = new Set<string>();
  for (const normalize of labelNormalizers) {
    const first = new Map<string, string>();
    for (const [key, label] of labels) {
      const text = normalize(label);
      const previous = first.get(text);
      if (previous === undefined) first.set(text, key);
      else {
        duplicates.add(previous);
        duplicates.add(key);
      }
    }
  }

  // Sort by task key for stable numbering. Unprefixed labels always start
  // with "Switch task to", so task text cannot imitate this prefix.
  [...duplicates].sort().forEach((key, index) => {
    labels.set(key, `Choice ${index + 1} — ${labels.get(key)!}`);
  });
}

function displayedTask(task: string): string {
  return task.replace(unrepresentable, codePointLabel);
}

// Compare names before origins or counts can mask a collision. Two buttons
// can use result names to distinguish themselves, but active and unavailable
// tasks have no button, so spell out both sides of those collisions.
function tasksToSpell(
  active: string | undefined,
  options: readonly TaskCooccurrenceOption[],
): Set<string> {
  const spell = new Set<string>();
  for (const normalize of labelNormalizers) {
    // One representative per name suffices because the second pass marks
    // both that representative and every other task sharing the name.
    const nonButtons = new Map<string, string>();
    for (const { task } of options) {
      const displayed = displayedTask(task);
      if (displayed !== task) nonButtons.set(normalize(displayed), task);
    }
    if (active !== undefined) {
      const displayed = displayedTask(active);
      nonButtons.set(normalize(displayed), active);
      if (displayed !== active) {
        spell.add(active);
        // Also distinguish the name produced by UTF-8 or HTML replacement.
        nonButtons.set(
          normalize(active.replace(unrepresentable, "\uFFFD")),
          active,
        );
      }
    }
    for (const { task } of options) {
      const other = nonButtons.get(normalize(displayedTask(task)));
      if (other !== undefined && other !== task) {
        spell.add(task);
        spell.add(other);
      }
    }
  }
  return spell;
}

type SwitchLabels = {
  buttons: ReadonlyMap<string, string>;
  spell: ReadonlySet<string>;
  activeSpelling: string | undefined;
};

function switchLabels(
  entries: readonly IndexEntry[],
  { activeFilters, options }: BrowseTaskCooccurrence,
): SwitchLabels {
  const active = activeFilters.task;
  const spell = tasksToSpell(active, options);
  const activeSpelling =
    active !== undefined && spell.has(active)
      ? explicitSpelling(active)
      : undefined;
  const labels = new Map<string, string>();
  const groups = new Map<string, TaskCooccurrenceOption[]>();
  for (const option of options) {
    if (option.task.search(unrepresentable) !== -1) continue;
    const label = optionButtonLabel(option);
    if (spell.has(option.task)) {
      labels.set(
        option.key,
        label + " — spelled " + explicitSpelling(option.task),
      );
      continue;
    }
    labels.set(option.key, label);
    const key = visibleText(label);
    const group = groups.get(key);
    if (group) group.push(option);
    else groups.set(key, [option]);
  }

  const names = new Map(
    entries.map(({ id, name }) => [
      id,
      name.replace(unrepresentable, codePointLabel),
    ]),
  );
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    // Skip results shared by the switches, even if they sort first.
    const counts = new Map<string, number>();
    for (const option of group) {
      for (const id of option.matchedIds) {
        const name = visibleText(names.get(id)!);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }
    for (const option of group) {
      const example = option.matchedIds
        .map((id) => names.get(id)!)
        .find((name) => counts.get(visibleText(name)) === 1);
      const detail =
        example === undefined
          ? `spelled ${explicitSpelling(option.task)}`
          : `includes ${example}`;
      labels.set(option.key, `${optionButtonLabel(option)} — ${detail}`);
    }
  }
  distinguishFinalLabels(labels);
  return { buttons: labels, spell, activeSpelling };
}

/**
 * Find other tasks attached to the current matching entries and compute how
 * each replacement task changes the visible set while preserving category and
 * kind. Uses applyIndexFilters for the current set and every candidate task,
 * and never mutates the supplied entries or filters.
 */
export function buildBrowseTaskCooccurrence(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): BrowseTaskCooccurrence {
  const activeFilters = copyFilters(filters);
  const currentMatches = applyIndexFilters(entries, activeFilters);
  const { ids: currentIdSet, origins } = countByIdAndOrigin(currentMatches);
  const currentIds = [...currentIdSet].sort();
  const activeTaskKey = activeFilters.task?.toLowerCase();
  const activeTaskMissing =
    activeFilters.task !== undefined &&
    applyIndexFilters(entries, { task: activeFilters.task }).length === 0;

  // Collect distinct co-occurring tasks from current matching entries, keeping
  // the first spelling seen for each case-insensitive key.
  const candidates = new Map<
    string,
    {
      task: string;
      seenIds: Set<string>;
      currentStated: number;
      currentWorkedOut: number;
    }
  >();

  for (const entry of currentMatches) {
    if (!entry.tasks) continue;
    const seenOnEntry = new Set<string>();
    for (const taskItem of entry.tasks.value) {
      const label = taskText(taskItem);
      const key = label.toLowerCase();
      if (key === activeTaskKey || seenOnEntry.has(key)) continue;
      seenOnEntry.add(key);

      let candidate = candidates.get(key);
      if (candidate === undefined) {
        candidate = {
          task: label,
          seenIds: new Set<string>(),
          currentStated: 0,
          currentWorkedOut: 0,
        };
        candidates.set(key, candidate);
      }
      if (!candidate.seenIds.has(entry.id)) {
        candidate.seenIds.add(entry.id);
        if (entry.tasks.origin === "worked-out") {
          candidate.currentWorkedOut += 1;
        } else {
          candidate.currentStated += 1;
        }
      }
    }
  }

  const scope = baseScopeFilters(activeFilters);
  const options: TaskCooccurrenceOption[] = [];

  for (const [key, candidate] of candidates) {
    const proposedFilters: IndexFilters = {
      ...scope,
      task: candidate.task,
    };
    const proposedMatches = applyIndexFilters(entries, proposedFilters);
    const { ids: matchedIdSet, origins: proposedOrigins } =
      countByIdAndOrigin(proposedMatches);

    const matchedIds = [...matchedIdSet].sort();
    const remainingIds = matchedIds.filter((id) => currentIdSet.has(id));
    const additionalIds = matchedIds.filter((id) => !currentIdSet.has(id));

    options.push({
      task: candidate.task,
      key,
      filters: proposedFilters,
      total: matchedIds.length,
      remaining: remainingIds.length,
      additional: additionalIds.length,
      matchedIds,
      remainingIds,
      additionalIds,
      ...proposedOrigins,
      currentStated: candidate.currentStated,
      currentWorkedOut: candidate.currentWorkedOut,
      hasWorkedOutLabel: proposedOrigins.workedOut > 0,
    });
  }

  options.sort(
    (left, right) =>
      right.remaining - left.remaining ||
      right.additional - left.additional ||
      left.task.localeCompare(right.task),
  );

  return {
    activeFilters,
    hasCategory: activeFilters.category !== undefined,
    activeTaskMissing,
    activeOrigins:
      activeTaskKey !== undefined && currentIds.length > 0
        ? origins
        : undefined,
    currentTotal: currentIds.length,
    currentIds,
    options,
  };
}

/**
 * Render an accessible section showing co-occurring replacement tasks while
 * browsing a category. Returns null when no category filter is active.
 */
export function browseTaskCooccurrenceSection(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): ViewElement | null {
  const summary = buildBrowseTaskCooccurrence(entries, filters);
  return renderSection(summary, switchLabels(entries, summary));
}

function renderSection(
  summary: BrowseTaskCooccurrence,
  { buttons, spell, activeSpelling }: SwitchLabels,
): ViewElement | null {
  if (!summary.hasCategory) return null;

  const { activeFilters } = summary;
  const scopeParts = [`category ${activeFilters.category}`];
  if (activeFilters.kind !== undefined) {
    scopeParts.push(`type ${activeFilters.kind}`);
  }
  const activeLabel =
    activeFilters.task === undefined
      ? undefined
      : `"${displayedTask(activeFilters.task)}"` +
        (activeSpelling === undefined ? "" : " spelled " + activeSpelling);
  if (activeLabel !== undefined) {
    const origin =
      summary.activeOrigins === undefined
        ? ""
        : ` (${originSummary(summary.activeOrigins)})`;
    scopeParts.push(`task ${activeLabel}${origin}`);
  }

  const content: ViewElement[] = [
    el(
      "h2",
      { id: "task-cooccurrence-heading" },
      `Other tasks in ${activeFilters.category}${activeFilters.kind ? ` (${activeFilters.kind})` : ""}`,
    ),
    el(
      "p",
      { id: "task-cooccurrence-summary" },
      `${summary.currentTotal} ${entryWord(summary.currentTotal)} match ${scopeParts.join(", ")}.`,
    ),
  ];

  if (summary.activeTaskMissing && activeLabel !== undefined) {
    content.push(
      el(
        "p",
        {},
        `The active task ${activeLabel} is no longer available after refresh. Filters are never changed without your choice.`,
      ),
      actionForm(
        "filter-index",
        hiddenFilterValues(baseScopeFilters(activeFilters)),
        el(
          "button",
          {
            type: "submit",
            id: "clear-missing-task",
            "aria-describedby": "task-cooccurrence-summary",
          },
          `Clear missing task filter (${activeLabel})`,
        ),
      ),
    );
  } else if (summary.currentTotal === 0) {
    content.push(
      el(
        "p",
        {},
        "No entries match these filters, so there are no co-occurring tasks to suggest.",
      ),
    );
  } else if (summary.options.length === 0) {
    content.push(
      el(
        "p",
        {},
        activeFilters.task !== undefined
          ? "No other tasks to switch to."
          : "No tasks are listed for the current matching entries.",
      ),
    );
  } else {
    if (buttons.size > 0) {
      content.push(
        el(
          "p",
          {},
          "Choose a task to replace only the task filter while keeping your category and type. Filters never change without your choice.",
        ),
      );
    }
    content.push(
      el(
        "ul",
        { "aria-label": "Other tasks attached to current results" },
        ...summary.options.map((option, index) => {
          const label = buttons.get(option.key);
          if (label === undefined) {
            // Keep the spelling after the fixed explanation so another
            // task name cannot imitate the entire annotated row.
            const detail = spell.has(option.task)
              ? ` Task spelled ${explicitSpelling(option.task)}.`
              : "";
            return el(
              "li",
              {},
              `${displayedTask(option.task)} (${originSummary(option)}) — unavailable because the form cannot preserve every character in this task.${detail}`,
            );
          }
          const detailId = `task-cooccurrence-detail-${index}`;
          return el(
            "li",
            {},
            actionForm(
              "filter-index",
              hiddenFilterValues(option.filters),
              el(
                "button",
                {
                  type: "submit",
                  id: `switch-task-${index}`,
                  "aria-describedby": detailId,
                },
                label,
              ),
              el(
                "p",
                { id: detailId },
                `${option.remaining} current ${entryWord(option.remaining)} remain; ${option.additional} additional ${entryWord(option.additional)} become visible (${option.total} total). Labels: ${originSummary(option)}.`,
              ),
            ),
          );
        }),
      ),
    );
  }

  return el(
    "section",
    { "aria-labelledby": "task-cooccurrence-heading" },
    ...content,
  );
}

/**
 * Render a standalone PickerView for task co-occurrence switching while
 * browsing a category.
 */
export function browseTaskCooccurrenceView(
  entries: readonly IndexEntry[],
  filters: IndexFilters,
): PickerView {
  const summary = buildBrowseTaskCooccurrence(entries, filters);
  const labels = switchLabels(entries, summary);
  const section = renderSection(summary, labels);
  if (section === null) {
    return {
      title: "Switch tasks",
      body: [
        el(
          "section",
          { "aria-labelledby": "task-cooccurrence-heading" },
          el("h2", { id: "task-cooccurrence-heading" }, "Other tasks"),
          el(
            "p",
            {},
            "Choose a category first to see other tasks attached to the current matching entries.",
          ),
        ),
      ],
      announcement: "Choose a category first",
    };
  }

  const { buttons, activeSpelling } = labels;
  const announcement = summary.activeTaskMissing
    ? `Active task no longer available; ${summary.currentTotal} matching ${entryWord(summary.currentTotal)}`
    : `${buttons.size} other ${buttons.size === 1 ? "task" : "tasks"} available for ${summary.currentTotal} matching ${entryWord(summary.currentTotal)}`;

  return {
    title: "Switch tasks",
    body: [section],
    announcement:
      activeSpelling === undefined
        ? announcement
        : `Active task spelled ${activeSpelling}. ${announcement}`,
  };
}
