import type { FieldOrigin, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const INPUT_OUTPUT_EXAMPLE_KINDS = [
  "input-then-output",
  "output-then-input",
  "explicit-conversion",
  "input-only",
  "two-unrelated-examples",
  "source-stated",
] as const;

export type InputOutputExampleKind =
  (typeof INPUT_OUTPUT_EXAMPLE_KINDS)[number];

export type InputOutputExampleOutcome =
  | "pass-task"
  | "pass-abstention"
  | "pass-stated"
  | "reversed"
  | "omitted"
  | "unrelated-extra"
  | "reversed-and-extra"
  | "stated-broken";

export type InputOutputExampleFixture = {
  id: string;
  kind: InputOutputExampleKind;
  entry: IndexEntry;
  acceptableTasks?: Task[];
  reversedTasks?: Task[];
  allowAbstention?: boolean;
  note?: string;
};

export type InputOutputExampleResult = {
  id: string;
  kind: InputOutputExampleKind;
  outcome: InputOutputExampleOutcome;
  passed: boolean;
  predictedTasks: Task[];
  predictedOrigin?: FieldOrigin;
  acceptableTasks: Task[];
  acceptableTasksMatched: Task[];
  reversedTasksFound: Task[];
  extraTasks: Task[];
  omittedExpectedTasks: Task[];
  statedPreserved: boolean;
  name: string;
  description?: string;
  note?: string;
};

export type FailingFixtureReview = {
  id: string;
  kind: InputOutputExampleKind;
  outcome: InputOutputExampleOutcome;
  name: string;
  description?: string;
  predictedTasks: Task[];
  acceptableTasks: Task[];
  reversedTasksFound: Task[];
  extraTasks: Task[];
  omittedExpectedTasks: Task[];
  note?: string;
};

export type InputOutputExampleKindSummary = {
  total: number;
  passed: number;
  failed: number;
  reversed: number;
  omitted: number;
  unrelatedExtra: number;
  statedPreserved: number;
};

export type InputOutputExampleEvaluationReport = {
  validationBasis: "reviewed-offline-fixtures-only";
  evidenceKind: "synthetic-diagnostic-not-real-accuracy";
  realAccuracyClaimed: false;
  inferenceRulesChanged: false;
  liveListingsFetched: false;
  holdPendingIssue: "#183";
  totalFixtures: number;
  counts: {
    passed: number;
    passedTask: number;
    passedAbstention: number;
    passedStated: number;
    failed: number;
    reversed: number;
    omitted: number;
    unrelatedExtra: number;
    reversedAndExtra: number;
    statedBroken: number;
    statedPreserved: number;
  };
  byKind: Record<InputOutputExampleKind, InputOutputExampleKindSummary>;
  failingFixtureIds: {
    all: string[];
    reversed: string[];
    omitted: string[];
    unrelatedExtra: string[];
    statedBroken: string[];
  };
  failingFixtures: FailingFixtureReview[];
  fixtureResults: InputOutputExampleResult[];
};

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function taskKey(task: Task): string {
  return `${normalizeText(task.verb)}\u0000${normalizeText(task.object)}`;
}

function cloneTasks(tasks: readonly Task[] | undefined): Task[] {
  return (tasks ?? []).map((task) => ({
    verb: task.verb,
    object: task.object,
  }));
}

function sameExactTaskList(
  left: readonly Task[],
  right: readonly Task[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every((task, index) => {
    const other = right[index];
    return (
      other !== undefined &&
      task.verb === other.verb &&
      task.object === other.object
    );
  });
}

function emptyKindSummary(): InputOutputExampleKindSummary {
  return {
    total: 0,
    passed: 0,
    failed: 0,
    reversed: 0,
    omitted: 0,
    unrelatedExtra: 0,
    statedPreserved: 0,
  };
}

function validateTaskList(
  tasks: unknown,
  field: string,
  fixtureId: string,
): Task[] {
  if (!Array.isArray(tasks)) {
    throw new TypeError(`${field} must be an array for ${fixtureId}`);
  }
  return tasks.map((item, index) => {
    if (
      typeof item !== "object" ||
      item === null ||
      Array.isArray(item) ||
      typeof (item as Task).verb !== "string" ||
      (item as Task).verb.trim().length === 0 ||
      typeof (item as Task).object !== "string" ||
      (item as Task).object.trim().length === 0
    ) {
      throw new TypeError(
        `${field}[${index}] must have non-empty verb and object strings for ${fixtureId}`,
      );
    }
    return { verb: (item as Task).verb, object: (item as Task).object };
  });
}

function validateFixture(
  fixture: InputOutputExampleFixture,
  seen: Set<string>,
): {
  acceptableTasks: Task[];
  reversedTasks: Task[];
  allowAbstention: boolean;
} {
  if (
    typeof fixture !== "object" ||
    fixture === null ||
    Array.isArray(fixture)
  ) {
    throw new TypeError("fixture must be an object");
  }
  if (typeof fixture.id !== "string" || fixture.id.trim().length === 0) {
    throw new TypeError("fixture.id must be a non-empty string");
  }
  if (seen.has(fixture.id)) {
    throw new TypeError(`duplicate fixture id: ${fixture.id}`);
  }
  seen.add(fixture.id);

  if (!INPUT_OUTPUT_EXAMPLE_KINDS.includes(fixture.kind)) {
    throw new TypeError(
      `unsupported fixture kind for ${fixture.id}: ${String(fixture.kind)}`,
    );
  }
  if (
    typeof fixture.entry !== "object" ||
    fixture.entry === null ||
    Array.isArray(fixture.entry)
  ) {
    throw new TypeError(`fixture.entry must be an object for ${fixture.id}`);
  }
  if (fixture.entry.id !== fixture.id) {
    throw new TypeError(`entry id mismatch for ${fixture.id}`);
  }
  if (
    typeof fixture.entry.name !== "string" ||
    fixture.entry.name.trim().length === 0
  ) {
    throw new TypeError(
      `entry.name must be a non-empty string for ${fixture.id}`,
    );
  }
  if (
    fixture.allowAbstention !== undefined &&
    typeof fixture.allowAbstention !== "boolean"
  ) {
    throw new TypeError(`allowAbstention must be a boolean for ${fixture.id}`);
  }

  const acceptableTasks =
    fixture.acceptableTasks === undefined
      ? []
      : validateTaskList(
          fixture.acceptableTasks,
          "acceptableTasks",
          fixture.id,
        );
  const reversedTasks =
    fixture.reversedTasks === undefined
      ? []
      : validateTaskList(fixture.reversedTasks, "reversedTasks", fixture.id);
  const allowAbstention = fixture.allowAbstention ?? false;

  const acceptableKeys = new Set(acceptableTasks.map(taskKey));
  for (const reversed of reversedTasks) {
    if (acceptableKeys.has(taskKey(reversed))) {
      throw new TypeError(
        `acceptableTasks and reversedTasks overlap for ${fixture.id}`,
      );
    }
  }

  if (
    fixture.entry.tasks?.origin !== "stated" &&
    acceptableTasks.length === 0 &&
    !allowAbstention
  ) {
    throw new TypeError(
      `fixture ${fixture.id} must supply acceptableTasks or allowAbstention`,
    );
  }

  return { acceptableTasks, reversedTasks, allowAbstention };
}

/**
 * Offline diagnostic evaluating existing `inferFields` behaviour on listings
 * whose descriptions contain labelled input and output examples. Does not edit
 * shared inference rules, fetch listings, or claim accuracy on real listings.
 */
export function evaluateInputOutputExamples(
  fixtures: readonly InputOutputExampleFixture[],
): InputOutputExampleEvaluationReport {
  const seen = new Set<string>();
  const byKind: Record<InputOutputExampleKind, InputOutputExampleKindSummary> =
    {
      "input-then-output": emptyKindSummary(),
      "output-then-input": emptyKindSummary(),
      "explicit-conversion": emptyKindSummary(),
      "input-only": emptyKindSummary(),
      "two-unrelated-examples": emptyKindSummary(),
      "source-stated": emptyKindSummary(),
    };
  const counts: InputOutputExampleEvaluationReport["counts"] = {
    passed: 0,
    passedTask: 0,
    passedAbstention: 0,
    passedStated: 0,
    failed: 0,
    reversed: 0,
    omitted: 0,
    unrelatedExtra: 0,
    reversedAndExtra: 0,
    statedBroken: 0,
    statedPreserved: 0,
  };
  const failingFixtureIds: InputOutputExampleEvaluationReport["failingFixtureIds"] =
    {
      all: [],
      reversed: [],
      omitted: [],
      unrelatedExtra: [],
      statedBroken: [],
    };
  const failingFixtures: FailingFixtureReview[] = [];
  const fixtureResults: InputOutputExampleResult[] = [];

  for (const fixture of fixtures) {
    const { acceptableTasks, reversedTasks, allowAbstention } = validateFixture(
      fixture,
      seen,
    );
    const input = structuredClone(fixture.entry);
    const inferred = inferFields(input);
    const predictedTasks = cloneTasks(inferred.tasks?.value);
    const predictedOrigin = inferred.tasks?.origin;
    const isStated = fixture.entry.tasks?.origin === "stated";
    const statedPreserved =
      !isStated ||
      (inferred.tasks?.origin === "stated" &&
        sameExactTaskList(inferred.tasks.value, fixture.entry.tasks!.value));

    const acceptableKeys = new Set(acceptableTasks.map(taskKey));
    const reversedKeys = new Set(reversedTasks.map(taskKey));
    const predictedKeys = new Set(predictedTasks.map(taskKey));

    const acceptableTasksMatched = isStated
      ? []
      : predictedTasks.filter((task) => acceptableKeys.has(taskKey(task)));
    const reversedTasksFound = isStated
      ? []
      : predictedTasks.filter((task) => reversedKeys.has(taskKey(task)));
    const extraTasks = isStated
      ? []
      : predictedTasks.filter(
          (task) =>
            !acceptableKeys.has(taskKey(task)) &&
            !reversedKeys.has(taskKey(task)),
        );
    const omittedExpectedTasks =
      isStated || allowAbstention
        ? []
        : acceptableTasks.filter((task) => !predictedKeys.has(taskKey(task)));

    let outcome: InputOutputExampleOutcome;
    if (isStated) {
      outcome = statedPreserved ? "pass-stated" : "stated-broken";
    } else if (predictedTasks.length === 0) {
      outcome = allowAbstention ? "pass-abstention" : "omitted";
    } else if (reversedTasksFound.length > 0 && extraTasks.length > 0) {
      outcome = "reversed-and-extra";
    } else if (reversedTasksFound.length > 0) {
      outcome = "reversed";
    } else if (extraTasks.length > 0) {
      outcome = "unrelated-extra";
    } else {
      outcome = "pass-task";
    }

    const passed =
      outcome === "pass-task" ||
      outcome === "pass-abstention" ||
      outcome === "pass-stated";

    const kindSummary = byKind[fixture.kind];
    kindSummary.total++;

    if (passed) {
      counts.passed++;
      kindSummary.passed++;
      if (outcome === "pass-task") counts.passedTask++;
      if (outcome === "pass-abstention") counts.passedAbstention++;
      if (outcome === "pass-stated") {
        counts.passedStated++;
        counts.statedPreserved++;
        kindSummary.statedPreserved++;
      }
    } else {
      counts.failed++;
      kindSummary.failed++;
      failingFixtureIds.all.push(fixture.id);

      if (outcome === "reversed") {
        counts.reversed++;
        kindSummary.reversed++;
        failingFixtureIds.reversed.push(fixture.id);
      } else if (outcome === "omitted") {
        counts.omitted++;
        kindSummary.omitted++;
        failingFixtureIds.omitted.push(fixture.id);
      } else if (outcome === "unrelated-extra") {
        counts.unrelatedExtra++;
        kindSummary.unrelatedExtra++;
        failingFixtureIds.unrelatedExtra.push(fixture.id);
      } else if (outcome === "reversed-and-extra") {
        counts.reversedAndExtra++;
        kindSummary.reversed++;
        kindSummary.unrelatedExtra++;
        failingFixtureIds.reversed.push(fixture.id);
        failingFixtureIds.unrelatedExtra.push(fixture.id);
      } else if (outcome === "stated-broken") {
        counts.statedBroken++;
        failingFixtureIds.statedBroken.push(fixture.id);
      }

      failingFixtures.push({
        id: fixture.id,
        kind: fixture.kind,
        outcome,
        name: fixture.entry.name,
        ...(fixture.entry.description === undefined
          ? {}
          : { description: fixture.entry.description }),
        predictedTasks: cloneTasks(predictedTasks),
        acceptableTasks: cloneTasks(acceptableTasks),
        reversedTasksFound: cloneTasks(reversedTasksFound),
        extraTasks: cloneTasks(extraTasks),
        omittedExpectedTasks: cloneTasks(omittedExpectedTasks),
        ...(fixture.note === undefined ? {} : { note: fixture.note }),
      });
    }

    fixtureResults.push({
      id: fixture.id,
      kind: fixture.kind,
      outcome,
      passed,
      predictedTasks,
      ...(predictedOrigin === undefined ? {} : { predictedOrigin }),
      acceptableTasks,
      acceptableTasksMatched,
      reversedTasksFound,
      extraTasks,
      omittedExpectedTasks,
      statedPreserved,
      name: fixture.entry.name,
      ...(fixture.entry.description === undefined
        ? {}
        : { description: fixture.entry.description }),
      ...(fixture.note === undefined ? {} : { note: fixture.note }),
    });
  }

  return {
    validationBasis: "reviewed-offline-fixtures-only",
    evidenceKind: "synthetic-diagnostic-not-real-accuracy",
    realAccuracyClaimed: false,
    inferenceRulesChanged: false,
    liveListingsFetched: false,
    holdPendingIssue: "#183",
    totalFixtures: fixtures.length,
    counts,
    byKind,
    failingFixtureIds,
    failingFixtures,
    fixtureResults,
  };
}

function fixtureEntry(
  id: string,
  description: string,
  overrides: Partial<IndexEntry> = {},
): IndexEntry {
  return {
    id,
    name: "Format helper",
    kind: { value: "skill", origin: "stated" },
    description,
    sources: { value: ["synthetic"], origin: "stated" },
    sourceTags: ["formats"],
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

/**
 * Small reviewed offline fixture set covering labelled input/output examples
 * in either order, an explicit conversion, input-only examples, two unrelated
 * examples on one listing, and source-stated tasks.
 */
export function createReviewedInputOutputFixtures(): InputOutputExampleFixture[] {
  return [
    {
      id: "io-input-then-output-plain",
      kind: "input-then-output",
      entry: fixtureEntry(
        "io-input-then-output-plain",
        "Input: CSV rows. Output: JSON array.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      allowAbstention: false,
      note: "Labelled Input then Output with no sentence verb; expected to be omitted rather than reversed.",
    },
    {
      id: "io-output-then-input-plain",
      kind: "output-then-input",
      entry: fixtureEntry(
        "io-output-then-input-plain",
        "Output: JSON array. Input: CSV rows.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      allowAbstention: false,
      note: "Labelled Output then Input with no sentence verb; checks order does not reverse the task.",
    },
    {
      id: "io-output-then-input-explicit-verb",
      kind: "output-then-input",
      entry: fixtureEntry(
        "io-output-then-input-explicit-verb",
        "Output: JSON array. Input: CSV rows.\nConvert CSV to JSON.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      allowAbstention: false,
      note: "Output precedes Input, followed by an explicit sentence naming CSV to JSON.",
    },
    {
      id: "explicit-conversion-csv-to-json",
      kind: "explicit-conversion",
      entry: fixtureEntry(
        "explicit-conversion-csv-to-json",
        "Converts CSV to JSON.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      allowAbstention: false,
      note: "Baseline single explicitly stated conversion sentence.",
    },
    {
      id: "input-only-example-plain",
      kind: "input-only",
      entry: fixtureEntry(
        "input-only-example-plain",
        "Input: raw sales CSV file.",
      ),
      allowAbstention: true,
      note: "Input-only example without output or task sentence should abstain.",
    },
    {
      id: "input-only-example-with-verb",
      kind: "input-only",
      entry: fixtureEntry(
        "input-only-example-with-verb",
        "Input: CSV rows.\nCheck schema.",
      ),
      allowAbstention: true,
      note: "Input-only listing with a separate imperative line; verifies extra tasks are reported distinctly.",
    },
    {
      id: "two-unrelated-examples-plain",
      kind: "two-unrelated-examples",
      entry: fixtureEntry(
        "two-unrelated-examples-plain",
        "Input: CSV rows. Output: JSON array. Example 2: Input: Audio clip. Output: Text transcript.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      allowAbstention: true,
      note: "Two unrelated labelled examples with no sentence verbs; abstention is acceptable.",
    },
    {
      id: "two-unrelated-examples-with-verbs",
      kind: "two-unrelated-examples",
      entry: fixtureEntry(
        "two-unrelated-examples-with-verbs",
        "Input: CSV rows. Output: JSON array.\nConvert CSV to JSON.\nExample 2: Input: Dependencies. Output: Audit report.\nAudit dependencies.",
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      allowAbstention: false,
      note: "Two unrelated examples where the second sentence adds an unrelated extra task.",
    },
    {
      id: "source-stated-output-before-input",
      kind: "source-stated",
      entry: fixtureEntry(
        "source-stated-output-before-input",
        "Output: CSV rows. Input: JSON array. Converts JSON to CSV.",
        {
          tasks: {
            value: [{ verb: "convert", object: "CSV to JSON" }],
            origin: "stated",
          },
        },
      ),
      acceptableTasks: [{ verb: "convert", object: "CSV to JSON" }],
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
      note: "Source-stated task must survive enrichment even when description reverses the direction.",
    },
  ];
}
