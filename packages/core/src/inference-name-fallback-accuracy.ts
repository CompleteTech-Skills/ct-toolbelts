import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";

export type NameFallbackExample = {
  entry: IndexEntry;
  tasks?: Task[];
};

export type NameFallbackGroupName =
  "missing-description" | "unusable-description" | "description-extracted";

export type NameFallbackOutcome = {
  correct: number;
  incorrect: number;
  abstentions: number;
  unlabelled: number;
};

export type NameFallbackGroup = {
  listings: number;
  fullEntry: NameFallbackOutcome;
  neutralName: NameFallbackOutcome;
};

export type NameFallbackDisagreement = {
  id: string;
  fullEntry: Task[] | undefined;
  neutralName: Task[] | undefined;
  labelStatus: "correct" | "incorrect" | "abstention" | "unlabelled";
};

export type InferenceNameFallbackAccuracy = {
  sampleSize: number;
  groups: Record<NameFallbackGroupName, NameFallbackGroup>;
  completeSample: NameFallbackGroup;
  fallbackDisagreements: NameFallbackDisagreement[];
  reconciliation: {
    groupListings: number;
    fullEntry: NameFallbackOutcome;
    neutralName: NameFallbackOutcome;
  };
  validationBasis: "supplied-labelled-entries-only";
};

const GROUPS: readonly NameFallbackGroupName[] = [
  "missing-description",
  "unusable-description",
  "description-extracted",
];

function emptyOutcome(): NameFallbackOutcome {
  return { correct: 0, incorrect: 0, abstentions: 0, unlabelled: 0 };
}

function emptyGroup(): NameFallbackGroup {
  return {
    listings: 0,
    fullEntry: emptyOutcome(),
    neutralName: emptyOutcome(),
  };
}

function taskOutcome(
  examples: readonly NameFallbackExample[],
): NameFallbackOutcome {
  const measured = measureInference(examples).tasks;
  return {
    correct: measured.correct,
    incorrect: measured.wrong,
    abstentions: measured.leftEmpty,
    unlabelled: measured.unlabelled,
  };
}

function taskPrediction(entry: IndexEntry): Task[] | undefined {
  const input = structuredClone(entry);
  delete input.tasks;
  return inferFields(input).tasks?.value;
}

function sameTasks(
  left: Task[] | undefined,
  right: Task[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  if (left.length !== right.length) return false;
  const canonical = (task: Task): string =>
    JSON.stringify([task.verb, task.object]);
  return left
    .map(canonical)
    .sort()
    .every((value, index) => value === right.map(canonical).sort()[index]);
}

function classify(
  example: NameFallbackExample,
  neutralPrediction: Task[] | undefined,
): NameFallbackGroupName {
  if (example.entry.description === undefined) return "missing-description";
  return neutralPrediction === undefined
    ? "unusable-description"
    : "description-extracted";
}

function labelStatus(
  expected: Task[] | undefined,
  prediction: Task[] | undefined,
): NameFallbackDisagreement["labelStatus"] {
  if (expected === undefined) return "unlabelled";
  if (prediction === undefined) return "abstention";
  return sameTasks(prediction, expected) ? "correct" : "incorrect";
}

/**
 * Measures task inference on supplied entries, grouping by whether the
 * description is absent, fails to yield a task, or yields a task with a
 * neutral name. Full-entry and neutral-name counts isolate name fallback.
 * Labels stay outside inferFields inputs; this describes the supplied sample
 * only and makes no claim about real listings.
 */
export function measureInferenceNameFallbackAccuracy(
  examples: readonly NameFallbackExample[],
): InferenceNameFallbackAccuracy {
  const groups = Object.fromEntries(
    GROUPS.map((group) => [group, emptyGroup()]),
  ) as Record<NameFallbackGroupName, NameFallbackGroup>;
  const groupedExamples = Object.fromEntries(
    GROUPS.map((group) => [group, [] as NameFallbackExample[]]),
  ) as Record<NameFallbackGroupName, NameFallbackExample[]>;
  const neutralExamples: NameFallbackExample[] = [];
  const fallbackDisagreements: NameFallbackDisagreement[] = [];

  for (const example of examples) {
    if (
      typeof example.entry?.id !== "string" ||
      example.entry.id.trim() === ""
    ) {
      throw new TypeError("entry.id must be a non-empty string");
    }
    const neutralEntry: IndexEntry = {
      ...structuredClone(example.entry),
      name: "Generic utility",
    };
    delete neutralEntry.tasks;
    const neutralExample: NameFallbackExample = {
      entry: neutralEntry,
      ...(example.tasks === undefined
        ? {}
        : { tasks: structuredClone(example.tasks) }),
    };
    const neutralPrediction = taskPrediction(neutralEntry);
    const groupName = classify(example, neutralPrediction);
    groupedExamples[groupName].push(example);
    neutralExamples.push(neutralExample);

    const fullPrediction = taskPrediction(example.entry);
    if (!sameTasks(fullPrediction, neutralPrediction)) {
      fallbackDisagreements.push({
        id: example.entry.id,
        fullEntry: fullPrediction,
        neutralName: neutralPrediction,
        labelStatus: labelStatus(example.tasks, fullPrediction),
      });
    }
  }

  for (const groupName of GROUPS) {
    const selected = groupedExamples[groupName];
    const selectedNeutral = selected.map((example) => {
      const entry: IndexEntry = {
        ...structuredClone(example.entry),
        name: "Generic utility",
      };
      delete entry.tasks;
      return {
        entry,
        ...(example.tasks === undefined ? {} : { tasks: example.tasks }),
      };
    });
    groups[groupName] = {
      listings: selected.length,
      fullEntry: taskOutcome(selected),
      neutralName: taskOutcome(selectedNeutral),
    };
  }

  const completeSample: NameFallbackGroup = {
    listings: examples.length,
    fullEntry: taskOutcome(examples),
    neutralName: taskOutcome(neutralExamples),
  };
  const reconciliation = {
    groupListings: GROUPS.reduce(
      (sum, group) => sum + groups[group].listings,
      0,
    ),
    fullEntry: emptyOutcome(),
    neutralName: emptyOutcome(),
  };
  for (const groupName of GROUPS) {
    for (const outcome of [
      "correct",
      "incorrect",
      "abstentions",
      "unlabelled",
    ] as const) {
      reconciliation.fullEntry[outcome] += groups[groupName].fullEntry[outcome];
      reconciliation.neutralName[outcome] +=
        groups[groupName].neutralName[outcome];
    }
  }

  return {
    sampleSize: examples.length,
    groups,
    completeSample,
    fallbackDisagreements,
    reconciliation,
    validationBasis: "supplied-labelled-entries-only",
  };
}
