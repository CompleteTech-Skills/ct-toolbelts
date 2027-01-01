// Diagnoses task fidelity across the generated public list and its search
// entry conversion. This is offline and does not alter publication or ranking.

import { buildBeltList, type BeltListEntry } from "./belt-list.ts";
import type { IndexEntry } from "./index-entry.ts";
import { checkPublicBelt } from "./public-belt-file.ts";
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

function convertEntry(entry: BeltListEntry): IndexEntry {
  const text = JSON.stringify({
    list_version: 1,
    belts: [entry],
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
      const checked = checkPublicBelt(file.name, file.text);
      if (!checked.ok) {
        diagnostics.push({
          kind: "file-rejected",
          file: `belts/${file.name}`,
          messages: checked.problems.map((problem) => problem.message),
        });
      } else {
        accepted.push(file);
      }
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

  const entries: IndexEntry[] = [];
  for (const entry of built.list.belts) {
    const belt = entry.belt;
    const tasks = belt.tasks ?? [];
    // Finish all conversions before publishing any part of this file's result.
    let parsed: IndexEntry;
    let singleTaskEntries: IndexEntry[];
    try {
      parsed = convertEntry(entry);
      singleTaskEntries = tasks.map((task) =>
        convertEntry({ ...entry, belt: { ...belt, tasks: [task] } }),
      );
    } catch (error) {
      diagnostics.push({
        kind: "file-rejected",
        file: entry.file,
        messages: [error instanceof Error ? error.message : String(error)],
      });
      continue;
    }

    entries.push(parsed);
    const expectedByConverted = new Map<string, number[]>();
    const parsedTasks = parsed.tasks?.value ?? [];
    const remainingParsed = new Map<string, number>();
    for (const task of parsedTasks) {
      const converted = `${task.verb} ${task.object}`;
      remainingParsed.set(converted, (remainingParsed.get(converted) ?? 0) + 1);
    }

    for (let index = 0; index < tasks.length; index++) {
      const task = tasks[index]!;
      const convertedEntry = singleTaskEntries[index]!;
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
      const positions = expectedByConverted.get(converted) ?? [];
      positions.push(index + 1);
      expectedByConverted.set(converted, positions);
      const remaining = remainingParsed.get(converted) ?? 0;
      if (positions.length > remaining && positions.length > 1) {
        diagnostics.push({
          kind: "task-collapsed",
          file: entry.file,
          belt: belt.name,
          taskIndex: index + 1,
          task,
          firstTaskIndex: positions[0]!,
          converted,
        });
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
