import type { FieldOrigin, IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";

export const EXAMPLE_CODE_SCENARIOS = [
  "fenced-after",
  "fenced-before",
  "inline-real-object",
  "example-only",
  "source-stated-tasks",
] as const;

export type ExampleCodeScenario = (typeof EXAMPLE_CODE_SCENARIOS)[number];
export type ExampleCodeOutcome = "correct" | "wrong" | "abstained";
export type ExampleCodePairStatus =
  "compared" | "unlabelled" | "excluded-stated";

export type ExampleCodePair = {
  id: string;
  scenario: ExampleCodeScenario;
  plain: IndexEntry;
  withExample: IndexEntry;
  expectedTasks?: Task[];
};

export type ExampleCodePairDetail = {
  id: string;
  scenario: ExampleCodeScenario;
  status: ExampleCodePairStatus;
  plainTasks: Task[];
  withExampleTasks: Task[];
  plainOrigin?: FieldOrigin;
  withExampleOrigin?: FieldOrigin;
  plainOutcome?: ExampleCodeOutcome;
  withExampleOutcome?: ExampleCodeOutcome;
  newlyWrongTasks: Task[];
  lostExpectedTasks: Task[];
  statedPreserved: boolean;
  sourceTagsPreserved: boolean;
};

export type ExampleCodeOutcomeCounts = {
  correct: number;
  wrong: number;
  abstained: number;
  unlabelled: number;
  statedExcluded: number;
};

export type ExampleCodeTransitions = {
  newlyIntroducedWrong: string[];
  lostCorrect: string[];
  lostCorrectToWrong: string[];
  lostCorrectToAbstention: string[];
  plainAbstentions: string[];
  withExampleAbstentions: string[];
  newAbstentions: string[];
  improvedToCorrect: string[];
  unchangedCorrect: string[];
  unchangedWrong: string[];
  unchangedAbstained: string[];
};

export type ExampleCodeScenarioSummary = {
  total: number;
  labelled: number;
  unlabelled: number;
  statedExcluded: number;
  statedTasksPreserved: number;
  newlyIntroducedWrong: string[];
  lostCorrect: string[];
  plainAbstentions: string[];
  withExampleAbstentions: string[];
};

export type ExampleCodeEvaluationReport = {
  validationBasis: "synthetic-paired-diagnostic";
  evidenceKind: "synthetic-diagnostic-not-real-accuracy";
  realAccuracyClaimed: false;
  inferenceRulesChanged: false;
  liveListingsFetched: false;
  totalPairs: number;
  labelledPairs: number;
  unlabelledPairs: number;
  statedPairs: number;
  statedTasksPreserved: number;
  statedTasksBroken: string[];
  sourceTagsPreserved: number;
  sourceTagsBroken: string[];
  measureInference: {
    plain: ReturnType<typeof measureInference>;
    withExample: ReturnType<typeof measureInference>;
  };
  outcomes: {
    plain: ExampleCodeOutcomeCounts;
    withExample: ExampleCodeOutcomeCounts;
  };
  transitions: ExampleCodeTransitions;
  byScenario: Record<ExampleCodeScenario, ExampleCodeScenarioSummary>;
  pairDetails: ExampleCodePairDetail[];
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

function taskKey(task: Task): string {
  return `${task.verb.trim().toLowerCase()}\u0000${task.object.trim().toLowerCase()}`;
}

function cloneTasks(tasks: readonly Task[] | undefined): Task[] {
  return (tasks ?? []).map((task) => ({
    verb: task.verb,
    object: task.object,
  }));
}

function sameTasks(left: readonly Task[], right: readonly Task[]): boolean {
  if (left.length !== right.length) return false;
  const a = left.map(canonical).sort();
  const b = right.map(canonical).sort();
  return a.every((value, index) => value === b[index]);
}

function emptyOutcomeCounts(): ExampleCodeOutcomeCounts {
  return {
    correct: 0,
    wrong: 0,
    abstained: 0,
    unlabelled: 0,
    statedExcluded: 0,
  };
}

function emptyTransitions(): ExampleCodeTransitions {
  return {
    newlyIntroducedWrong: [],
    lostCorrect: [],
    lostCorrectToWrong: [],
    lostCorrectToAbstention: [],
    plainAbstentions: [],
    withExampleAbstentions: [],
    newAbstentions: [],
    improvedToCorrect: [],
    unchangedCorrect: [],
    unchangedWrong: [],
    unchangedAbstained: [],
  };
}

function emptyScenarioSummary(): ExampleCodeScenarioSummary {
  return {
    total: 0,
    labelled: 0,
    unlabelled: 0,
    statedExcluded: 0,
    statedTasksPreserved: 0,
    newlyIntroducedWrong: [],
    lostCorrect: [],
    plainAbstentions: [],
    withExampleAbstentions: [],
  };
}

function validateTaskList(tasks: unknown, id: string): void {
  if (!Array.isArray(tasks)) {
    throw new TypeError(`expectedTasks must be an array for ${id}`);
  }
  for (let index = 0; index < tasks.length; index++) {
    const task = tasks[index];
    if (
      typeof task !== "object" ||
      task === null ||
      Array.isArray(task) ||
      typeof (task as Task).verb !== "string" ||
      (task as Task).verb.trim().length === 0 ||
      typeof (task as Task).object !== "string" ||
      (task as Task).object.trim().length === 0
    ) {
      throw new TypeError(
        `expectedTasks[${index}] must have non-empty verb and object strings for ${id}`,
      );
    }
  }
}

function validatePair(pair: ExampleCodePair, seen: Set<string>): void {
  if (typeof pair !== "object" || pair === null || Array.isArray(pair)) {
    throw new TypeError("pair must be an object");
  }
  if (typeof pair.id !== "string" || pair.id.trim().length === 0) {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  seen.add(pair.id);
  if (!EXAMPLE_CODE_SCENARIOS.includes(pair.scenario)) {
    throw new TypeError(
      `unsupported scenario for ${pair.id}: ${String(pair.scenario)}`,
    );
  }
  if (
    typeof pair.plain !== "object" ||
    pair.plain === null ||
    typeof pair.withExample !== "object" ||
    pair.withExample === null
  ) {
    throw new TypeError(
      `pair ${pair.id} must include plain and withExample entries`,
    );
  }
  if (pair.plain.id !== pair.id || pair.withExample.id !== pair.id) {
    throw new TypeError(`paired entry id mismatch for ${pair.id}`);
  }
  if (pair.expectedTasks !== undefined) {
    validateTaskList(pair.expectedTasks, pair.id);
  }
}

function outcomeFromMeasure(
  entry: IndexEntry,
  expectedTasks: readonly Task[],
): ExampleCodeOutcome {
  const measured = measureInference([
    { entry: structuredClone(entry), tasks: cloneTasks(expectedTasks) },
  ]).tasks;
  if (measured.correct === 1) return "correct";
  if (measured.wrong === 1) return "wrong";
  return "abstained";
}

function isStatedTaskPreserved(
  original: IndexEntry,
  inferred: IndexEntry,
): boolean {
  if (original.tasks?.origin !== "stated") return true;
  return (
    inferred.tasks?.origin === "stated" &&
    sameTasks(inferred.tasks.value, original.tasks.value)
  );
}

/**
 * Evaluates how example code blocks and inline code snippets in listing
 * descriptions affect rule-based task inference using existing `inferFields`
 * and `measureInference` without altering shared inference rules or fetching
 * listings. Outputs are explicitly marked as synthetic diagnostics, separate
 * from real hand-sorted accuracy evidence.
 */
export function evaluateExampleCodeBlocks(
  pairs: readonly ExampleCodePair[],
): ExampleCodeEvaluationReport {
  const seen = new Set<string>();
  const byScenario: Record<ExampleCodeScenario, ExampleCodeScenarioSummary> = {
    "fenced-after": emptyScenarioSummary(),
    "fenced-before": emptyScenarioSummary(),
    "inline-real-object": emptyScenarioSummary(),
    "example-only": emptyScenarioSummary(),
    "source-stated-tasks": emptyScenarioSummary(),
  };
  const outcomes = {
    plain: emptyOutcomeCounts(),
    withExample: emptyOutcomeCounts(),
  };
  const transitions = emptyTransitions();
  const pairDetails: ExampleCodePairDetail[] = [];
  const plainForMeasure: Array<{ entry: IndexEntry; tasks: Task[] }> = [];
  const withExampleForMeasure: Array<{ entry: IndexEntry; tasks: Task[] }> = [];
  const statedTasksBroken: string[] = [];
  const sourceTagsBroken: string[] = [];

  let labelledPairs = 0;
  let unlabelledPairs = 0;
  let statedPairs = 0;
  let statedTasksPreserved = 0;
  let sourceTagsPreserved = 0;

  for (const pair of pairs) {
    validatePair(pair, seen);
    const plainInput = structuredClone(pair.plain);
    const withExampleInput = structuredClone(pair.withExample);
    const plainInferred = inferFields(plainInput);
    const withExampleInferred = inferFields(withExampleInput);
    const plainTasks = cloneTasks(plainInferred.tasks?.value);
    const withExampleTasks = cloneTasks(withExampleInferred.tasks?.value);
    const plainOrigin = plainInferred.tasks?.origin;
    const withExampleOrigin = withExampleInferred.tasks?.origin;

    const statedPreserved =
      isStatedTaskPreserved(pair.plain, plainInferred) &&
      isStatedTaskPreserved(pair.withExample, withExampleInferred);
    const tagsPreserved =
      canonical(plainInferred.sourceTags) ===
        canonical(pair.plain.sourceTags) &&
      canonical(withExampleInferred.sourceTags) ===
        canonical(pair.withExample.sourceTags);
    if (tagsPreserved) sourceTagsPreserved++;
    else sourceTagsBroken.push(pair.id);

    const scenarioSummary = byScenario[pair.scenario];
    scenarioSummary.total++;

    const hasStatedTasks =
      pair.plain.tasks?.origin === "stated" ||
      pair.withExample.tasks?.origin === "stated";

    if (hasStatedTasks) {
      statedPairs++;
      scenarioSummary.statedExcluded++;
      outcomes.plain.statedExcluded++;
      outcomes.withExample.statedExcluded++;
      if (statedPreserved) {
        statedTasksPreserved++;
        scenarioSummary.statedTasksPreserved++;
      } else {
        statedTasksBroken.push(pair.id);
      }
      pairDetails.push({
        id: pair.id,
        scenario: pair.scenario,
        status: "excluded-stated",
        plainTasks,
        withExampleTasks,
        plainOrigin,
        withExampleOrigin,
        newlyWrongTasks: [],
        lostExpectedTasks: [],
        statedPreserved,
        sourceTagsPreserved: tagsPreserved,
      });
      continue;
    }

    if (pair.expectedTasks === undefined) {
      unlabelledPairs++;
      scenarioSummary.unlabelled++;
      outcomes.plain.unlabelled++;
      outcomes.withExample.unlabelled++;
      pairDetails.push({
        id: pair.id,
        scenario: pair.scenario,
        status: "unlabelled",
        plainTasks,
        withExampleTasks,
        plainOrigin,
        withExampleOrigin,
        newlyWrongTasks: [],
        lostExpectedTasks: [],
        statedPreserved,
        sourceTagsPreserved: tagsPreserved,
      });
      continue;
    }

    labelledPairs++;
    scenarioSummary.labelled++;

    plainForMeasure.push({
      entry: structuredClone(pair.plain),
      tasks: cloneTasks(pair.expectedTasks),
    });
    withExampleForMeasure.push({
      entry: structuredClone(pair.withExample),
      tasks: cloneTasks(pair.expectedTasks),
    });

    const plainOutcome = outcomeFromMeasure(pair.plain, pair.expectedTasks);
    const withExampleOutcome = outcomeFromMeasure(
      pair.withExample,
      pair.expectedTasks,
    );

    outcomes.plain[plainOutcome]++;
    outcomes.withExample[withExampleOutcome]++;

    const plainKeys = new Set(plainTasks.map(taskKey));
    const withExampleKeys = new Set(withExampleTasks.map(taskKey));
    const expectedKeys = new Set(pair.expectedTasks.map(taskKey));

    const newlyWrongTasks = withExampleTasks.filter(
      (task) =>
        !plainKeys.has(taskKey(task)) && !expectedKeys.has(taskKey(task)),
    );
    const lostExpectedTasks = pair.expectedTasks.filter(
      (task) =>
        plainKeys.has(taskKey(task)) && !withExampleKeys.has(taskKey(task)),
    );

    if (plainOutcome === "abstained") {
      transitions.plainAbstentions.push(pair.id);
      scenarioSummary.plainAbstentions.push(pair.id);
    }
    if (withExampleOutcome === "abstained") {
      transitions.withExampleAbstentions.push(pair.id);
      scenarioSummary.withExampleAbstentions.push(pair.id);
    }
    if (plainOutcome !== "abstained" && withExampleOutcome === "abstained") {
      transitions.newAbstentions.push(pair.id);
    }
    if (plainOutcome !== "wrong" && withExampleOutcome === "wrong") {
      transitions.newlyIntroducedWrong.push(pair.id);
      scenarioSummary.newlyIntroducedWrong.push(pair.id);
    }
    if (plainOutcome === "correct" && withExampleOutcome !== "correct") {
      transitions.lostCorrect.push(pair.id);
      scenarioSummary.lostCorrect.push(pair.id);
      if (withExampleOutcome === "wrong") {
        transitions.lostCorrectToWrong.push(pair.id);
      } else {
        transitions.lostCorrectToAbstention.push(pair.id);
      }
    } else if (plainOutcome !== "correct" && withExampleOutcome === "correct") {
      transitions.improvedToCorrect.push(pair.id);
    } else if (plainOutcome === "correct" && withExampleOutcome === "correct") {
      transitions.unchangedCorrect.push(pair.id);
    } else if (plainOutcome === "wrong" && withExampleOutcome === "wrong") {
      transitions.unchangedWrong.push(pair.id);
    } else if (
      plainOutcome === "abstained" &&
      withExampleOutcome === "abstained"
    ) {
      transitions.unchangedAbstained.push(pair.id);
    }

    pairDetails.push({
      id: pair.id,
      scenario: pair.scenario,
      status: "compared",
      plainTasks,
      withExampleTasks,
      plainOrigin,
      withExampleOrigin,
      plainOutcome,
      withExampleOutcome,
      newlyWrongTasks,
      lostExpectedTasks,
      statedPreserved,
      sourceTagsPreserved: tagsPreserved,
    });
  }

  return {
    validationBasis: "synthetic-paired-diagnostic",
    evidenceKind: "synthetic-diagnostic-not-real-accuracy",
    realAccuracyClaimed: false,
    inferenceRulesChanged: false,
    liveListingsFetched: false,
    totalPairs: pairs.length,
    labelledPairs,
    unlabelledPairs,
    statedPairs,
    statedTasksPreserved,
    statedTasksBroken,
    sourceTagsPreserved,
    sourceTagsBroken,
    measureInference: {
      plain: measureInference(plainForMeasure),
      withExample: measureInference(withExampleForMeasure),
    },
    outcomes,
    transitions,
    byScenario,
    pairDetails,
  };
}

function syntheticEntry(
  id: string,
  description: string,
  overrides: Partial<IndexEntry> = {},
): IndexEntry {
  return {
    id,
    name: "Document helper",
    kind: { value: "skill", origin: "stated" },
    description,
    sources: { value: ["synthetic"], origin: "stated" },
    sourceTags: ["documents"],
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

/**
 * Returns synthetic offline pairs covering fenced examples after and before
 * descriptions, inline code naming the real object, example-only descriptions,
 * and source-stated tasks that must survive unchanged.
 */
export function createSyntheticExampleCodePairs(): ExampleCodePair[] {
  return [
    {
      id: "fenced-after-distractor",
      scenario: "fenced-after",
      plain: syntheticEntry(
        "fenced-after-distractor",
        "Converts a PDF to text.",
      ),
      withExample: syntheticEntry(
        "fenced-after-distractor",
        "Converts a PDF to text.\n\n```sh\n# example.\nAudit dependencies.\n```",
      ),
      expectedTasks: [{ verb: "convert", object: "a PDF to text" }],
    },
    {
      id: "fenced-before-distractor",
      scenario: "fenced-before",
      plain: syntheticEntry(
        "fenced-before-distractor",
        "Converts a PDF to text.",
      ),
      withExample: syntheticEntry(
        "fenced-before-distractor",
        "```sh\n# example.\nAudit dependencies.\n```\n\nConverts a PDF to text.",
      ),
      expectedTasks: [{ verb: "convert", object: "a PDF to text" }],
    },
    {
      id: "inline-real-object",
      scenario: "inline-real-object",
      plain: syntheticEntry(
        "inline-real-object",
        "Converts config.json to YAML.",
      ),
      withExample: syntheticEntry(
        "inline-real-object",
        "Converts `config.json` to YAML.",
      ),
      expectedTasks: [{ verb: "convert", object: "config.json to YAML" }],
    },
    {
      id: "example-only-description",
      scenario: "example-only",
      plain: syntheticEntry(
        "example-only-description",
        "Converts a PDF to text.",
      ),
      withExample: syntheticEntry(
        "example-only-description",
        "```sh\n# example.\nAudit dependencies.\n```",
      ),
      expectedTasks: [{ verb: "convert", object: "a PDF to text" }],
    },
    {
      id: "source-stated-tasks-survive",
      scenario: "source-stated-tasks",
      plain: syntheticEntry(
        "source-stated-tasks-survive",
        "Converts a PDF to text.",
        {
          tasks: {
            value: [{ verb: "convert", object: "a PDF to text" }],
            origin: "stated",
          },
        },
      ),
      withExample: syntheticEntry(
        "source-stated-tasks-survive",
        "Converts a PDF to text.\n\n```sh\n# example.\nAudit dependencies.\n```",
        {
          tasks: {
            value: [{ verb: "convert", object: "a PDF to text" }],
            origin: "stated",
          },
        },
      ),
      expectedTasks: [{ verb: "convert", object: "a PDF to text" }],
    },
  ];
}
