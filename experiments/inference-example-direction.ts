import { inferFields } from "../packages/core/src/infer-fields.ts";
import type { IndexEntry, Task } from "../packages/core/src/index-entry.ts";

export type DataKind = "synthetic" | "hand-labelled";

export type ClausePlacement =
  | "after-main"
  | "before-main"
  | "separate-sentence-after"
  | "separate-sentence-before"
  | "none";

export type DirectionCaseRole =
  "forward" | "reversed" | "abstention" | "stated-preserved";

export type DirectionExample = {
  readonly id: string;
  readonly pairId: string;
  readonly role: DirectionCaseRole;
  readonly placement: ClausePlacement;
  readonly entry: IndexEntry;
  readonly expectedTasks: readonly Task[] | undefined;
  readonly inverseTasks: readonly Task[];
  readonly rationale: string;
};

export type TaskPairCounts = {
  readonly correct: number;
  readonly reversed: number;
  readonly extra: number;
  readonly missing: number;
};

export type BucketSummary = TaskPairCounts & {
  readonly cases: number;
  readonly exactMatches: number;
  readonly abstained: number;
};

export type CaseDirectionResult = {
  readonly id: string;
  readonly pairId: string;
  readonly role: DirectionCaseRole;
  readonly placement: ClausePlacement;
  readonly actualOrigin: "stated" | "worked-out" | null;
  readonly actualTasks: readonly Task[];
  readonly expectedTasks: readonly Task[] | undefined;
  readonly inverseTasks: readonly Task[];
  readonly correctTasks: readonly Task[];
  readonly reversedTasks: readonly Task[];
  readonly extraTasks: readonly Task[];
  readonly missingTasks: readonly Task[];
  readonly counts: TaskPairCounts;
  readonly exactMatch: boolean;
  readonly abstained: boolean;
  readonly statedPreserved: boolean | null;
  readonly rationale: string;
};

export type AbstentionSummary = {
  readonly total: number;
  readonly abstained: number;
  readonly violated: number;
  readonly violatedIds: readonly string[];
};

export type StatedPreservationSummary = {
  readonly total: number;
  readonly preserved: number;
  readonly altered: number;
  readonly alteredIds: readonly string[];
};

export type PairDirectionSummary = {
  readonly pairId: string;
  readonly forward: BucketSummary;
  readonly reversed: BucketSummary;
};

export type DirectionProvenance = {
  readonly dataKind: DataKind;
  readonly isSynthetic: boolean;
  readonly claimsRealListingAccuracy: false;
  readonly note: string;
};

export type DirectionEvaluationOptions = {
  readonly dataKind?: DataKind;
  readonly infer?: (entry: IndexEntry) => IndexEntry;
};

export type DirectionEvaluationReport = {
  readonly provenance: DirectionProvenance;
  readonly totals: BucketSummary;
  readonly byRole: Readonly<Record<DirectionCaseRole, BucketSummary>>;
  readonly byPlacement: Readonly<Record<ClausePlacement, BucketSummary>>;
  readonly abstention: AbstentionSummary;
  readonly statedPreservation: StatedPreservationSummary;
  readonly pairs: readonly PairDirectionSummary[];
  readonly cases: readonly CaseDirectionResult[];
};

type PairedTemplate = {
  readonly pairId: string;
  readonly forwardName: string;
  readonly reversedName: string;
  readonly forwardTask: Task;
  readonly reversedTask: Task;
  readonly forwardAfterMain: string;
  readonly forwardBeforeMain: string;
  readonly forwardSeparateAfter: string;
  readonly forwardSeparateBefore: string;
  readonly reversedAfterMain: string;
  readonly reversedBeforeMain: string;
  readonly reversedSeparateAfter: string;
  readonly reversedSeparateBefore: string;
};

const PLACEMENT_ORDER: readonly ClausePlacement[] = [
  "after-main",
  "before-main",
  "separate-sentence-after",
  "separate-sentence-before",
  "none",
];

