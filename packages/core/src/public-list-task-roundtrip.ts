// Diagnoses task fidelity across the generated public list and its search
// entry conversion. This is offline and does not alter publication or ranking.

import { buildBeltList, type BeltListEntry } from "./belt-list.ts";
import type { Belt } from "./belt-reader.ts";
import type { IndexEntry } from "./index-entry.ts";
import { parsePublicBeltList } from "./public-list-search-entries.ts";

export type PublicListTaskRoundtripDiagnostic =
  | { kind: "file-rejected"; file: string; messages: string[] }
  | {
      kind: "task-not-converted";
      file: string;
      belt: string;
      taskIndex: number;
      task: string;
      retainedAs: "source-tag";
    }
  | {
      kind: "task-collapsed";
      file: string;
      belt: string;
      taskIndex: number;
      task: string;
      firstTaskIndex: number;
      converted: string;
    }
  | {
      kind: "task-wording-changed";
      file: string;
      belt: string;
      taskIndex: number;
      task: string;
      converted: string;
    }
  | { kind: "list-rejected"; messages: string[] };

export type PublicListTaskRoundtripResult = {
  entries: IndexEntry[];
  diagnostics: PublicListTaskRoundtripDiagnostic[];
};

type BeltFile = { name: string; text: string };

function singleTaskEntry(entry: BeltListEntry, task: string): IndexEntry {
  const belt: Belt = { ...entry.belt, tasks: [task] };
  const text = JSON.stringify({
    list_version: 1,
    belts: [{ ...entry, belt }],
  });
  const converted = parsePublicBeltList(text)[0];
  if (converted === undefined) {
    throw new TypeError(`Public belt conversion omitted ${entry.file}`);
  }
  return converted;
}

/**
 * Runs belt files through the real public list builder and search entry
 * converter, reporting rejected files separately from task conversion loss.
 * Task positions are one-based and follow each belt's original task order.
 */
export function diagnosePublicListTaskRoundtrip(
  files: readonly BeltFile[],
): PublicListTaskRoundtripResult {
  const accepted: BeltFile[] = [];
  const diagnostics: PublicListTaskRoundtripDiagnostic[] = [];

  for (const file of files) {
    const built = buildBeltList([file]);
    if (!built.ok) {
      diagnostics.push({
        kind: "file-rejected",
        file: `belts/${file.name}`,
        messages: built.problems.map((problem) => problem.message),
      });
    } else {
      accepted.push(file);
    }
  }

  const built = buildBeltList(accepted);
  if (!built.ok) {
    diagnostics.push({
      kind: "list-rejected",
      messages: built.problems.map(
        (problem) => `${problem.file}: ${problem.message}`,
      ),
    });
    return { entries: [], diagnostics };
  }

  const entries = parsePublicBeltList(built.text);

  for (const entry of built.list.belts) {
    const belt = entry.belt;
    const tasks = belt.tasks ?? [];
    const firstPositionByConverted = new Map<string, number>();

    for (let index = 0; index < tasks.length; index++) {
      const task = tasks[index]!;
      const convertedEntry = singleTaskEntry(entry, task);
      const convertedTask = convertedEntry.tasks?.value[0];
      if (convertedTask === undefined) {
        if (convertedEntry.sourceTags?.includes(task)) {
          diagnostics.push({
            kind: "task-not-converted",
            file: entry.file,
            belt: belt.name,
            taskIndex: index + 1,
            task,
            retainedAs: "source-tag",
          });
        }
        continue;
      }

      const converted = `${convertedTask.verb} ${convertedTask.object}`;
      const firstPosition = firstPositionByConverted.get(converted);
      if (firstPosition !== undefined) {
        diagnostics.push({
          kind: "task-collapsed",
          file: entry.file,
          belt: belt.name,
          taskIndex: index + 1,
          task,
          firstTaskIndex: firstPosition,
          converted,
        });
      } else {
        firstPositionByConverted.set(converted, index + 1);
      }

      if (converted !== task) {
        diagnostics.push({
          kind: "task-wording-changed",
          file: entry.file,
          belt: belt.name,
          taskIndex: index + 1,
          task,
          converted,
        });
      }
    }
  }

  return { entries, diagnostics };
}
