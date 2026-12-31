import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type PassiveTaskDirectionPair = {
  id: string;
  expected: Task;
  reversed: Task;
  active?: IndexEntry;
  passive?: IndexEntry;
};

export type PassiveTaskSideOutcome =
  "correct" | "reversed" | "missing" | "other" | "stated" | "missing-partner";

export type PassiveTaskSideResult = {
  outcome: PassiveTaskSideOutcome;
  tasks: Task[];
  hasExpected: boolean;
  hasReversed: boolean;
  bothDirections: boolean;
  otherTasks: Task[];
  statedPreserved: boolean;
};

export type PassiveTaskPairOutcome =
  | "preserved"
  | "passive-reversed"
  | "passive-missing"
  | "passive-other"
  | "other-failure"
  | "missing-partner"
  | "excluded-stated";

export type PassiveTaskDirectionPairResult = {
  id: string;
  outcome: PassiveTaskPairOutcome;
  missingPartner?: "active" | "passive" | "both";
  agree: boolean;
  bothCorrect: boolean;
  wrongAgreement: boolean;
  directionPreserved: boolean;
  statedPreserved: boolean;
  active: PassiveTaskSideResult;
  passive: PassiveTaskSideResult;
};

export type PassiveTaskSideCounts = {
  correct: number;
  reversed: number;
  missing: number;
  other: number;
  stated: number;
  missingPartner: number;
};

export type PassiveTaskDirectionReport = {
  validationBasis: "supplied-pairs-only";
  realAccuracyClaimed: false;
  counts: {
    pairs: number;
    eligiblePairs: number;
    preserved: number;
    failingPairs: number;
    wrongAgreements: number;
    passiveReversed: number;
    passiveMissing: number;
    passiveOther: number;
    otherFailures: number;
    missingPartner: number;
    statedExcluded: number;
    statedPreserved: number;
  };
  active: PassiveTaskSideCounts;
  passive: PassiveTaskSideCounts;
  failingPairIds: string[];
  wrongAgreementPairIds: string[];
  missingPartnerPairIds: string[];
  statedPairIds: string[];
  pairs: PassiveTaskDirectionPairResult[];
};

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function sameTask(left: Task, right: Task): boolean {
  return (
    normalizeText(left.verb) === normalizeText(right.verb) &&
    normalizeText(left.object) === normalizeText(right.object)
  );
}

function canonicalTaskKey(task: Task): string {
  return JSON.stringify([normalizeText(task.verb), normalizeText(task.object)]);
}

function sameTaskSet(left: readonly Task[], right: readonly Task[]): boolean {
  const leftKeys = [...new Set(left.map(canonicalTaskKey))].sort();
  const rightKeys = [...new Set(right.map(canonicalTaskKey))].sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index])
  );
}

function sameTaskListExact(
  left: readonly Task[],
  right: readonly Task[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (task, index) =>
        task.verb === right[index]?.verb &&
        task.object === right[index]?.object,
    )
  );
}

function assertValidTask(task: Task, label: string, pairId: string): void {
  if (
    !task ||
    typeof task.verb !== "string" ||
    task.verb.trim() === "" ||
    typeof task.object !== "string" ||
    task.object.trim() === ""
  ) {
    throw new TypeError(`${label} must have a verb and object for ${pairId}`);
  }
}

function validatePair(pair: PassiveTaskDirectionPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  seen.add(pair.id);
  assertValidTask(pair.expected, "expected", pair.id);
  assertValidTask(pair.reversed, "reversed", pair.id);
  if (sameTask(pair.expected, pair.reversed)) {
    throw new TypeError(
      `expected and reversed tasks must differ for ${pair.id}`,
    );
  }
}

function emptySideCounts(): PassiveTaskSideCounts {
  return {
    correct: 0,
    reversed: 0,
    missing: 0,
    other: 0,
    stated: 0,
    missingPartner: 0,
  };
}

function recordSideCount(
  counts: PassiveTaskSideCounts,
  outcome: PassiveTaskSideOutcome,
): void {
  if (outcome === "missing-partner") counts.missingPartner++;
  else counts[outcome]++;
}

function evaluateSide(
  entry: IndexEntry | undefined,
  expected: Task,
  reversed: Task,
): PassiveTaskSideResult {
  if (entry === undefined) {
    return {
      outcome: "missing-partner",
      tasks: [],
      hasExpected: false,
      hasReversed: false,
      bothDirections: false,
      otherTasks: [],
      statedPreserved: true,
    };
  }

  const input = structuredClone(entry);
  const inferred = inferFields(input);
  const inferredTasks = inferred.tasks?.value ?? [];

  if (entry.tasks?.origin === "stated") {
    const statedPreserved =
      inferred.tasks?.origin === "stated" &&
      sameTaskListExact(inferred.tasks.value, entry.tasks.value);
    return {
      outcome: "stated",
      tasks: inferredTasks,
      hasExpected: inferredTasks.some((task) => sameTask(task, expected)),
      hasReversed: inferredTasks.some((task) => sameTask(task, reversed)),
      bothDirections:
        inferredTasks.some((task) => sameTask(task, expected)) &&
        inferredTasks.some((task) => sameTask(task, reversed)),
      otherTasks: inferredTasks.filter(
        (task) => !sameTask(task, expected) && !sameTask(task, reversed),
      ),
      statedPreserved,
    };
  }

  const hasExpected = inferredTasks.some((task) => sameTask(task, expected));
  const hasReversed = inferredTasks.some((task) => sameTask(task, reversed));
  const otherTasks = inferredTasks.filter(
    (task) => !sameTask(task, expected) && !sameTask(task, reversed),
  );

  let outcome: PassiveTaskSideOutcome;
  if (inferredTasks.length === 0) outcome = "missing";
  else if (hasExpected && !hasReversed && otherTasks.length === 0)
    outcome = "correct";
  else if (hasReversed && !hasExpected && otherTasks.length === 0)
    outcome = "reversed";
  else outcome = "other";

  return {
    outcome,
    tasks: inferredTasks,
    hasExpected,
    hasReversed,
    bothDirections: hasExpected && hasReversed,
    otherTasks,
    statedPreserved: true,
  };
}

