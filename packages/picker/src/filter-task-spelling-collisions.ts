import type { FieldOrigin, IndexEntry } from "../../core/src/index-entry.ts";
import { taskText } from "../../core/src/index-entry.ts";
import { applyIndexFilters, type IndexFilters } from "./index-filters.ts";

export type TaskFilterExample = {
  readonly id: string;
  readonly name: string;
  readonly kind: IndexEntry["kind"]["value"];
  readonly taskOrigin: FieldOrigin;
};

export type TaskFilterChoice = {
  /** Exact value submitted to the existing task filter. */
  readonly value: string;
  /** Labels equivalent under applyIndexFilters' case-insensitive semantics. */
  readonly labels: readonly string[];
  readonly count: number;
  readonly resultIds: readonly string[];
  readonly examples: readonly TaskFilterExample[];
  /** Ready to use as an accessible option description. */
  readonly description: string;
  /** True when a visually similar label selects a different result set. */
  readonly ambiguous: boolean;
};

function visualSpelling(value: string): string {
  return value.normalize("NFC").replace(/\s+/gu, " ").trim().toLowerCase();
}

function originText(origin: FieldOrigin): string {
  return origin === "worked-out"
    ? "inferred task"
    : "task stated by the source";
}

function describe(
  count: number,
  examples: readonly TaskFilterExample[],
): string {
  const exampleText =
    examples.length === 0
      ? "no matching results"
      : examples
          .map(
            (example) =>
              `${example.name} (${example.kind}; ${originText(example.taskOrigin)})`,
          )
          .join(", ");
  return `${count} ${count === 1 ? "result" : "results"}; examples: ${exampleText}`;
}

/**
 * Build task options from the actual filtered rows. Active category and kind
 * filters are retained, and each call uses only the supplied current snapshot.
 */
export function describeTaskFilterChoices(
  entries: readonly IndexEntry[],
  filters: IndexFilters = {},
): TaskFilterChoice[] {
  const snapshot = entries.slice();
  const labels = [
    ...new Set(
      snapshot.flatMap((entry) => entry.tasks?.value.map(taskText) ?? []),
    ),
  ];
  const groups = new Map<string, string[]>();
  for (const label of labels) {
    const key = label.toLowerCase();
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [label]);
    else group.push(label);
  }

  const choices = [...groups.values()].map((equivalentLabels) => {
    const selectedValue =
      filters.task !== undefined &&
      equivalentLabels.some(
        (label) => label.toLowerCase() === filters.task!.toLowerCase(),
      )
        ? filters.task
        : equivalentLabels[0]!;
    const matchingFilters = { ...filters, task: selectedValue };
    const matches = applyIndexFilters(snapshot, matchingFilters);
    const examples = matches.slice(0, 3).map((entry) => ({
      id: entry.id,
      name: entry.name,
      kind: entry.kind.value,
      taskOrigin: entry.tasks!.origin,
    }));
    return {
      value: selectedValue,
      labels: equivalentLabels,
      count: matches.length,
      resultIds: matches.map((entry) => entry.id),
      examples,
      description: describe(matches.length, examples),
      ambiguous: false as boolean,
    };
  });

  for (let left = 0; left < choices.length; left++) {
    for (let right = left + 1; right < choices.length; right++) {
      if (
        visualSpelling(choices[left]!.value) !==
        visualSpelling(choices[right]!.value)
      ) {
        continue;
      }
      const leftIds = choices[left]!.resultIds;
      const rightIds = choices[right]!.resultIds;
      if (
        leftIds.length !== rightIds.length ||
        leftIds.some((id, index) => id !== rightIds[index])
      ) {
        choices[left] = { ...choices[left]!, ambiguous: true };
        choices[right] = { ...choices[right]!, ambiguous: true };
      }
    }
  }

  return choices;
}
