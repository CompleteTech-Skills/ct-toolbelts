// Explains lost public-list tasks by checking whether their object remains
// advertised with another verb in the same surviving belt.

import { taskText, type Task } from "./index-entry.ts";
import { comparePublicBeltListTasks } from "./public-list-task-retirement.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListTaskVerbMoveFile =
  | { file: string; kind: "belt-removed" }
  | { file: string; kind: "object-dropped" }
  | { file: string; kind: "changed-task"; currentTasks: string[] };

export type PublicListTaskVerbMove = {
  task: string;
  beforeFiles: string[];
  files: PublicListTaskVerbMoveFile[];
};

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function tasksByFile(text: string): Map<string, Task[]> {
  const result = new Map<string, Task[]>();
  for (const entry of parsePublicBeltList(text)) {
    const encoded = entry.id.slice("belt:".length);
    const parsed: unknown = JSON.parse(encoded);
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      parsed[0] !== "public-list" ||
      typeof parsed[1] !== "string"
    ) {
      throw new TypeError(`Unexpected public belt entry id: ${entry.id}`);
    }
    result.set(parsed[1], entry.tasks?.value ?? []);
  }
  return result;
}

/**
 * For tasks no longer advertised anywhere, show what happened on every
 * previous belt: it disappeared, dropped the object, or changed its verb.
 * A matching object on another file is intentionally not treated as a move.
 */
export function explainPublicListTaskVerbMoves(
  previousText: string,
  currentText: string,
): PublicListTaskVerbMove[] {
  const impact = comparePublicBeltListTasks(previousText, currentText);
  const currentByFile = tasksByFile(currentText);

  return impact.lost.map(({ task, beforeFiles }) => {
    const [verb, ...objectParts] = task.split(" ");
    const object = objectParts.join(" ");
    const files = beforeFiles.map((file): PublicListTaskVerbMoveFile => {
      const currentTasks = currentByFile.get(file);
      if (currentTasks === undefined) return { file, kind: "belt-removed" };

      const alternateTasks = currentTasks
        .filter(
          (candidate) => candidate.object === object && candidate.verb !== verb,
        )
        .map(taskText)
        .sort(compareCodeUnits);
      if (alternateTasks.length > 0) {
        return { file, kind: "changed-task", currentTasks: alternateTasks };
      }
      return { file, kind: "object-dropped" };
    });
    return { task, beforeFiles, files };
  });
}
