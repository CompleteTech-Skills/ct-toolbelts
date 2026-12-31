import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, sameValue } from "./infer-fields.ts";

export type QuestionCapabilitySide = {
  entry: IndexEntry;
  expectedTasks: readonly Task[];
};

export type QuestionCapabilityPair = {
  id: string;
  capability: QuestionCapabilitySide;
  question: QuestionCapabilitySide;
};

export type TaskEvidenceSource =
  "stated" | "name" | "tag" | "name-and-tag" | "description";

export type AttributedTask = {
  task: Task;
  evidence: TaskEvidenceSource;
};

export type QuestionCapabilitySideReport = {
  entryId: string;
  stated: boolean;
  statedPreserved: boolean;
  expectedTasks: Task[];
  inferredTasks: Task[];
  attributedTasks: AttributedTask[];
  matchedTasks: Task[];
  missedPositiveTasks: Task[];
  unsupportedTasks: Task[];
  descriptionOnlyUnsupportedTasks: Task[];
  nameOrTagEvidencedTasks: Task[];
  correctAbstention: boolean;
};

export type QuestionCapabilityPairOutcome =
  | "excluded-stated"
  | "clean-separation"
  | "question-description-task"
  | "question-name-or-tag-evidence"
  | "capability-missed"
  | "mixed";

export type QuestionCapabilityPairReport = {
  id: string;
  outcome: QuestionCapabilityPairOutcome;
  statedPreserved: boolean;
  capability: QuestionCapabilitySideReport;
  question: QuestionCapabilitySideReport;
};

export type QuestionCapabilityReport = {
  validationBasis: "synthetic-pairs-only";
  realAccuracyClaimed: false;
  counts: {
    pairs: number;
    evaluatedPairs: number;
    statedExcludedPairs: number;
    statedSides: number;
    statedPreservedSides: number;
    unsupportedTasks: number;
    questionUnsupportedTasks: number;
    questionDescriptionOnlyTasks: number;
    capabilityUnsupportedTasks: number;
    nameOrTagEvidencedTasks: number;
    correctAbstentions: number;
    missedPositiveTasks: number;
    capabilityMissedPositiveTasks: number;
    questionMissedPositiveTasks: number;
    matchedTasks: number;
  };
  reviewIds: {
    unsupportedTasks: string[];
    questionDescriptionOnlyTasks: string[];
    nameOrTagEvidence: string[];
    correctAbstentions: string[];
    missedPositiveTasks: string[];
    statedExcluded: string[];
    statedNotPreserved: string[];
  };
  pairs: QuestionCapabilityPairReport[];
};

const words = (text: string): string[] =>
  text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