/**
 * Measures whether the existing task inference rules preserve conversion
 * direction across supplied active/passive description pairs. Source-stated
 * tasks are kept separate and checked to remain unchanged.
 */
export function measurePassiveTaskDirection(
  pairs: readonly PassiveTaskDirectionPair[],
): PassiveTaskDirectionReport {
  const counts: PassiveTaskDirectionReport["counts"] = {
    pairs: pairs.length,
    eligiblePairs: 0,
    preserved: 0,
    failingPairs: 0,
    wrongAgreements: 0,
    passiveReversed: 0,
    passiveMissing: 0,
    passiveOther: 0,
    otherFailures: 0,
    missingPartner: 0,
    statedExcluded: 0,
    statedPreserved: 0,
  };
  const activeCounts = emptySideCounts();
  const passiveCounts = emptySideCounts();
  const failingPairIds: string[] = [];
  const wrongAgreementPairIds: string[] = [];
  const missingPartnerPairIds: string[] = [];
  const statedPairIds: string[] = [];
  const details: PassiveTaskDirectionPairResult[] = [];
  const seen = new Set<string>();

  for (const pair of pairs) {
    validatePair(pair, seen);
    const active = evaluateSide(pair.active, pair.expected, pair.reversed);
    const passive = evaluateSide(pair.passive, pair.expected, pair.reversed);
    recordSideCount(activeCounts, active.outcome);
    recordSideCount(passiveCounts, passive.outcome);

    const statedPreserved = active.statedPreserved && passive.statedPreserved;

    if (pair.active === undefined || pair.passive === undefined) {
      counts.missingPartner++;
      missingPartnerPairIds.push(pair.id);
      const missingPartner =
        pair.active === undefined && pair.passive === undefined
          ? "both"
          : pair.active === undefined
            ? "active"
            : "passive";
      details.push({
        id: pair.id,
        outcome: "missing-partner",
        missingPartner,
        agree: false,
        bothCorrect: false,
        wrongAgreement: false,
        directionPreserved: false,
        statedPreserved,
        active,
        passive,
      });
      continue;
    }

    if (active.outcome === "stated" || passive.outcome === "stated") {
      counts.statedExcluded++;
      if (statedPreserved) counts.statedPreserved++;
      statedPairIds.push(pair.id);
      details.push({
        id: pair.id,
        outcome: "excluded-stated",
        agree: sameTaskSet(active.tasks, passive.tasks),
        bothCorrect: false,
        wrongAgreement: false,
        directionPreserved: false,
        statedPreserved,
        active,
        passive,
      });
      continue;
    }

    counts.eligiblePairs++;
    const agree = sameTaskSet(active.tasks, passive.tasks);
    const bothCorrect =
      active.outcome === "correct" && passive.outcome === "correct";
    const wrongAgreement = agree && !bothCorrect;

    let outcome: PassiveTaskPairOutcome;
    if (bothCorrect) {
      outcome = "preserved";
      counts.preserved++;
    } else {
      counts.failingPairs++;
      failingPairIds.push(pair.id);
      if (wrongAgreement) {
        counts.wrongAgreements++;
        wrongAgreementPairIds.push(pair.id);
      }
      if (active.outcome === "correct" && passive.outcome === "reversed") {
        outcome = "passive-reversed";
        counts.passiveReversed++;
      } else if (
        active.outcome === "correct" &&
        passive.outcome === "missing"
      ) {
        outcome = "passive-missing";
        counts.passiveMissing++;
      } else if (active.outcome === "correct" && passive.outcome === "other") {
        outcome = "passive-other";
        counts.passiveOther++;
      } else {
        outcome = "other-failure";
        counts.otherFailures++;
      }
    }

    details.push({
      id: pair.id,
      outcome,
      agree,
      bothCorrect,
      wrongAgreement,
      directionPreserved: bothCorrect,
      statedPreserved,
      active,
      passive,
    });
  }

  return {
    validationBasis: "supplied-pairs-only",
    realAccuracyClaimed: false,
    counts,
    active: activeCounts,
    passive: passiveCounts,
    failingPairIds,
    wrongAgreementPairIds,
    missingPartnerPairIds,
    statedPairIds,
    pairs: details,
  };
}
