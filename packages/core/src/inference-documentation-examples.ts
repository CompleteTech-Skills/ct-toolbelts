import type { Category, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export const DOCUMENTATION_EXAMPLE_KINDS = [
  "fenced-command",
  "inline-code",
  "preformatted-example",
  "technical-term",
  "stated-control",
  "other",
] as const;

export type DocumentationExampleKind =
  (typeof DOCUMENTATION_EXAMPLE_KINDS)[number];

export const DOCUMENTATION_EXAMPLE_POLARITIES = [
  "distractor",
  "positive",
  "control",
] as const;

export type DocumentationExamplePolarity =
  (typeof DOCUMENTATION_EXAMPLE_POLARITIES)[number];

export type DocumentationExamplePair = {
  id: string;
  exampleKind: DocumentationExampleKind;
  polarity?: DocumentationExamplePolarity;
  baseline: IndexEntry;
  withExample: IndexEntry;
  category?: Category;
  tasks?: Task[];
};

export type ComparisonStatus =
  "compared" | "excluded-stated" | "excluded-missing-reference";

export type TaskPairEvaluation = {
  status: ComparisonStatus;
  baselineTasks: Task[];
  withExampleTasks: Task[];
  extraTasks: Task[];
  vanishedTasks: Task[];
  intendedTasks: Task[];
  intendedTaskPresentInBaseline: boolean | null;
  intendedTaskPresentWithExample: boolean | null;
  intendedTaskVanished: boolean;
  baselineAbstained: boolean;
  withExampleAbstained: boolean;
  baselineStatedPreserved: boolean;
  withExampleStatedPreserved: boolean;
  error: boolean;
};

export type CategoryPairEvaluation = {
  status: ComparisonStatus;
  baselineCategory?: Category;
  withExampleCategory?: Category;
  intendedCategory?: Category;
  extraCategory?: Category;
  categoryChanged: boolean;
  baselineAbstained: boolean;
  withExampleAbstained: boolean;
  baselineStatedPreserved: boolean;
  withExampleStatedPreserved: boolean;
  error: boolean;
};

export type DocumentationExamplePairReport = {
  id: string;
  exampleKind: DocumentationExampleKind;
  polarity: DocumentationExamplePolarity;
  tasks: TaskPairEvaluation;
  category: CategoryPairEvaluation;
};

export type TaskSummary = {
  compared: number;
  statedExcluded: number;
  missingReference: number;
  baselineAbstentions: number;
  withExampleAbstentions: number;
  extraTaskPairs: number;
  intendedTaskVanishedPairs: number;
  errorPairs: number;
  statedPreservedPairs: number;
};

export type CategorySummary = {
  compared: number;
  statedExcluded: number;
  missingReference: number;
  baselineAbstentions: number;
  withExampleAbstentions: number;
  extraCategoryPairs: number;
  changedPairs: number;
  errorPairs: number;
  statedPreservedPairs: number;
};

export type DocumentationExampleSummary = {
  totalPairs: number;
  byKind: Record<DocumentationExampleKind, number>;
  byPolarity: Record<DocumentationExamplePolarity, number>;
  tasks: TaskSummary;
  category: CategorySummary;
};

export type DocumentationExampleReport = {
  validationBasis: "offline-synthetic-documentation-example-pairs";
  liveListingsClaimed: false;
  inferenceRulesChanged: false;
  summary: DocumentationExampleSummary;
  pairs: DocumentationExamplePairReport[];
};

function normalizeTaskKey(task: Task): string {
  return `${task.verb.trim().toLowerCase()}\u0000${task.object.trim().toLowerCase()}`;
}

function sameTaskSet(a: readonly Task[], b: readonly Task[]): boolean {
  if (a.length !== b.length) return false;
  const aKeys = a.map(normalizeTaskKey).sort();
  const bKeys = b.map(normalizeTaskKey).sort();
  return aKeys.every((key, index) => key === bKeys[index]);
}

function diffTasks(source: readonly Task[], against: readonly Task[]): Task[] {
  const existing = new Set(against.map(normalizeTaskKey));
  return source.filter((task) => !existing.has(normalizeTaskKey(task)));
}

function allTasksPresent(
  intended: readonly Task[],
  actual: readonly Task[],
): boolean {
  const actualKeys = new Set(actual.map(normalizeTaskKey));
  return intended.every((task) => actualKeys.has(normalizeTaskKey(task)));
}

function cloneTasks(tasks: readonly Task[] | undefined): Task[] {
  return (tasks ?? []).map((task) => ({
    verb: task.verb,
    object: task.object,
  }));
}

function isStatedPreserved(
  original: IndexEntry,
  inferred: IndexEntry,
  field: "category" | "tasks",
): boolean {
  const before = original[field];
  if (before?.origin !== "stated") return true;
  const after = inferred[field];
  return (
    after?.origin === "stated" &&
    JSON.stringify(after.value) === JSON.stringify(before.value)
  );
}

function validatePair(
  pair: DocumentationExamplePair,
  seenIds: Set<string>,
): void {
  if (!pair || typeof pair !== "object") {
    throw new TypeError("pair must be an object");
  }
  if (typeof pair.id !== "string" || pair.id.trim().length === 0) {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seenIds.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  if (!DOCUMENTATION_EXAMPLE_KINDS.includes(pair.exampleKind)) {
    throw new TypeError(`unsupported exampleKind: ${String(pair.exampleKind)}`);
  }
  if (
    pair.polarity !== undefined &&
    !DOCUMENTATION_EXAMPLE_POLARITIES.includes(pair.polarity)
  ) {
    throw new TypeError(`unsupported polarity: ${String(pair.polarity)}`);
  }
  if (!pair.baseline || typeof pair.baseline !== "object") {
    throw new TypeError(`pair ${pair.id} baseline must be an object`);
  }
  if (!pair.withExample || typeof pair.withExample !== "object") {
    throw new TypeError(`pair ${pair.id} withExample must be an object`);
  }
  seenIds.add(pair.id);
}

function emptyByKind(): Record<DocumentationExampleKind, number> {
  return {
    "fenced-command": 0,
    "inline-code": 0,
    "preformatted-example": 0,
    "technical-term": 0,
    "stated-control": 0,
    other: 0,
  };
}

function emptyByPolarity(): Record<DocumentationExamplePolarity, number> {
  return {
    distractor: 0,
    positive: 0,
    control: 0,
  };
}

function defaultPolarity(
  kind: DocumentationExampleKind,
): DocumentationExamplePolarity {
  if (kind === "technical-term") return "positive";
  if (kind === "stated-control") return "control";
  return "distractor";
}

function evaluateTasks(
  pair: DocumentationExamplePair,
  baselineInferred: IndexEntry,
  withExampleInferred: IndexEntry,
): TaskPairEvaluation {
  const baselineTasks = cloneTasks(baselineInferred.tasks?.value);
  const withExampleTasks = cloneTasks(withExampleInferred.tasks?.value);
  const intendedTasks = cloneTasks(pair.tasks);
  const baselineStated = pair.baseline.tasks?.origin === "stated";
  const withExampleStated = pair.withExample.tasks?.origin === "stated";
  const baselineStatedPreserved = isStatedPreserved(
    pair.baseline,
    baselineInferred,
    "tasks",
  );
  const withExampleStatedPreserved = isStatedPreserved(
    pair.withExample,
    withExampleInferred,
    "tasks",
  );
  const baselineAbstained = baselineTasks.length === 0;
  const withExampleAbstained = withExampleTasks.length === 0;
  const extraTasks = diffTasks(withExampleTasks, baselineTasks);
  const vanishedTasks = diffTasks(baselineTasks, withExampleTasks);

  if (baselineStated || withExampleStated) {
    return {
      status: "excluded-stated",
      baselineTasks,
      withExampleTasks,
      extraTasks,
      vanishedTasks,
      intendedTasks,
      intendedTaskPresentInBaseline: null,
      intendedTaskPresentWithExample: null,
      intendedTaskVanished: false,
      baselineAbstained,
      withExampleAbstained,
      baselineStatedPreserved,
      withExampleStatedPreserved,
      error: false,
    };
  }

  if (pair.tasks === undefined) {
    return {
      status: "excluded-missing-reference",
      baselineTasks,
      withExampleTasks,
      extraTasks,
      vanishedTasks,
      intendedTasks,
      intendedTaskPresentInBaseline: null,
      intendedTaskPresentWithExample: null,
      intendedTaskVanished: false,
      baselineAbstained,
      withExampleAbstained,
      baselineStatedPreserved,
      withExampleStatedPreserved,
      error: false,
    };
  }

  const intendedTaskPresentInBaseline = allTasksPresent(
    intendedTasks,
    baselineTasks,
  );
  const intendedTaskPresentWithExample = allTasksPresent(
    intendedTasks,
    withExampleTasks,
  );
  const baselineTaskKeys = new Set(baselineTasks.map(normalizeTaskKey));
  const withExampleTaskKeys = new Set(withExampleTasks.map(normalizeTaskKey));
  const intendedTaskVanished = intendedTasks.some((task) => {
    const key = normalizeTaskKey(task);
    return baselineTaskKeys.has(key) && !withExampleTaskKeys.has(key);
  });
  const error = !sameTaskSet(withExampleTasks, intendedTasks);

  return {
    status: "compared",
    baselineTasks,
    withExampleTasks,
    extraTasks,
    vanishedTasks,
    intendedTasks,
    intendedTaskPresentInBaseline,
    intendedTaskPresentWithExample,
    intendedTaskVanished,
    baselineAbstained,
    withExampleAbstained,
    baselineStatedPreserved,
    withExampleStatedPreserved,
    error,
  };
}

function evaluateCategory(
  pair: DocumentationExamplePair,
  baselineInferred: IndexEntry,
  withExampleInferred: IndexEntry,
): CategoryPairEvaluation {
  const baselineCategory = baselineInferred.category?.value;
  const withExampleCategory = withExampleInferred.category?.value;
  const baselineStated = pair.baseline.category?.origin === "stated";
  const withExampleStated = pair.withExample.category?.origin === "stated";
  const baselineStatedPreserved = isStatedPreserved(
    pair.baseline,
    baselineInferred,
    "category",
  );
  const withExampleStatedPreserved = isStatedPreserved(
    pair.withExample,
    withExampleInferred,
    "category",
  );
  const baselineAbstained =
    baselineCategory === undefined || baselineCategory === "other";
  const withExampleAbstained =
    withExampleCategory === undefined || withExampleCategory === "other";
  const categoryChanged = baselineCategory !== withExampleCategory;
  const extraCategory =
    withExampleCategory !== undefined &&
    withExampleCategory !== "other" &&
    withExampleCategory !== baselineCategory
      ? withExampleCategory
      : undefined;

  if (baselineStated || withExampleStated) {
    return {
      status: "excluded-stated",
      ...(baselineCategory !== undefined ? { baselineCategory } : {}),
      ...(withExampleCategory !== undefined ? { withExampleCategory } : {}),
      ...(pair.category !== undefined
        ? { intendedCategory: pair.category }
        : {}),
      ...(extraCategory !== undefined ? { extraCategory } : {}),
      categoryChanged,
      baselineAbstained,
      withExampleAbstained,
      baselineStatedPreserved,
      withExampleStatedPreserved,
      error: false,
    };
  }

  if (pair.category === undefined) {
    return {
      status: "excluded-missing-reference",
      ...(baselineCategory !== undefined ? { baselineCategory } : {}),
      ...(withExampleCategory !== undefined ? { withExampleCategory } : {}),
      ...(extraCategory !== undefined ? { extraCategory } : {}),
      categoryChanged,
      baselineAbstained,
      withExampleAbstained,
      baselineStatedPreserved,
      withExampleStatedPreserved,
      error: false,
    };
  }

  return {
    status: "compared",
    ...(baselineCategory !== undefined ? { baselineCategory } : {}),
    ...(withExampleCategory !== undefined ? { withExampleCategory } : {}),
    intendedCategory: pair.category,
    ...(extraCategory !== undefined ? { extraCategory } : {}),
    categoryChanged,
    baselineAbstained,
    withExampleAbstained,
    baselineStatedPreserved,
    withExampleStatedPreserved,
    error: withExampleCategory !== pair.category,
  };
}

/**
 * Measure false task and category matches caused by documentation examples
 * embedded in synthetic or supplied skill descriptions using the existing
 * `inferFields` function without changing any inference rules.
 */
export function measureDocumentationExampleEffects(
  pairs: readonly DocumentationExamplePair[],
): DocumentationExampleReport {
  const seenIds = new Set<string>();
  const byKind = emptyByKind();
  const byPolarity = emptyByPolarity();
  const taskSummary: TaskSummary = {
    compared: 0,
    statedExcluded: 0,
    missingReference: 0,
    baselineAbstentions: 0,
    withExampleAbstentions: 0,
    extraTaskPairs: 0,
    intendedTaskVanishedPairs: 0,
    errorPairs: 0,
    statedPreservedPairs: 0,
  };
  const categorySummary: CategorySummary = {
    compared: 0,
    statedExcluded: 0,
    missingReference: 0,
    baselineAbstentions: 0,
    withExampleAbstentions: 0,
    extraCategoryPairs: 0,
    changedPairs: 0,
    errorPairs: 0,
    statedPreservedPairs: 0,
  };
  const pairReports: DocumentationExamplePairReport[] = [];

  for (const pair of pairs) {
    validatePair(pair, seenIds);
    const polarity = pair.polarity ?? defaultPolarity(pair.exampleKind);
    byKind[pair.exampleKind] += 1;
    byPolarity[polarity] += 1;

    const baselineInferred = inferFields(structuredClone(pair.baseline));
    const withExampleInferred = inferFields(structuredClone(pair.withExample));

    const tasks = evaluateTasks(pair, baselineInferred, withExampleInferred);
    const category = evaluateCategory(
      pair,
      baselineInferred,
      withExampleInferred,
    );

    if (tasks.status === "excluded-stated") {
      taskSummary.statedExcluded += 1;
      if (tasks.baselineStatedPreserved && tasks.withExampleStatedPreserved) {
        taskSummary.statedPreservedPairs += 1;
      }
    } else if (tasks.status === "excluded-missing-reference") {
      taskSummary.missingReference += 1;
    } else {
      taskSummary.compared += 1;
      if (tasks.baselineAbstained) taskSummary.baselineAbstentions += 1;
      if (tasks.withExampleAbstained) taskSummary.withExampleAbstentions += 1;
      if (tasks.extraTasks.length > 0) taskSummary.extraTaskPairs += 1;
      if (tasks.intendedTaskVanished)
        taskSummary.intendedTaskVanishedPairs += 1;
      if (tasks.error) taskSummary.errorPairs += 1;
    }

    if (category.status === "excluded-stated") {
      categorySummary.statedExcluded += 1;
      if (
        category.baselineStatedPreserved &&
        category.withExampleStatedPreserved
      ) {
        categorySummary.statedPreservedPairs += 1;
      }
    } else if (category.status === "excluded-missing-reference") {
      categorySummary.missingReference += 1;
    } else {
      categorySummary.compared += 1;
      if (category.baselineAbstained) categorySummary.baselineAbstentions += 1;
      if (category.withExampleAbstained)
        categorySummary.withExampleAbstentions += 1;
      if (category.extraCategory !== undefined)
        categorySummary.extraCategoryPairs += 1;
      if (category.categoryChanged) categorySummary.changedPairs += 1;
      if (category.error) categorySummary.errorPairs += 1;
    }

    pairReports.push({
      id: pair.id,
      exampleKind: pair.exampleKind,
      polarity,
      tasks,
      category,
    });
  }

  return {
    validationBasis: "offline-synthetic-documentation-example-pairs",
    liveListingsClaimed: false,
    inferenceRulesChanged: false,
    summary: {
      totalPairs: pairs.length,
      byKind,
      byPolarity,
      tasks: taskSummary,
      category: categorySummary,
    },
    pairs: pairReports,
  };
}

function makeFixtureEntry(
  id: string,
  name: string,
  overrides: Partial<IndexEntry> = {},
): IndexEntry {
  return {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: {
      value: ["offline-synthetic-doc-example-fixture"],
      origin: "stated",
    },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

/**
 * Small, reproducible, hand-labelled offline fixture set demonstrating how
 * fenced command samples, inline code, preformatted examples, positive
 * code-formatted technical terms, stated-field controls, and abstentions
 * interact with the current `inferFields` rules.
 */
export function buildDocumentationExampleFixtures(): DocumentationExamplePair[] {
  return structuredClone([
    {
      id: "doc-fenced-extra-task-and-category",
      exampleKind: "fenced-command",
      polarity: "distractor",
      baseline: makeFixtureEntry(
        "doc-fenced-extra-task-and-category",
        "note helper",
        {
          description: "Write prose copy. Draft blog.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-fenced-extra-task-and-category",
        "note helper",
        {
          description: [
            "Write prose copy. Draft blog.",
            "```sh",
            "echo ready. Monitor kubernetes container cloud server terraform network.",
            "```",
          ].join("\n"),
        },
      ),
      category: "writing-and-content",
      tasks: [
        { verb: "write", object: "prose copy" },
        { verb: "draft", object: "blog" },
      ],
    },
    {
      id: "doc-fenced-intended-task-vanished",
      exampleKind: "fenced-command",
      polarity: "distractor",
      baseline: makeFixtureEntry(
        "doc-fenced-intended-task-vanished",
        "draft-release-notes",
        {
          description: "Helper for release announcements.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-fenced-intended-task-vanished",
        "draft-release-notes",
        {
          description: [
            "Helper for release announcements.",
            "```sh",
            "echo ok. Scan dependencies for vulnerabilities.",
            "```",
          ].join("\n"),
        },
      ),
      category: "writing-and-content",
      tasks: [{ verb: "draft", object: "release notes" }],
    },
    {
      id: "doc-inline-code-extra-category",
      exampleKind: "inline-code",
      polarity: "distractor",
      baseline: makeFixtureEntry(
        "doc-inline-code-extra-category",
        "copy helper",
        {
          description: "Write prose copy.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-inline-code-extra-category",
        "copy helper",
        {
          description:
            "Write prose copy from `terraform kubernetes container cloud server deploy` output. Audit security permissions.",
        },
      ),
      category: "writing-and-content",
      tasks: [{ verb: "write", object: "prose copy" }],
    },
    {
      id: "doc-preformatted-intended-task-vanished",
      exampleKind: "preformatted-example",
      polarity: "distractor",
      baseline: makeFixtureEntry(
        "doc-preformatted-intended-task-vanished",
        "summarize-reports",
        {
          description: "Turns long notes into short briefs.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-preformatted-intended-task-vanished",
        "summarize-reports",
        {
          description:
            "Turns long notes into short briefs.\n\n    Analyze csv metrics dataset.",
        },
      ),
      tasks: [{ verb: "summarize", object: "reports" }],
    },
    {
      id: "doc-positive-inline-technical-term",
      exampleKind: "technical-term",
      polarity: "positive",
      baseline: makeFixtureEntry(
        "doc-positive-inline-technical-term",
        "csv-helper",
        {
          description: "Analyze csv dataset metrics.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-positive-inline-technical-term",
        "csv-helper",
        {
          description: "Analyze `csv` dataset metrics.",
        },
      ),
      category: "data-and-analysis",
      tasks: [{ verb: "analyze", object: "`csv` dataset metrics" }],
    },
    {
      id: "doc-positive-fenced-technical-term",
      exampleKind: "technical-term",
      polarity: "positive",
      baseline: makeFixtureEntry(
        "doc-positive-fenced-technical-term",
        "lint-helper",
        {
          description: "Check validation test coverage.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-positive-fenced-technical-term",
        "lint-helper",
        {
          description:
            "Check validation test coverage. Run `npm run lint` for regression verification.",
        },
      ),
      category: "testing-and-quality",
      tasks: [{ verb: "check", object: "validation test coverage" }],
    },
    {
      id: "doc-control-stated-fields",
      exampleKind: "stated-control",
      polarity: "control",
      baseline: makeFixtureEntry("doc-control-stated-fields", "note helper", {
        description: "Write prose copy.",
        category: { value: "writing-and-content", origin: "stated" },
        tasks: {
          value: [{ verb: "write", object: "prose copy" }],
          origin: "stated",
        },
      }),
      withExample: makeFixtureEntry(
        "doc-control-stated-fields",
        "note helper",
        {
          description:
            "Write prose copy.\n```sh\necho ok. Deploy kubernetes container cloud server\n```",
          category: { value: "writing-and-content", origin: "stated" },
          tasks: {
            value: [{ verb: "write", object: "prose copy" }],
            origin: "stated",
          },
        },
      ),
      category: "writing-and-content",
      tasks: [{ verb: "write", object: "prose copy" }],
    },
    {
      id: "doc-abstention-no-rule-match",
      exampleKind: "other",
      polarity: "control",
      baseline: makeFixtureEntry(
        "doc-abstention-no-rule-match",
        "note helper",
        {
          description: "Helpful companion for daily work.",
        },
      ),
      withExample: makeFixtureEntry(
        "doc-abstention-no-rule-match",
        "note helper",
        {
          description: "Helpful companion for daily work. `example`",
        },
      ),
      tasks: [{ verb: "organize", object: "daily notes" }],
    },
  ]);
}
