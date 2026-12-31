import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type InferenceTaskDirectionSide = {
  entry: IndexEntry;
  expected?: Task;
};

export type InferenceTaskDirectionPair = {
  pairId: string;
  left: InferenceTaskDirectionSide;
  right: InferenceTaskDirectionSide;
};

export type InferenceTaskDirectionOutcome = {
  pairId: string;
  id: string;
  side: "left" | "right";
  status:
    | "correct"
    | "reversed"
    | "other"
    | "abstention"
    | "source-stated"
    | "missing-label";
  expected?: Task;
  reverseExpected?: Task;
  predicted?: Task[];
};

export type InferenceTaskDirectionReport = {
  outcomes: InferenceTaskDirectionOutcome[];
  totals: {
    correct: number;
    reversed: number;
    other: number;
    abstention: number;
    sourceStated: number;
    missingLabel: number;
  };
  pairs: {
    total: number;
    comparable: number;
    collapsed: number;
    samePredictionRate: number | null;
    collapsedPairIds: string[];
  };
  basis: "caller-supplied-pairs-and-labels-only";
};

function taskKey(task: Task): string {
  return JSON.stringify([
    task.verb.trim().toLowerCase(),
    task.object.trim().replace(/\s+/gu, " ").toLowerCase(),
  ]);
}

function inferredTasks(entry: IndexEntry): Task[] | undefined {
  const input: IndexEntry = { ...entry };
  delete input.tasks;
  return inferFields(input).tasks?.value;
}

/**
 * Compare each inferred task with explicit direction labels. Source-stated
 * tasks are reported separately, and pair collapse counts equal non-empty
 * predictions only when both sides have labels and neither task was stated.
 * This measures only the supplied pairs; it does not modify inference rules.
 */
export function reviewInferenceTaskDirection(
  pairs: readonly InferenceTaskDirectionPair[],
): InferenceTaskDirectionReport {
  const outcomes: InferenceTaskDirectionOutcome[] = [];
  const totals = {
    correct: 0,
    reversed: 0,
    other: 0,
    abstention: 0,
    sourceStated: 0,
    missingLabel: 0,
  };
  let comparable = 0;
  let collapsed = 0;
  const collapsedPairIds: string[] = [];

  for (const pair of pairs) {
    const sides = [pair.left, pair.right] as const;
    const rows = sides.map((side, index): InferenceTaskDirectionOutcome => {
      const labelSide = index === 0 ? pair.right : pair.left;
      const base = {
        pairId: pair.pairId,
        id: side.entry.id,
        side: index === 0 ? ("left" as const) : ("right" as const),
        ...(side.expected === undefined ? {} : { expected: side.expected }),
        ...(labelSide.expected === undefined
          ? {}
          : { reverseExpected: labelSide.expected }),
      };
      let status: InferenceTaskDirectionOutcome["status"];
      let predicted: Task[] | undefined;
      if (side.expected === undefined) {
        status = "missing-label";
      } else if (side.entry.tasks?.origin === "stated") {
        status = "source-stated";
      } else {
        predicted = inferredTasks(side.entry);
        if (predicted === undefined || predicted.length === 0) {
          status = "abstention";
        } else if (
          predicted.some((task) => taskKey(task) === taskKey(side.expected!))
        ) {
          status = "correct";
        } else if (
          labelSide.expected !== undefined &&
          predicted.some(
            (task) => taskKey(task) === taskKey(labelSide.expected!),
          )
        ) {
          status = "reversed";
        } else {
          status = "other";
        }
      }
      totals[
        status === "source-stated"
          ? "sourceStated"
          : status === "missing-label"
            ? "missingLabel"
            : status
      ]++;
      return {
        ...base,
        status,
        ...(predicted === undefined ? {} : { predicted }),
      };
    });
    outcomes.push(...rows);

    if (
      rows.every(
        (row) => row.expected !== undefined && row.status !== "source-stated",
      )
    ) {
      comparable++;
      const leftPrediction = rows[0]!.predicted;
      const rightPrediction = rows[1]!.predicted;
      if (
        leftPrediction !== undefined &&
        rightPrediction !== undefined &&
        JSON.stringify(leftPrediction.map(taskKey).sort()) ===
          JSON.stringify(rightPrediction.map(taskKey).sort())
      ) {
        collapsed++;
        collapsedPairIds.push(pair.pairId);
      }
    }
  }

  return {
    outcomes,
    totals,
    pairs: {
      total: pairs.length,
      comparable,
      collapsed,
      samePredictionRate: comparable === 0 ? null : collapsed / comparable,
      collapsedPairIds,
    },
    basis: "caller-supplied-pairs-and-labels-only",
  };
}
