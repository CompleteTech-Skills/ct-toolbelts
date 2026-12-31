import { taskText, type IndexEntry, type Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";
import { searchIndex } from "./index-search.ts";

export type PrerequisiteActionPair = {
  id: string;
  capability: IndexEntry;
  prerequisite: IndexEntry;
  prerequisiteTask: Task;
  primaryTask: Task;
  pattern?: string;
};

export type PrerequisiteSideOutcome =
  | "excluded-stated"
  | "abstained"
  | "prerequisite-only-false-positive"
  | "both-prerequisite-and-primary"
  | "primary-only"
  | "other-missed-primary";

export type CapabilitySideResult = {
  entryId: string;
  tasks: Task[];
  hasPrerequisiteTask: boolean;
  abstained: boolean;
  stated: boolean;
  statedPreserved: boolean;
  matchedPrerequisiteTaskFilter: boolean;
};

export type PrerequisiteSideResult = {
  entryId: string;
  outcome: PrerequisiteSideOutcome;
  tasks: Task[];
  hasPrerequisiteTask: boolean;
  hasPrimaryTask: boolean;
  otherTasks: Task[];
  prerequisiteFalsePositive: boolean;
  missedPrimaryTask: boolean;
  abstained: boolean;
  stated: boolean;
  statedPreserved: boolean;
  matchedInappropriateFilter: boolean;
};

export type PrerequisiteActionPairDetail = {
  id: string;
  pattern?: string;
  filterTask: string;
  excludedAsStated: boolean;
  statedPreserved: boolean;
  capability: CapabilitySideResult;
  prerequisite: PrerequisiteSideResult;
};

export type PrerequisiteActionAuditReport = {
  validationBasis: "supplied-pairs-only";
  realAccuracyClaimed: false;
  counts: {
    totalPairs: number;
    eligiblePairs: number;
    statedExcluded: number;
    statedPreserved: number;
    prerequisiteOnlyFalsePositives: number;
    bothPrerequisiteAndPrimary: number;
    primaryOnly: number;
    otherMissedPrimary: number;
    abstained: number;
    prerequisiteFalsePositives: number;
    missedPrimaryTasks: number;
    inappropriateFilterHits: number;
    inappropriateFilterHitsIncludingStated: number;
    capabilityTruePositives: number;
    capabilityAbstentions: number;
  };
  denominators: {
    totalPairs: number;
    eligiblePairs: number;
    nonAbstainedPrerequisitePairs: number;
  };
  prerequisiteOnlyFalsePositiveIds: string[];
  missedPrimaryTaskIds: string[];
  abstainedIds: string[];
  inappropriateFilterHitIds: string[];
  statedPairIds: string[];
  pairs: PrerequisiteActionPairDetail[];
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

function hasTask(tasks: readonly Task[], target: Task): boolean {
  return tasks.some((task) => sameTask(task, target));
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

function assertValidEntry(
  entry: IndexEntry,
  label: string,
  pairId: string,
): void {
  if (!entry || typeof entry.id !== "string" || entry.id.trim() === "") {
    throw new TypeError(`${label}.id must be a non-empty string for ${pairId}`);
  }
}

function validatePair(pair: PrerequisiteActionPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  seen.add(pair.id);
  assertValidEntry(pair.capability, "capability", pair.id);
  assertValidEntry(pair.prerequisite, "prerequisite", pair.id);
  assertValidTask(pair.prerequisiteTask, "prerequisiteTask", pair.id);
  assertValidTask(pair.primaryTask, "primaryTask", pair.id);
  if (sameTask(pair.prerequisiteTask, pair.primaryTask)) {
    throw new TypeError(
      `prerequisiteTask and primaryTask must differ for ${pair.id}`,
    );
  }
}

function matchesTaskFilter(entry: IndexEntry, filterTask: string): boolean {
  const result = searchIndex([entry], {
    filters: { task: filterTask },
    limit: 1,
  });
  return result.hits.some((hit) => hit.id === entry.id);
}

/**
 * Measures how often `inferFields` mistakes a prerequisite action required of
 * the user for a capability of the listing. Uses `inferFields` and
 * `searchIndex` unchanged, keeps source-stated tasks separate from inference
 * denominators, and makes no accuracy claims beyond the supplied sample.
 */
export function auditPrerequisiteActionPairs(
  pairs: readonly PrerequisiteActionPair[],
): PrerequisiteActionAuditReport {
  const counts: PrerequisiteActionAuditReport["counts"] = {
    totalPairs: pairs.length,
    eligiblePairs: 0,
    statedExcluded: 0,
    statedPreserved: 0,
    prerequisiteOnlyFalsePositives: 0,
    bothPrerequisiteAndPrimary: 0,
    primaryOnly: 0,
    otherMissedPrimary: 0,
    abstained: 0,
    prerequisiteFalsePositives: 0,
    missedPrimaryTasks: 0,
    inappropriateFilterHits: 0,
    inappropriateFilterHitsIncludingStated: 0,
    capabilityTruePositives: 0,
    capabilityAbstentions: 0,
  };
  const prerequisiteOnlyFalsePositiveIds: string[] = [];
  const missedPrimaryTaskIds: string[] = [];
  const abstainedIds: string[] = [];
  const inappropriateFilterHitIds: string[] = [];
  const statedPairIds: string[] = [];
  const details: PrerequisiteActionPairDetail[] = [];
  const seen = new Set<string>();

  for (const pair of pairs) {
    validatePair(pair, seen);
    const filterTask = taskText(pair.prerequisiteTask);

    const capabilityInput = structuredClone(pair.capability);
    const prerequisiteInput = structuredClone(pair.prerequisite);
    const capabilityInferred = inferFields(capabilityInput);
    const prerequisiteInferred = inferFields(prerequisiteInput);

    const capabilityStated = pair.capability.tasks?.origin === "stated";
    const prerequisiteStated = pair.prerequisite.tasks?.origin === "stated";
    const capabilityTasks = capabilityInferred.tasks?.value ?? [];
    const prerequisiteTasks = prerequisiteInferred.tasks?.value ?? [];

    const capabilityStatedPreserved =
      !capabilityStated ||
      (capabilityInferred.tasks?.origin === "stated" &&
        sameTaskListExact(capabilityTasks, pair.capability.tasks?.value ?? []));
    const prerequisiteStatedPreserved =
      !prerequisiteStated ||
      (prerequisiteInferred.tasks?.origin === "stated" &&
        sameTaskListExact(
          prerequisiteTasks,
          pair.prerequisite.tasks?.value ?? [],
        ));
    const statedPreserved =
      capabilityStatedPreserved && prerequisiteStatedPreserved;

    const capabilityMatchesFilter = matchesTaskFilter(
      capabilityInferred,
      filterTask,
    );
    const prerequisiteMatchesFilter = matchesTaskFilter(
      prerequisiteInferred,
      filterTask,
    );
    if (prerequisiteMatchesFilter) {
      counts.inappropriateFilterHitsIncludingStated++;
    }

    const capHasPrerequisite = hasTask(capabilityTasks, pair.prerequisiteTask);
    const capAbstained = !capabilityStated && capabilityTasks.length === 0;
    const preHasPrerequisite = hasTask(
      prerequisiteTasks,
      pair.prerequisiteTask,
    );
    const preHasPrimary = hasTask(prerequisiteTasks, pair.primaryTask);
    const preOtherTasks = prerequisiteTasks.filter(
      (task) =>
        !sameTask(task, pair.prerequisiteTask) &&
        !sameTask(task, pair.primaryTask),
    );
    const preAbstained = !prerequisiteStated && prerequisiteTasks.length === 0;

    const capability: CapabilitySideResult = {
      entryId: pair.capability.id,
      tasks: capabilityTasks,
      hasPrerequisiteTask: capHasPrerequisite,
      abstained: capAbstained,
      stated: capabilityStated,
      statedPreserved: capabilityStatedPreserved,
      matchedPrerequisiteTaskFilter: capabilityMatchesFilter,
    };

    if (capabilityStated || prerequisiteStated) {
      counts.statedExcluded++;
      if (statedPreserved) counts.statedPreserved++;
      statedPairIds.push(pair.id);
      details.push({
        id: pair.id,
        ...(pair.pattern !== undefined ? { pattern: pair.pattern } : {}),
        filterTask,
        excludedAsStated: true,
        statedPreserved,
        capability,
        prerequisite: {
          entryId: pair.prerequisite.id,
          outcome: "excluded-stated",
          tasks: prerequisiteTasks,
          hasPrerequisiteTask: preHasPrerequisite,
          hasPrimaryTask: preHasPrimary,
          otherTasks: preOtherTasks,
          prerequisiteFalsePositive: false,
          missedPrimaryTask: false,
          abstained: false,
          stated: prerequisiteStated,
          statedPreserved: prerequisiteStatedPreserved,
          matchedInappropriateFilter: prerequisiteMatchesFilter,
        },
      });
      continue;
    }

    counts.eligiblePairs++;
    if (capHasPrerequisite) counts.capabilityTruePositives++;
    if (capAbstained) counts.capabilityAbstentions++;
    if (prerequisiteMatchesFilter) {
      counts.inappropriateFilterHits++;
      inappropriateFilterHitIds.push(pair.id);
    }

    let outcome: PrerequisiteSideOutcome;
    let missedPrimaryTask = false;
    const prerequisiteFalsePositive = preHasPrerequisite;
    if (preHasPrerequisite) counts.prerequisiteFalsePositives++;

    if (preAbstained) {
      outcome = "abstained";
      counts.abstained++;
      abstainedIds.push(pair.id);
    } else if (preHasPrerequisite && !preHasPrimary) {
      outcome = "prerequisite-only-false-positive";
      counts.prerequisiteOnlyFalsePositives++;
      prerequisiteOnlyFalsePositiveIds.push(pair.id);
      missedPrimaryTask = true;
      counts.missedPrimaryTasks++;
      missedPrimaryTaskIds.push(pair.id);
    } else if (preHasPrerequisite && preHasPrimary) {
      outcome = "both-prerequisite-and-primary";
      counts.bothPrerequisiteAndPrimary++;
    } else if (preHasPrimary) {
      outcome = "primary-only";
      counts.primaryOnly++;
    } else {
      outcome = "other-missed-primary";
      counts.otherMissedPrimary++;
      missedPrimaryTask = true;
      counts.missedPrimaryTasks++;
      missedPrimaryTaskIds.push(pair.id);
    }

    details.push({
      id: pair.id,
      ...(pair.pattern !== undefined ? { pattern: pair.pattern } : {}),
      filterTask,
      excludedAsStated: false,
      statedPreserved: true,
      capability,
      prerequisite: {
        entryId: pair.prerequisite.id,
        outcome,
        tasks: prerequisiteTasks,
        hasPrerequisiteTask: preHasPrerequisite,
        hasPrimaryTask: preHasPrimary,
        otherTasks: preOtherTasks,
        prerequisiteFalsePositive,
        missedPrimaryTask,
        abstained: preAbstained,
        stated: false,
        statedPreserved: true,
        matchedInappropriateFilter: prerequisiteMatchesFilter,
      },
    });
  }

  return {
    validationBasis: "supplied-pairs-only",
    realAccuracyClaimed: false,
    counts,
    denominators: {
      totalPairs: counts.totalPairs,
      eligiblePairs: counts.eligiblePairs,
      nonAbstainedPrerequisitePairs: counts.eligiblePairs - counts.abstained,
    },
    prerequisiteOnlyFalsePositiveIds,
    missedPrimaryTaskIds,
    abstainedIds,
    inappropriateFilterHitIds,
    statedPairIds,
    pairs: details,
  };
}