const ROLE_ORDER: readonly DirectionCaseRole[] = [
  "forward",
  "reversed",
  "abstention",
  "stated-preserved",
];

const LEADING_ARTICLES = new Set(["a", "an", "the"]);

function makeSyntheticEntry(
  id: string,
  name: string,
  description: string,
  statedTasks?: readonly Task[],
): IndexEntry {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...(statedTasks
      ? {
          tasks: {
            value: statedTasks.map((task) => ({
              verb: task.verb,
              object: task.object,
            })),
            origin: "stated" as const,
          },
        }
      : {}),
  };
}

const PAIRED_TEMPLATES: readonly PairedTemplate[] = [
  {
    pairId: "document-text",
    forwardName: "doc-to-text",
    reversedName: "text-to-doc",
    forwardTask: { verb: "convert", object: "a document to text" },
    reversedTask: { verb: "generate", object: "a document from text" },
    forwardAfterMain:
      "Convert a document to text, after receiving a document generated from text.",
    forwardBeforeMain:
      "After receiving a document generated from text, convert a document to text.",
    forwardSeparateAfter:
      "Convert a document to text. Generate a document from text, as sample input.",
    forwardSeparateBefore:
      "Generate a document from text, as sample input. Convert a document to text.",
    reversedAfterMain:
      "Generate a document from text, after receiving a document converted to text.",
    reversedBeforeMain:
      "After receiving a document converted to text, generate a document from text.",
    reversedSeparateAfter:
      "Generate a document from text. Convert a document to text, as sample input.",
    reversedSeparateBefore:
      "Convert a document to text, as sample input. Generate a document from text.",
  },
  {
    pairId: "csv-report",
    forwardName: "report-csv-reader",
    reversedName: "csv-report-maker",
    forwardTask: { verb: "extract", object: "csv data from a report" },
    reversedTask: { verb: "build", object: "a report from csv data" },
    forwardAfterMain:
      "Extract csv data from a report, using a report built from csv data.",
    forwardBeforeMain:
      "Given a report built from csv data, extract csv data from a report.",
    forwardSeparateAfter:
      "Extract csv data from a report. Build a report from csv data, only for test fixtures.",
    forwardSeparateBefore:
      "Build a report from csv data, only for test fixtures. Extract csv data from a report.",
    reversedAfterMain:
      "Build a report from csv data, using csv data extracted from a report.",
    reversedBeforeMain:
      "Given csv data extracted from a report, build a report from csv data.",
    reversedSeparateAfter:
      "Build a report from csv data. Extract csv data from a report, only for test fixtures.",
    reversedSeparateBefore:
      "Extract csv data from a report, only for test fixtures. Build a report from csv data.",
  },
  {
    pairId: "code-summary",
    forwardName: "code-notes",
    reversedName: "notes-to-code",
    forwardTask: { verb: "summarize", object: "source code" },
    reversedTask: { verb: "create", object: "source code from a summary" },
    forwardAfterMain:
      "Summarize source code, even when source code was created from a summary.",
    forwardBeforeMain:
      "When source code was created from a summary, summarize source code.",
    forwardSeparateAfter:
      "Summarize source code. Create source code from a summary, only in an upstream step.",
    forwardSeparateBefore:
      "Create source code from a summary, only in an upstream step. Summarize source code.",
    reversedAfterMain:
      "Create source code from a summary, after another tool summarizes source code.",
    reversedBeforeMain:
      "After another tool summarizes source code, create source code from a summary.",
    reversedSeparateAfter:
      "Create source code from a summary. Summarize source code, only in an upstream step.",
    reversedSeparateBefore:
      "Summarize source code, only in an upstream step. Create source code from a summary.",
  },
];

/**
 * Builds an offline synthetic suite of paired directional descriptions,
 * background-clause placements, abstention cases, and explicitly stated task cases.
 * These synthetic examples are NOT real listings and must not be reported as
 * accuracy on real listings.
 */
