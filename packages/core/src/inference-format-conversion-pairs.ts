import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type FormatConversionPair = {
  id: string;
  expected?: Task;
  reversed?: Task;
  first: IndexEntry;
  second: IndexEntry;
};

export type FormatConversionListingResult = {
  outcome: "expected" | "reversed" | "both-directions" | "neither" | "stated";
  tasks: Task[];
  hasExpected: boolean;
  hasReversed: boolean;
  statedPreserved: boolean;
};

export type FormatConversionPairResult = {
  id: string;
  outcome:
    | "both-directions"
    | "neither-direction"
    | "same-one-way-task"
    | "different-one-way-tasks"
    | "mixed"
    | "unlabelled"
    | "excluded-stated";
  first: FormatConversionListingResult;
  second: FormatConversionListingResult;
  statedPreserved: boolean;
};

export type FormatConversionPairsReport = {
  validationBasis: "supplied-fixtures-only";
  realAccuracyClaimed: false;
  counts: {
    pairs: number;
    eligiblePairs: number;
    bothDirections: number;
    neitherDirection: number;
    sameOneWayTask: number;
    differentOneWayTasks: number;
    mixed: number;
    unlabelled: number;
    statedExcluded: number;
    statedPreserved: number;
  };
  bothDirectionsPairIds: string[];
  neitherDirectionPairIds: string[];
  sameOneWayTaskPairIds: string[];
  statedPairIds: string[];
  pairs: FormatConversionPairResult[];
};

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function sameTask(left: Task, right: Task): boolean {
  return (
    normalized(left.verb) === normalized(right.verb) &&
    normalized(left.object) === normalized(right.object)
  );
}

function sameTaskList(left: readonly Task[], right: readonly Task[]): boolean {
  return (
    left.length === right.length &&
    left.every((task, index) => {
      const other = right[index];
      return (
        other !== undefined &&
        task.verb === other.verb &&
        task.object === other.object
      );
    })
  );
}

function validateTask(task: Task, label: string, id: string): void {
  if (
    !task ||
    typeof task.verb !== "string" ||
    !task.verb.trim() ||
    typeof task.object !== "string" ||
    !task.object.trim()
  ) {
    throw new TypeError(`${label} must have a verb and object for ${id}`);
  }
}

function validatePair(pair: FormatConversionPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || !pair.id.trim()) {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  if ((pair.expected === undefined) !== (pair.reversed === undefined)) {
    throw new TypeError(
      `expected and reversed tasks must be supplied together for ${pair.id}`,
    );
  }
  if (pair.expected && pair.reversed) {
    validateTask(pair.expected, "expected", pair.id);
    validateTask(pair.reversed, "reversed", pair.id);
    if (sameTask(pair.expected, pair.reversed)) {
      throw new TypeError(
        `expected and reversed tasks must differ for ${pair.id}`,
      );
    }
  }
  for (const [label, entry] of [
    ["first", pair.first],
    ["second", pair.second],
  ] as const) {
    if (!entry || entry.id !== pair.id) {
      throw new TypeError(`${label} entry id mismatch for ${pair.id}`);
    }
  }
}

function evaluateListing(
  entry: IndexEntry,
  expected: Task | undefined,
  reversed: Task | undefined,
): FormatConversionListingResult {
  const inferred = inferFields(structuredClone(entry));
  const tasks = inferred.tasks?.value ?? [];
  const hasExpected =
    expected !== undefined && tasks.some((task) => sameTask(task, expected));
  const hasReversed =
    reversed !== undefined && tasks.some((task) => sameTask(task, reversed));
  const statedTasks =
    entry.tasks?.origin === "stated" ? entry.tasks.value : undefined;
  const stated = statedTasks !== undefined;
  const statedPreserved =
    !stated ||
    (inferred.tasks?.origin === "stated" &&
      sameTaskList(inferred.tasks.value, statedTasks));
  let outcome: FormatConversionListingResult["outcome"];
  if (stated) outcome = "stated";
  else if (hasExpected && hasReversed) outcome = "both-directions";
  else if (hasExpected) outcome = "expected";
  else if (hasReversed) outcome = "reversed";
  else outcome = "neither";
  return { outcome, tasks, hasExpected, hasReversed, statedPreserved };
}

/** Evaluates supplied hand-labelled fixtures without changing inference rules. */
export function measureFormatConversionPairs(
  pairs: readonly FormatConversionPair[],
): FormatConversionPairsReport {
  const counts: FormatConversionPairsReport["counts"] = {
    pairs: pairs.length,
    eligiblePairs: 0,
    bothDirections: 0,
    neitherDirection: 0,
    sameOneWayTask: 0,
    differentOneWayTasks: 0,
    mixed: 0,
    unlabelled: 0,
    statedExcluded: 0,
    statedPreserved: 0,
  };
  const details: FormatConversionPairResult[] = [];
  const bothDirectionsPairIds: string[] = [];
  const neitherDirectionPairIds: string[] = [];
  const sameOneWayTaskPairIds: string[] = [];
  const statedPairIds: string[] = [];
  const seen = new Set<string>();

  for (const pair of pairs) {
    validatePair(pair, seen);
    const first = evaluateListing(pair.first, pair.expected, pair.reversed);
    const second = evaluateListing(pair.second, pair.expected, pair.reversed);
    const statedPreserved = first.statedPreserved && second.statedPreserved;
    let outcome: FormatConversionPairResult["outcome"];
    if (first.outcome === "stated" || second.outcome === "stated") {
      outcome = "excluded-stated";
      counts.statedExcluded++;
      if (statedPreserved) counts.statedPreserved++;
      statedPairIds.push(pair.id);
    } else if (!pair.expected || !pair.reversed) {
      outcome = "unlabelled";
      counts.unlabelled++;
    } else {
      counts.eligiblePairs++;
      const anyExpected = first.hasExpected || second.hasExpected;
      const anyReversed = first.hasReversed || second.hasReversed;
      const bothOnListing =
        first.outcome === "both-directions" ||
        second.outcome === "both-directions";
      if (bothOnListing || (anyExpected && anyReversed)) {
        outcome = "both-directions";
        counts.bothDirections++;
        bothDirectionsPairIds.push(pair.id);
      } else if (!anyExpected && !anyReversed) {
        outcome = "neither-direction";
        counts.neitherDirection++;
        neitherDirectionPairIds.push(pair.id);
      } else if (
        first.outcome === second.outcome &&
        (first.outcome === "expected" || first.outcome === "reversed")
      ) {
        outcome = "same-one-way-task";
        counts.sameOneWayTask++;
        sameOneWayTaskPairIds.push(pair.id);
      } else if (
        (first.outcome === "expected" && second.outcome === "reversed") ||
        (first.outcome === "reversed" && second.outcome === "expected")
      ) {
        outcome = "different-one-way-tasks";
        counts.differentOneWayTasks++;
      } else {
        outcome = "mixed";
        counts.mixed++;
      }
    }
    details.push({ id: pair.id, outcome, first, second, statedPreserved });
  }

  return {
    validationBasis: "supplied-fixtures-only",
    realAccuracyClaimed: false,
    counts,
    bothDirectionsPairIds,
    neitherDirectionPairIds,
    sameOneWayTaskPairIds,
    statedPairIds,
    pairs: details,
  };
}
