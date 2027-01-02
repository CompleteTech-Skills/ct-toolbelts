import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference } from "./infer-fields.ts";

export type ComparisonExampleKind =
  "direct" | "contrast-other-product" | "both-actions" | "stated-control";

export type ComparisonVersusCapabilityExample = {
  id: string;
  pairId?: string;
  kind: ComparisonExampleKind;
  entry: IndexEntry;
  expectedTasks: readonly Task[];
  excludedTasks?: readonly Task[];
};

export type ComparisonTaskBucketEntry = {
  id: string;
  tasks: Task[];
};

export type ComparisonExampleResult = {
  id: string;
  pairId?: string;
  kind: ComparisonExampleKind;
  expectedTasks: Task[];
  excludedTasks: Task[];
  predictedTasks: Task[];
  wrongExtraTasks: Task[];
  missedTasks: Task[];
  abstained: boolean;
  excludedTaskPredicted: boolean;
  inferredOriginMarked: boolean;
  statedPreserved: boolean;
};

export type ComparisonVersusCapabilityReport = {
  validationBasis: "synthetic-fixtures-only";
  realAccuracyClaimed: false;
  taskAccuracy: {
    correct: number;
    wrong: number;
    leftEmpty: number;
    unlabelled: number;
  };
  wrongExtraTasks: {
    count: number;
    ids: string[];
    entries: ComparisonTaskBucketEntry[];
  };
  missedTasks: {
    count: number;
    ids: string[];
    entries: ComparisonTaskBucketEntry[];
  };
  abstentions: {
    count: number;
    ids: string[];
  };
  statedControls: {
    count: number;
    ids: string[];
    allPreserved: boolean;
  };
  inferredOriginAllMarked: boolean;
  byKind: Record<
    ComparisonExampleKind,
    {
      total: number;
      ids: string[];
      abstainedIds: string[];
      wrongExtraIds: string[];
      missedIds: string[];
    }
  >;
  examples: ComparisonExampleResult[];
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

function sameExactTaskList(
  left: readonly Task[],
  right: readonly Task[],
): boolean {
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

function makeListing(
  id: string,
  name: string,
  description: string,
  extra: Partial<Pick<IndexEntry, "category" | "tasks" | "useCases">> = {},
): IndexEntry {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

/**
 * Hand-labelled synthetic set pairing direct capability statements with
 * comparison sentences where a second action belongs to another product,
 * comparisons that genuinely advertise both actions, and a stated control.
 */
export function buildComparisonVersusCapabilityExamples(): ComparisonVersusCapabilityExample[] {
  const summarizeDocuments: Task = { verb: "summarize", object: "documents" };
  const editPdfs: Task = { verb: "edit", object: "PDFs" };
  const scanFiles: Task = { verb: "scan", object: "files" };
  const compareDrafts: Task = { verb: "compare", object: "drafts" };
  const searchFiles: Task = { verb: "search", object: "files" };
  const buildDashboards: Task = { verb: "build", object: "dashboards" };

  return [
    {
      id: "direct-reader-summarize",
      pairId: "reader-vs-editor",
      kind: "direct",
      entry: makeListing(
        "direct-reader-summarize",
        "doc-reader",
        "Summarizes documents.",
      ),
      expectedTasks: [summarizeDocuments],
    },
    {
      id: "contrast-unlike-editor",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-unlike-editor",
        "doc-reader",
        "Summarizes documents, unlike an editor that edits PDFs.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-while-editor",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-while-editor",
        "doc-reader",
        "Summarizes documents, while a separate editor edits PDFs.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-leading-unlike",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-leading-unlike",
        "doc-reader",
        "Unlike an editor that edits PDFs, this tool summarizes documents.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-while-other-first",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-while-other-first",
        "doc-reader",
        "Edits PDFs, while the reader summarizes documents.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-compared-with-leading",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-compared-with-leading",
        "doc-reader",
        "Compared with an editor that edits PDFs, this reader summarizes documents.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-versus-editor",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-versus-editor",
        "doc-reader",
        "Summarizes documents versus editing PDFs.",
      ),
      expectedTasks: [summarizeDocuments],
      excludedTasks: [editPdfs],
    },
    {
      id: "contrast-ambiguous-unlike",
      pairId: "reader-vs-editor",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-ambiguous-unlike",
        "doc-reader",
        "Unlike an editor, this tool is lightweight.",
      ),
      expectedTasks: [],
      excludedTasks: [editPdfs],
    },
    {
      id: "direct-search-files",
      pairId: "search-vs-dashboards",
      kind: "direct",
      entry: makeListing(
        "direct-search-files",
        "repo-finder",
        "Searches files.",
      ),
      expectedTasks: [searchFiles],
    },
    {
      id: "contrast-search-while-dashboards",
      pairId: "search-vs-dashboards",
      kind: "contrast-other-product",
      entry: makeListing(
        "contrast-search-while-dashboards",
        "repo-finder",
        "Builds dashboards, while this tool searches files.",
      ),
      expectedTasks: [searchFiles],
      excludedTasks: [buildDashboards],
    },
    {
      id: "both-two-sentences-with-contrast",
      kind: "both-actions",
      entry: makeListing(
        "both-two-sentences-with-contrast",
        "doc-studio",
        "Summarizes documents, unlike a viewer that scans files. Edits PDFs.",
      ),
      expectedTasks: [summarizeDocuments, editPdfs],
      excludedTasks: [scanFiles],
    },
    {
      id: "both-unlike-second-sentence",
      kind: "both-actions",
      entry: makeListing(
        "both-unlike-second-sentence",
        "doc-studio",
        "Compares drafts. Unlike a plain reader, this tool edits PDFs.",
      ),
      expectedTasks: [compareDrafts, editPdfs],
    },
    {
      id: "both-while-also",
      kind: "both-actions",
      entry: makeListing(
        "both-while-also",
        "doc-studio",
        "Summarizes documents, while it also edits PDFs.",
      ),
      expectedTasks: [summarizeDocuments, editPdfs],
    },
    {
      id: "both-also-second-sentence",
      kind: "both-actions",
      entry: makeListing(
        "both-also-second-sentence",
        "doc-studio",
        "Summarizes documents. This tool also edits PDFs.",
      ),
      expectedTasks: [summarizeDocuments, editPdfs],
    },
    {
      id: "control-stated-task",
      kind: "stated-control",
      entry: makeListing(
        "control-stated-task",
        "doc-reader",
        "Summarizes documents, unlike an editor that edits PDFs. Use when reviewing drafts.",
        {
          tasks: {
            value: [{ verb: "audit", object: "citations" }],
            origin: "stated",
          },
          category: { value: "research-and-search", origin: "stated" },
          useCases: { value: ["reviewing drafts"], origin: "stated" },
        },
      ),
      expectedTasks: [{ verb: "audit", object: "citations" }],
      excludedTasks: [editPdfs],
    },
  ];
}

function validateExamples(
  examples: readonly ComparisonVersusCapabilityExample[],
): void {
  const seen = new Set<string>();
  for (const example of examples) {
    if (typeof example.id !== "string" || example.id.trim() === "") {
      throw new TypeError("example.id must be a non-empty string");
    }
    if (seen.has(example.id)) {
      throw new TypeError(`duplicate example id: ${example.id}`);
    }
    seen.add(example.id);
    if (!example.entry || example.entry.id !== example.id) {
      throw new TypeError(`entry id mismatch for ${example.id}`);
    }
  }
}

function checkStatedPreserved(original: IndexEntry, inferred: IndexEntry) {
  const tasksOk =
    original.tasks?.origin !== "stated" ||
    (inferred.tasks?.origin === "stated" &&
      sameExactTaskList(inferred.tasks.value, original.tasks.value));
  const categoryOk =
    original.category?.origin !== "stated" ||
    (inferred.category?.origin === "stated" &&
      inferred.category.value === original.category.value);
  const useCasesOk =
    original.useCases?.origin !== "stated" ||
    (inferred.useCases?.origin === "stated" &&
      inferred.useCases.value.length === original.useCases.value.length &&
      inferred.useCases.value.every(
        (value, index) => value === original.useCases?.value[index],
      ));
  return tasksOk && categoryOk && useCasesOk;
}

function checkInferredOriginsMarked(
  original: IndexEntry,
  inferred: IndexEntry,
): boolean {
  const tasksOk =
    original.tasks?.origin === "stated" ||
    inferred.tasks === undefined ||
    inferred.tasks.origin === "worked-out";
  const categoryOk =
    original.category?.origin === "stated" ||
    inferred.category === undefined ||
    inferred.category.origin === "worked-out";
  const useCasesOk =
    original.useCases?.origin === "stated" ||
    inferred.useCases === undefined ||
    inferred.useCases.origin === "worked-out";
  return tasksOk && categoryOk && useCasesOk;
}

/**
 * Evaluates current offline inference rules against comparison-heavy synthetic
 * examples without altering inference or ranking rules. Source-stated controls
 * are verified separately and excluded from accuracy and error counts.
 */
export function auditComparisonVersusCapability(
  examples: readonly ComparisonVersusCapabilityExample[] = buildComparisonVersusCapabilityExamples(),
): ComparisonVersusCapabilityReport {
  validateExamples(examples);

  const byKind: ComparisonVersusCapabilityReport["byKind"] = {
    direct: {
      total: 0,
      ids: [],
      abstainedIds: [],
      wrongExtraIds: [],
      missedIds: [],
    },
    "contrast-other-product": {
      total: 0,
      ids: [],
      abstainedIds: [],
      wrongExtraIds: [],
      missedIds: [],
    },
    "both-actions": {
      total: 0,
      ids: [],
      abstainedIds: [],
      wrongExtraIds: [],
      missedIds: [],
    },
    "stated-control": {
      total: 0,
      ids: [],
      abstainedIds: [],
      wrongExtraIds: [],
      missedIds: [],
    },
  };

  const results: ComparisonExampleResult[] = [];
  const eligibleForAccuracy: Array<{ entry: IndexEntry; tasks: Task[] }> = [];
  const wrongExtraEntries: ComparisonTaskBucketEntry[] = [];
  const missedEntries: ComparisonTaskBucketEntry[] = [];
  const abstainedIds: string[] = [];
  const statedIds: string[] = [];
  let statedAllPreserved = true;
  let inferredOriginAllMarked = true;

  for (const example of examples) {
    const inferred = inferFields(structuredClone(example.entry));
    const hasStatedTasks = example.entry.tasks?.origin === "stated";
    const statedPreserved = checkStatedPreserved(example.entry, inferred);
    const inferredOriginMarked = checkInferredOriginsMarked(
      example.entry,
      inferred,
    );
    if (!inferredOriginMarked) inferredOriginAllMarked = false;

    const predictedTasks =
      inferred.tasks?.value.map((task) => ({ ...task })) ?? [];
    const expectedTasks = example.expectedTasks.map((task) => ({ ...task }));
    const excludedTasks = (example.excludedTasks ?? []).map((task) => ({
      ...task,
    }));

    const isStatedControl = example.kind === "stated-control" || hasStatedTasks;
    const bucket = byKind[example.kind];
    bucket.total++;
    bucket.ids.push(example.id);

    if (isStatedControl) {
      statedIds.push(example.id);
      if (!statedPreserved) statedAllPreserved = false;
      results.push({
        id: example.id,
        pairId: example.pairId,
        kind: example.kind,
        expectedTasks,
        excludedTasks,
        predictedTasks,
        wrongExtraTasks: [],
        missedTasks: [],
        abstained: false,
        excludedTaskPredicted: false,
        inferredOriginMarked,
        statedPreserved,
      });
      continue;
    }

    eligibleForAccuracy.push({ entry: example.entry, tasks: expectedTasks });

    const abstained = predictedTasks.length === 0;
    const wrongExtraTasks = predictedTasks.filter(
      (predicted) =>
        !expectedTasks.some((expected) => sameTask(predicted, expected)),
    );
    const missedTasks = expectedTasks.filter(
      (expected) =>
        !predictedTasks.some((predicted) => sameTask(predicted, expected)),
    );
    const excludedTaskPredicted = excludedTasks.some((excluded) =>
      predictedTasks.some((predicted) => sameTask(predicted, excluded)),
    );

    if (abstained) {
      abstainedIds.push(example.id);
      bucket.abstainedIds.push(example.id);
    }
    if (wrongExtraTasks.length > 0) {
      wrongExtraEntries.push({ id: example.id, tasks: wrongExtraTasks });
      bucket.wrongExtraIds.push(example.id);
    }
    if (missedTasks.length > 0) {
      missedEntries.push({ id: example.id, tasks: missedTasks });
      bucket.missedIds.push(example.id);
    }

    results.push({
      id: example.id,
      pairId: example.pairId,
      kind: example.kind,
      expectedTasks,
      excludedTasks,
      predictedTasks,
      wrongExtraTasks,
      missedTasks,
      abstained,
      excludedTaskPredicted,
      inferredOriginMarked,
      statedPreserved,
    });
  }

  const taskAccuracy = measureInference(eligibleForAccuracy).tasks;

  return {
    validationBasis: "synthetic-fixtures-only",
    realAccuracyClaimed: false,
    taskAccuracy,
    wrongExtraTasks: {
      count: wrongExtraEntries.length,
      ids: wrongExtraEntries.map((item) => item.id),
      entries: wrongExtraEntries,
    },
    missedTasks: {
      count: missedEntries.length,
      ids: missedEntries.map((item) => item.id),
      entries: missedEntries,
    },
    abstentions: {
      count: abstainedIds.length,
      ids: abstainedIds,
    },
    statedControls: {
      count: statedIds.length,
      ids: statedIds,
      allPreserved: statedAllPreserved,
    },
    inferredOriginAllMarked,
    byKind,
    examples: results,
  };
}