export function buildSyntheticDirectionExamples(): DirectionExample[] {
  const examples: DirectionExample[] = [];

  for (const template of PAIRED_TEMPLATES) {
    const forwardPlacements: readonly {
      placement: Exclude<ClausePlacement, "none">;
      description: string;
    }[] = [
      { placement: "after-main", description: template.forwardAfterMain },
      { placement: "before-main", description: template.forwardBeforeMain },
      {
        placement: "separate-sentence-after",
        description: template.forwardSeparateAfter,
      },
      {
        placement: "separate-sentence-before",
        description: template.forwardSeparateBefore,
      },
    ];
    for (const item of forwardPlacements) {
      const id = `${template.pairId}-forward-${item.placement}`;
      examples.push({
        id,
        pairId: template.pairId,
        role: "forward",
        placement: item.placement,
        entry: makeSyntheticEntry(id, template.forwardName, item.description),
        expectedTasks: [template.forwardTask],
        inverseTasks: [template.reversedTask],
        rationale:
          "Offered task is the forward operation; the inverse operation is background only.",
      });
    }

    const reversedPlacements: readonly {
      placement: Exclude<ClausePlacement, "none">;
      description: string;
    }[] = [
      { placement: "after-main", description: template.reversedAfterMain },
      { placement: "before-main", description: template.reversedBeforeMain },
      {
        placement: "separate-sentence-after",
        description: template.reversedSeparateAfter,
      },
      {
        placement: "separate-sentence-before",
        description: template.reversedSeparateBefore,
      },
    ];
    for (const item of reversedPlacements) {
      const id = `${template.pairId}-reversed-${item.placement}`;
      examples.push({
        id,
        pairId: template.pairId,
        role: "reversed",
        placement: item.placement,
        entry: makeSyntheticEntry(id, template.reversedName, item.description),
        expectedTasks: [template.reversedTask],
        inverseTasks: [template.forwardTask],
        rationale:
          "Offered task is the reversed operation; the forward operation is background only.",
      });
    }
  }

  examples.push(
    {
      id: "abstention-background-only",
      pairId: "abstention",
      role: "abstention",
      placement: "none",
      entry: makeSyntheticEntry(
        "abstention-background-only",
        "document-helper",
        "Accepts a document generated from text without stating what operation it performs.",
      ),
      expectedTasks: undefined,
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale:
        "Only background input is described; inference should abstain.",
    },
    {
      id: "abstention-both-directions-ambiguous",
      pairId: "abstention",
      role: "abstention",
      placement: "none",
      entry: makeSyntheticEntry(
        "abstention-both-directions-ambiguous",
        "doc-text-helper",
        "Handles workflows involving converting a document to text or generating a document from text.",
      ),
      expectedTasks: undefined,
      inverseTasks: [
        { verb: "convert", object: "a document to text" },
        { verb: "generate", object: "a document from text" },
      ],
      rationale:
        "Both directions are mentioned without indicating which is offered; inference should abstain.",
    },
    {
      id: "abstention-negated-name-task",
      pairId: "abstention",
      role: "abstention",
      placement: "none",
      entry: makeSyntheticEntry(
        "abstention-negated-name-task",
        "convert-document-to-text",
        "Do not convert a document to text.",
      ),
      expectedTasks: undefined,
      inverseTasks: [{ verb: "convert", object: "a document to text" }],
      rationale:
        "The name suggests a task that the description explicitly negates; inference should abstain.",
    },
    {
      id: "abstention-example-input-sentence",
      pairId: "abstention",
      role: "abstention",
      placement: "separate-sentence-before",
      entry: makeSyntheticEntry(
        "abstention-example-input-sentence",
        "doc-text-helper",
        "Generate a document from text, as an example input. Output depends on the caller.",
      ),
      expectedTasks: undefined,
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale:
        "The imperative sentence describes only an example input, not an offered operation; inference should abstain.",
    },
  );

  examples.push(
    {
      id: "stated-document-text",
      pairId: "document-text",
      role: "stated-preserved",
      placement: "separate-sentence-before",
      entry: makeSyntheticEntry(
        "stated-document-text",
        "doc-text-tool",
        "Generate a document from text. Useful for round-trip input.",
        [{ verb: "convert", object: "a document to text" }],
      ),
      expectedTasks: [{ verb: "convert", object: "a document to text" }],
      inverseTasks: [{ verb: "generate", object: "a document from text" }],
      rationale:
        "Explicitly stated task must be preserved verbatim even when the description mentions the inverse.",
    },
    {
      id: "stated-csv-report",
      pairId: "csv-report",
      role: "stated-preserved",
      placement: "none",
      entry: makeSyntheticEntry(
        "stated-csv-report",
        "csv-tool",
        "Build a report from csv data.",
        [{ verb: "extract", object: "csv data from a report" }],
      ),
      expectedTasks: [{ verb: "extract", object: "csv data from a report" }],
      inverseTasks: [{ verb: "build", object: "a report from csv data" }],
      rationale:
        "Explicitly stated task must never be replaced by inferred inverse task.",
    },
  );

  return examples;
}

