import {
  readBeltWithDiagnosticSelections,
  type SelectedBeltProblem,
} from "./belt-diagnostic-selection-range.ts";
import type { Belt } from "./belt-reader.ts";

export type BeltRepairRangeGroup = {
  start: number;
  end: number;
  problems: SelectedBeltProblem[];
};

export type BeltRepairRangeInterferenceResult =
  | { ok: true; belt: Belt }
  | {
      ok: false;
      groups: BeltRepairRangeGroup[];
      unlocated: SelectedBeltProblem[];
    };

export type GroupedBeltRepairProblems = {
  groups: BeltRepairRangeGroup[];
  unlocated: SelectedBeltProblem[];
};

type LocatedProblem = {
  problem: SelectedBeltProblem;
  start: number;
  end: number;
  order: number;
};

/**
 * Read one source revision and group diagnostics whose source selections
 * intersect. Offsets and problems belong to this exact text; call again after
 * editing so diagnostics are parsed and located against the new revision.
 */
export function readBeltRepairRangeInterference(
  text: string,
  mode: "local" | "portable",
): BeltRepairRangeInterferenceResult {
  const result = readBeltWithDiagnosticSelections(text, mode);
  if (result.ok) return result;

  return { ok: false, ...groupBeltRepairRangeProblems(result.problems) };
}

/** Group supplied selections with half-open interval intersection semantics. */
export function groupBeltRepairRangeProblems(
  problems: readonly SelectedBeltProblem[],
): GroupedBeltRepairProblems {
  const unlocated: SelectedBeltProblem[] = [];
  const located: LocatedProblem[] = [];
  problems.forEach((problem, order) => {
    if (!problem.selection) {
      unlocated.push({ ...problem });
      return;
    }
    located.push({
      problem: { ...problem, selection: { ...problem.selection } },
      start: problem.selection.start,
      end: problem.selection.end,
      order,
    });
  });

  located.sort(
    (left, right) =>
      left.start - right.start ||
      left.end - right.end ||
      left.order - right.order,
  );

  const groups: BeltRepairRangeGroup[] = [];
  let active: BeltRepairRangeGroup | undefined;
  for (const entry of located) {
    if (!active || entry.start >= active.end) {
      active = {
        start: entry.start,
        end: entry.end,
        problems: [entry.problem],
      };
      groups.push(active);
      continue;
    }

    active.end = Math.max(active.end, entry.end);
    active.problems.push(entry.problem);
  }

  return { groups, unlocated };
}