function compareIds(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function sameTask(left: Task, right: Task): boolean {
  return (
    normalized(left.verb) === normalized(right.verb) &&
    normalized(left.object) === normalized(right.object)
  );
}

function cloneTasks(tasks: readonly Task[]): Task[] {
  return tasks.map((task) => ({ verb: task.verb, object: task.object }));
}

function hasTask(tasks: readonly Task[], target: Task): boolean {
  return tasks.some((task) => sameTask(task, target));
}

function validateTask(task: unknown, label: string, pairId: string): Task {
  if (task === null || typeof task !== "object" || Array.isArray(task)) {
    throw new TypeError(`${label} must be a task object for ${pairId}`);
  }
  const candidate = task as { verb?: unknown; object?: unknown };
  if (
    typeof candidate.verb !== "string" ||
    candidate.verb.trim() === "" ||
    typeof candidate.object !== "string" ||
    candidate.object.trim() === ""
  ) {
    throw new TypeError(
      `${label} must have a non-empty verb and object for ${pairId}`,
    );
  }
  return { verb: candidate.verb, object: candidate.object };
}

function validateSide(
  side: unknown,
  label: string,
  pairId: string,
): { entry: IndexEntry; expectedTasks: Task[] } {
  if (side === null || typeof side !== "object" || Array.isArray(side)) {
    throw new TypeError(`${label} must be an object for ${pairId}`);
  }
  const candidate = side as Partial<QuestionCapabilitySide>;
  const entry = candidate.entry;
  if (
    !entry ||
    typeof entry !== "object" ||
    typeof entry.id !== "string" ||
    entry.id.trim() === ""
  ) {
    throw new TypeError(
      `${label}.entry.id must be a non-empty string for ${pairId}`,
    );
  }
  if (typeof entry.name !== "string" || entry.name.trim() === "") {
    throw new TypeError(
      `${label}.entry.name must be a non-empty string for ${pairId}`,
    );
  }
  if (!Array.isArray(candidate.expectedTasks)) {
    throw new TypeError(
      `${label}.expectedTasks must be an array for ${pairId}`,
    );
  }
  const expectedTasks = candidate.expectedTasks.map((task, index) =>
    validateTask(task, `${label}.expectedTasks[${index}]`, pairId),
  );
  return { entry, expectedTasks };
}

function validatePair(pair: QuestionCapabilityPair, seen: Set<string>): void {
  if (pair === null || typeof pair !== "object" || Array.isArray(pair)) {
    throw new TypeError("pair must be an object");
  }
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  seen.add(pair.id);
  validateSide(pair.capability, "capability", pair.id);
  validateSide(pair.question, "question", pair.id);
}

function hasStatedValuePreserved(
  original: IndexEntry,
  inferred: IndexEntry,
): boolean {
  for (const field of ["tasks", "category", "useCases", "provider"] as const) {
    const before = original[field];
    if (before?.origin !== "stated") continue;
    const after = inferred[field];
    if (after?.origin !== "stated") return false;
    if (!sameValue(after.value, before.value)) return false;
  }
  return true;
}

function hasTagEvidence(entry: IndexEntry, task: Task): boolean {
  const tags = entry.sourceTags;
  if (!tags || tags.length === 0) return false;
  const targetWords = words(`${task.verb} ${task.object}`);
  if (targetWords.length === 0) return false;
  const tagWordSet = new Set(tags.flatMap(words));
  return targetWords.every((word) => tagWordSet.has(word));
}

function attributeTask(
  entry: IndexEntry,
  nameOnlyTasks: readonly Task[],
  task: Task,
  stated: boolean,
): TaskEvidenceSource {
  if (stated) return "stated";
  const fromName = hasTask(nameOnlyTasks, task);
  const fromTag = hasTagEvidence(entry, task);
  if (fromName && fromTag) return "name-and-tag";
  if (fromName) return "name";
  if (fromTag) return "tag";
  return "description";
}

function evaluateSide(
  side: QuestionCapabilitySide,
): QuestionCapabilitySideReport {
  const original = structuredClone(side.entry);
  const inferred = inferFields(structuredClone(side.entry));
  const stated = original.tasks?.origin === "stated";
  const statedPreserved = hasStatedValuePreserved(original, inferred);
  const expectedTasks = cloneTasks(side.expectedTasks);
  const inferredTasks = cloneTasks(inferred.tasks?.value ?? []);

  const withoutDescription = structuredClone(side.entry);
  delete withoutDescription.description;
  const nameOnlyTasks =
    stated || !withoutDescription.name
      ? []
      : (inferFields(withoutDescription).tasks?.value ?? []);

  const attributedTasks: AttributedTask[] = inferredTasks.map((task) => ({
    task,
    evidence: attributeTask(original, nameOnlyTasks, task, stated),
  }));

  if (stated) {
    return {
      entryId: original.id,
      stated: true,
      statedPreserved,
      expectedTasks,
      inferredTasks,
      attributedTasks,
      matchedTasks: [],
      missedPositiveTasks: [],
      unsupportedTasks: [],
      descriptionOnlyUnsupportedTasks: [],
      nameOrTagEvidencedTasks: [],
      correctAbstention: false,
    };
  }

  const matchedTasks = expectedTasks.filter((task) =>
    hasTask(inferredTasks, task),
  );
  const missedPositiveTasks = expectedTasks.filter(
    (task) => !hasTask(inferredTasks, task),
  );
  const unsupportedAttributed = attributedTasks.filter(
    ({ task }) => !hasTask(expectedTasks, task),
  );
  const unsupportedTasks = unsupportedAttributed.map(({ task }) => task);
  const descriptionOnlyUnsupportedTasks = unsupportedAttributed
    .filter(({ evidence }) => evidence === "description")
    .map(({ task }) => task);
  const nameOrTagEvidencedTasks = attributedTasks
    .filter(
      ({ evidence }) =>
        evidence === "name" ||
        evidence === "tag" ||
        evidence === "name-and-tag",
    )
    .map(({ task }) => task);
  const correctAbstention =
    expectedTasks.length === 0 && inferredTasks.length === 0;

  return {
    entryId: original.id,
    stated: false,
    statedPreserved,
    expectedTasks,
    inferredTasks,
    attributedTasks,
    matchedTasks,
    missedPositiveTasks,
    unsupportedTasks,
    descriptionOnlyUnsupportedTasks,
    nameOrTagEvidencedTasks,
    correctAbstention,
  };
}

function classifyPair(
  capability: QuestionCapabilitySideReport,
  question: QuestionCapabilitySideReport,
): QuestionCapabilityPairOutcome {
  if (capability.stated || question.stated) return "excluded-stated";
  const questionHasDescUnsupported =
    question.descriptionOnlyUnsupportedTasks.length > 0;
  const questionHasNameOrTagUnsupported = question.attributedTasks.some(
    ({ task, evidence }) =>
      !hasTask(question.expectedTasks, task) &&
      (evidence === "name" ||
        evidence === "tag" ||
        evidence === "name-and-tag"),
  );
  const capabilityMissed = capability.missedPositiveTasks.length > 0;
  const questionMissed = question.missedPositiveTasks.length > 0;
  const capabilityUnsupported = capability.unsupportedTasks.length > 0;

  if (
    !questionHasDescUnsupported &&
    !questionHasNameOrTagUnsupported &&
    !capabilityMissed &&
    !questionMissed &&
    !capabilityUnsupported
  ) {
    return "clean-separation";
  }
  if (
    questionHasDescUnsupported &&
    !capabilityMissed &&
    !questionMissed &&
    !capabilityUnsupported
  ) {
    return "question-description-task";
  }
  if (
    !questionHasDescUnsupported &&
    questionHasNameOrTagUnsupported &&
    !capabilityMissed &&
    !questionMissed &&
    !capabilityUnsupported
  ) {
    return "question-name-or-tag-evidence";
  }
  if (
    capabilityMissed &&
    !questionHasDescUnsupported &&
    !questionHasNameOrTagUnsupported &&
    !questionMissed &&
    !capabilityUnsupported
  ) {
    return "capability-missed";
  }
  return "mixed";
}

function sortUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareIds);
}