function normalizeText(value: string): string[] {
  return value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function stripLeadingArticles(tokens: readonly string[]): string[] {
  let start = 0;
  while (start < tokens.length && LEADING_ARTICLES.has(tokens[start]!)) {
    start += 1;
  }
  return tokens.slice(start);
}

function taskKey(task: Task): string {
  const verb = task.verb.trim().toLowerCase();
  const objectTokens = stripLeadingArticles(normalizeText(task.object));
  return `${verb}::${objectTokens.join(" ")}`;
}

function sameTaskListExact(
  left: readonly Task[],
  right: readonly Task[],
): boolean {
  if (left.length !== right.length) return false;
  return left.every(
    (task, index) =>
      task.verb === right[index]?.verb && task.object === right[index]?.object,
  );
}

function emptyBucket(): {
  cases: number;
  exactMatches: number;
  abstained: number;
  correct: number;
  reversed: number;
  extra: number;
  missing: number;
} {
  return {
    cases: 0,
    exactMatches: 0,
    abstained: 0,
    correct: 0,
    reversed: 0,
    extra: 0,
    missing: 0,
  };
}

function addResultToBucket(
  bucket: ReturnType<typeof emptyBucket>,
  result: CaseDirectionResult,
): void {
  bucket.cases += 1;
  if (result.exactMatch) bucket.exactMatches += 1;
  if (result.abstained) bucket.abstained += 1;
  bucket.correct += result.counts.correct;
  bucket.reversed += result.counts.reversed;
  bucket.extra += result.counts.extra;
  bucket.missing += result.counts.missing;
}

function validateOptions(options: DirectionEvaluationOptions | undefined): {
  dataKind: DataKind;
  infer: (entry: IndexEntry) => IndexEntry;
} {
  const dataKind = options?.dataKind ?? "synthetic";
  if (dataKind !== "synthetic" && dataKind !== "hand-labelled") {
    throw new TypeError(`dataKind must be "synthetic" or "hand-labelled"`);
  }
  const infer = options?.infer ?? inferFields;
  return { dataKind, infer };
}

function validateExamples(examples: readonly DirectionExample[]): void {
  if (!Array.isArray(examples) || examples.length === 0) {
    throw new TypeError(
      "examples must be a non-empty array with at least one item",
    );
  }
  const seen = new Set<string>();
  for (const example of examples) {
    if (seen.has(example.id)) {
      throw new TypeError(`duplicate example id: ${example.id}`);
    }
    seen.add(example.id);
  }
}

function buildProvenance(dataKind: DataKind): DirectionProvenance {
  const isSynthetic = dataKind === "synthetic";
  return {
    dataKind,
    isSynthetic,
    claimsRealListingAccuracy: false,
    note: isSynthetic
      ? "Synthetic directional examples only; results are not accuracy on real listings."
      : "Supplied hand-labelled examples only; results are not a claim of accuracy on real listings outside this set.",
  };
}

function classifyCase(
  example: DirectionExample,
  infer: (entry: IndexEntry) => IndexEntry,
): CaseDirectionResult {
  const inputCopy = structuredClone(example.entry);
  const inferred = infer(inputCopy);
  const actualOrigin = inferred.tasks?.origin ?? null;
  const actualTasks: readonly Task[] = inferred.tasks?.value ?? [];
  const expectedTasks = example.expectedTasks;
  const inverseTasks = example.inverseTasks;

  const inverseKeys = new Set(inverseTasks.map(taskKey));
  const remainingExpected = new Map<string, Task[]>();
  for (const task of expectedTasks ?? []) {
    const key = taskKey(task);
    const list = remainingExpected.get(key) ?? [];
    list.push(task);
    remainingExpected.set(key, list);
  }

  const correctTasks: Task[] = [];
  const reversedTasks: Task[] = [];
  const extraTasks: Task[] = [];

  for (const actual of actualTasks) {
    const key = taskKey(actual);
    const expectedBucket = remainingExpected.get(key);
    if (expectedBucket && expectedBucket.length > 0) {
      expectedBucket.shift();
      correctTasks.push(actual);
    } else if (inverseKeys.has(key)) {
      reversedTasks.push(actual);
    } else {
      extraTasks.push(actual);
    }
  }

  const missingTasks: Task[] = [];
  for (const unmatched of remainingExpected.values()) {
    missingTasks.push(...unmatched);
  }

  const abstained = inferred.tasks === undefined;
  let statedPreserved: boolean | null = null;
  if (example.entry.tasks?.origin === "stated") {
    statedPreserved =
      inferred.tasks?.origin === "stated" &&
      sameTaskListExact(inferred.tasks.value, example.entry.tasks.value);
  }

  const exactMatch =
    expectedTasks === undefined
      ? abstained
      : reversedTasks.length === 0 &&
        extraTasks.length === 0 &&
        missingTasks.length === 0 &&
        statedPreserved !== false;

  return {
    id: example.id,
    pairId: example.pairId,
    role: example.role,
    placement: example.placement,
    actualOrigin,
    actualTasks: actualTasks.map((task) => ({
      verb: task.verb,
      object: task.object,
    })),
    expectedTasks: expectedTasks?.map((task) => ({
      verb: task.verb,
      object: task.object,
    })),
    inverseTasks: inverseTasks.map((task) => ({
      verb: task.verb,
      object: task.object,
    })),
    correctTasks,
    reversedTasks,
    extraTasks,
    missingTasks,
    counts: {
      correct: correctTasks.length,
      reversed: reversedTasks.length,
      extra: extraTasks.length,
      missing: missingTasks.length,
    },
    exactMatch,
    abstained,
    statedPreserved,
    rationale: example.rationale,
  };
}

/**
 * Evaluates task-direction inference on the supplied examples (defaults to
 * the built-in synthetic suite) without modifying inference rules.
 */
export function evaluateDirectionExamples(
  examples: readonly DirectionExample[] = buildSyntheticDirectionExamples(),
  options?: DirectionEvaluationOptions,
): DirectionEvaluationReport {
  const { dataKind, infer } = validateOptions(options);
  validateExamples(examples);

  const totals = emptyBucket();
  const byRole: Record<DirectionCaseRole, ReturnType<typeof emptyBucket>> = {
    forward: emptyBucket(),
    reversed: emptyBucket(),
    abstention: emptyBucket(),
    "stated-preserved": emptyBucket(),
  };
  const byPlacement: Record<ClausePlacement, ReturnType<typeof emptyBucket>> = {
    "after-main": emptyBucket(),
    "before-main": emptyBucket(),
    "separate-sentence-after": emptyBucket(),
    "separate-sentence-before": emptyBucket(),
    none: emptyBucket(),
  };

  const pairBuckets = new Map<
    string,
    {
      forward: ReturnType<typeof emptyBucket>;
      reversed: ReturnType<typeof emptyBucket>;
    }
  >();

  let abstentionTotal = 0;
  let abstentionAbstained = 0;
  const violatedIds: string[] = [];

  let statedTotal = 0;
  let statedPreservedCount = 0;
  const alteredIds: string[] = [];

  const cases: CaseDirectionResult[] = [];
  for (const example of examples) {
    const result = classifyCase(example, infer);
    cases.push(result);

    addResultToBucket(totals, result);
    addResultToBucket(byRole[result.role], result);
    addResultToBucket(byPlacement[result.placement], result);

    if (result.role === "forward" || result.role === "reversed") {
      const pair = pairBuckets.get(result.pairId) ?? {
        forward: emptyBucket(),
        reversed: emptyBucket(),
      };
      addResultToBucket(pair[result.role], result);
      pairBuckets.set(result.pairId, pair);
    }

    if (result.role === "abstention") {
      abstentionTotal += 1;
      if (result.abstained) abstentionAbstained += 1;
      else violatedIds.push(result.id);
    }

    if (result.statedPreserved !== null) {
      statedTotal += 1;
      if (result.statedPreserved) statedPreservedCount += 1;
      else alteredIds.push(result.id);
    }
  }

  const pairs: PairDirectionSummary[] = [...pairBuckets.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([pairId, buckets]) => ({
      pairId,
      forward: buckets.forward,
      reversed: buckets.reversed,
    }));

  return {
    provenance: buildProvenance(dataKind),
    totals,
    byRole,
    byPlacement,
    abstention: {
      total: abstentionTotal,
      abstained: abstentionAbstained,
      violated: violatedIds.length,
      violatedIds,
    },
    statedPreservation: {
      total: statedTotal,
      preserved: statedPreservedCount,
      altered: alteredIds.length,
      alteredIds,
    },
    pairs,
    cases,
  };
}

function formatBucketLine(label: string, bucket: BucketSummary): string {
  return `${label}: cases=${bucket.cases} exact=${bucket.exactMatches} abstained=${bucket.abstained} correct=${bucket.correct} reversed=${bucket.reversed} extra=${bucket.extra} missing=${bucket.missing}`;
}

/**
 * Formats a DirectionEvaluationReport as plain text with an explicit
 * disclaimer about synthetic vs real-listing accuracy.
 */
export function formatDirectionReport(
  report: DirectionEvaluationReport,
): string {
  const lines: string[] = [
    `Data kind: ${report.provenance.dataKind}`,
    report.provenance.note,
    "",
    "Totals:",
    `  correct: ${report.totals.correct}`,
    `  reversed: ${report.totals.reversed}`,
    `  extra: ${report.totals.extra}`,
    `  missing: ${report.totals.missing}`,
    `  cases: ${report.totals.cases} (exact: ${report.totals.exactMatches}, abstained: ${report.totals.abstained})`,
    `  abstention: ${report.abstention.abstained}/${report.abstention.total} abstained (${report.abstention.violated} violated)`,
    `  stated preserved: ${report.statedPreservation.preserved}/${report.statedPreservation.total} (${report.statedPreservation.altered} altered)`,
    "",
    "By role:",
    ...ROLE_ORDER.map(
      (role) => `  ${formatBucketLine(role, report.byRole[role])}`,
    ),
    "",
    "By placement:",
    ...PLACEMENT_ORDER.map(
      (placement) =>
        `  ${formatBucketLine(placement, report.byPlacement[placement])}`,
    ),
  ];
  return lines.join("\n");
}
