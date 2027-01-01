import type { IndexEntry, Task } from "./index-entry.ts";
import type { FieldMatch, IndexSearchResult } from "./index-search.ts";
import { indexFieldValueMatchesWord } from "./index-search.ts";

export type QueryConversionDirectionEvidence = {
  id: string;
  nameWords: string[];
  descriptionWords: string[];
  tasks?: { origin: "stated" | "worked-out"; value: Task[] };
};

function distinctWords(
  matches: readonly FieldMatch[],
  field: FieldMatch["field"],
): string[] {
  return [
    ...new Set(
      matches
        .filter((match) => match.field === field)
        .map((match) => match.word),
    ),
  ];
}

/** Keeps task direction wording tied to task matches on the same search result. */
export function queryConversionDirectionEvidence(
  snapshot: readonly IndexEntry[],
  result: IndexSearchResult,
): QueryConversionDirectionEvidence[] {
  const entries = new Map(snapshot.map((entry) => [entry.id, entry]));
  return result.hits.map((hit) => {
    const entry = entries.get(hit.id);
    if (entry === undefined) {
      throw new TypeError(`search hit ${hit.id} is missing from snapshot`);
    }

    const taskWords = distinctWords(hit.matched, "task");
    const tasks = entry.tasks;
    const matchingTasks =
      tasks === undefined || taskWords.length === 0
        ? undefined
        : tasks.value.filter((task) =>
            taskWords.some((word) =>
              indexFieldValueMatchesWord(`${task.verb} ${task.object}`, word),
            ),
          );

    return {
      id: hit.id,
      nameWords: distinctWords(hit.matched, "name"),
      descriptionWords: distinctWords(hit.matched, "description"),
      ...(tasks === undefined ||
      matchingTasks === undefined ||
      matchingTasks.length === 0
        ? {}
        : {
            tasks: {
              origin: tasks.origin,
              value: matchingTasks.map((task) => ({ ...task })),
            },
          }),
    };
  });
}