/**
 * Offline evaluation of whether inferFields assigns tasks to descriptions that
 * merely ask a question compared with paired direct capability statements.
 * Does not modify inference policy and reports synthetic fixtures only.
 */
export function evaluateQuestionVersusCapability(
  pairs: readonly QuestionCapabilityPair[],
): QuestionCapabilityReport {
  if (!Array.isArray(pairs)) {
    throw new TypeError("pairs must be an array");
  }
  const seen = new Set<string>();
  for (const pair of pairs) validatePair(pair, seen);

  const counts: QuestionCapabilityReport["counts"] = {
    pairs: pairs.length,
    evaluatedPairs: 0,
    statedExcludedPairs: 0,
    statedSides: 0,
    statedPreservedSides: 0,
    unsupportedTasks: 0,
    questionUnsupportedTasks: 0,
    questionDescriptionOnlyTasks: 0,
    capabilityUnsupportedTasks: 0,
    nameOrTagEvidencedTasks: 0,
    correctAbstentions: 0,
    missedPositiveTasks: 0,
    capabilityMissedPositiveTasks: 0,
    questionMissedPositiveTasks: 0,
    matchedTasks: 0,
  };

  const unsupportedIds: string[] = [];
  const questionDescriptionOnlyIds: string[] = [];
  const nameOrTagEvidenceIds: string[] = [];
  const correctAbstentionIds: string[] = [];
  const missedPositiveIds: string[] = [];
  const statedExcludedIds: string[] = [];
  const statedNotPreservedIds: string[] = [];

  const sortedPairs = [...pairs].sort((left, right) =>
    compareIds(left.id, right.id),
  );
  const details: QuestionCapabilityPairReport[] = [];

  for (const pair of sortedPairs) {
    const capability = evaluateSide(pair.capability);
    const question = evaluateSide(pair.question);
    const statedPreserved =
      capability.statedPreserved && question.statedPreserved;
    const outcome = classifyPair(capability, question);

    for (const side of [capability, question]) {
      if (side.stated) {
        counts.statedSides++;
        if (side.statedPreserved) counts.statedPreservedSides++;
      }
    }
    if (!statedPreserved) {
      statedNotPreservedIds.push(pair.id);
    }

    if (outcome === "excluded-stated") {
      counts.statedExcludedPairs++;
      statedExcludedIds.push(pair.id);
    } else {
      counts.evaluatedPairs++;
      counts.unsupportedTasks +=
        capability.unsupportedTasks.length + question.unsupportedTasks.length;
      counts.questionUnsupportedTasks += question.unsupportedTasks.length;
      counts.questionDescriptionOnlyTasks +=
        question.descriptionOnlyUnsupportedTasks.length;
      counts.capabilityUnsupportedTasks += capability.unsupportedTasks.length;
      counts.nameOrTagEvidencedTasks +=
        capability.nameOrTagEvidencedTasks.length +
        question.nameOrTagEvidencedTasks.length;
      counts.missedPositiveTasks +=
        capability.missedPositiveTasks.length +
        question.missedPositiveTasks.length;
      counts.capabilityMissedPositiveTasks +=
        capability.missedPositiveTasks.length;
      counts.questionMissedPositiveTasks += question.missedPositiveTasks.length;
      counts.matchedTasks +=
        capability.matchedTasks.length + question.matchedTasks.length;

      if (capability.correctAbstention) {
        counts.correctAbstentions++;
        correctAbstentionIds.push(pair.id);
      }
      if (question.correctAbstention) {
        counts.correctAbstentions++;
        correctAbstentionIds.push(pair.id);
      }
      if (
        capability.unsupportedTasks.length > 0 ||
        question.unsupportedTasks.length > 0
      ) {
        unsupportedIds.push(pair.id);
      }
      if (question.descriptionOnlyUnsupportedTasks.length > 0) {
        questionDescriptionOnlyIds.push(pair.id);
      }
      if (
        capability.nameOrTagEvidencedTasks.length > 0 ||
        question.nameOrTagEvidencedTasks.length > 0
      ) {
        nameOrTagEvidenceIds.push(pair.id);
      }
      if (
        capability.missedPositiveTasks.length > 0 ||
        question.missedPositiveTasks.length > 0
      ) {
        missedPositiveIds.push(pair.id);
      }
    }

    details.push({
      id: pair.id,
      outcome,
      statedPreserved,
      capability,
      question,
    });
  }

  return {
    validationBasis: "synthetic-pairs-only",
    realAccuracyClaimed: false,
    counts,
    reviewIds: {
      unsupportedTasks: sortUnique(unsupportedIds),
      questionDescriptionOnlyTasks: sortUnique(questionDescriptionOnlyIds),
      nameOrTagEvidence: sortUnique(nameOrTagEvidenceIds),
      correctAbstentions: sortUnique(correctAbstentionIds),
      missedPositiveTasks: sortUnique(missedPositiveIds),
      statedExcluded: sortUnique(statedExcludedIds),
      statedNotPreserved: sortUnique(statedNotPreservedIds),
    },
    pairs: details,
  };
}
