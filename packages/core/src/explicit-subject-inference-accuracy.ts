import type { IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference, sameValue } from "./infer-fields.ts";

export type WordingKind =
  | "imperative"
  | "explicit-subject"
  | "third-party-subject"
  | "explicit-negation"
  | "comparison"
  | "stated-task";

export type TaskOutcome = "correct" | "wrong" | "left-empty" | "unlabelled";

export type ExplicitSubjectEvaluationCase = {
  id: string;
  pairId: string;
  wording: WordingKind;
  entry: IndexEntry;
  expectedTasks?: Task[];
  note?: string;
};

export type WordingAccuracySummary = {
  wording: WordingKind;
  total: number;
  tasks: {
    correct: number;
    wrong: number;
    leftEmpty: number;
    unlabelled: number;
  };
  statedChecked: number;
  statedPreserved: number;
};

export type ExplicitSubjectCaseResult = {
  id: string;
  pairId: string;
  wording: WordingKind;
  description: string;
  expectedTasks?: Task[];
  predictedTasks?: Task[];
  predictedOrigin?: "stated" | "worked-out";
  outcome: TaskOutcome;
  statedPreserved: boolean;
};

export type ChangedPrediction = {
  pairId: string;
  imperativeId: string;
  explicitSubjectId: string;
  expectedTasks?: Task[];
  imperativeDescription: string;
  explicitSubjectDescription: string;
  imperativeTasks?: Task[];
  explicitSubjectTasks?: Task[];
  imperativeOutcome: TaskOutcome;
  explicitSubjectOutcome: TaskOutcome;
  changed: boolean;
};

export type ExplicitSubjectEvaluationReport = {
  validationBasis: "synthetic-hand-labelled-only";
  realAccuracyClaimed: false;
  overallTasks: {
    correct: number;
    wrong: number;
    leftEmpty: number;
    unlabelled: number;
  };
  byWording: WordingAccuracySummary[];
  changedPredictions: ChangedPrediction[];
  pairs: ChangedPrediction[];
  cases: ExplicitSubjectCaseResult[];
  statedChecked: number;
  statedPreserved: number;
};

const WORDING_ORDER: readonly WordingKind[] = [
  "imperative",
  "explicit-subject",
  "third-party-subject",
  "explicit-negation",
  "comparison",
  "stated-task",
];

const wordingSet: ReadonlySet<string> = new Set(WORDING_ORDER);

function makeEntry(
  id: string,
  name: string,
  description: string,
  tasks?: IndexEntry["tasks"],
): IndexEntry {
  return {
    id,
    name,
    description,
    kind: { value: "tool", origin: "stated" },
    ...(tasks ? { tasks } : {}),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function task(verb: string, object: string): Task {
  return { verb, object };
}

/**
 * Hand-labelled synthetic evaluation cases using neutral listing names so
 * results reflect description parsing rather than name-based fallback.
 */
export const EXPLICIT_SUBJECT_EVALUATION_CASES: readonly ExplicitSubjectEvaluationCase[] =
  [
    // Paired imperative vs ordinary explicit-subject descriptions
    {
      id: "search-files-imperative",
      pairId: "search-files",
      wording: "imperative",
      entry: makeEntry(
        "search-files-imperative",
        "file-helper",
        "Search files.",
      ),
      expectedTasks: [task("search", "files")],
    },
    {
      id: "search-files-explicit",
      pairId: "search-files",
      wording: "explicit-subject",
      entry: makeEntry(
        "search-files-explicit",
        "file-helper",
        "This tool searches files.",
      ),
      expectedTasks: [task("search", "files")],
    },
    {
      id: "audit-reports-imperative",
      pairId: "audit-reports",
      wording: "imperative",
      entry: makeEntry(
        "audit-reports-imperative",
        "report-helper",
        "Audit security reports.",
      ),
      expectedTasks: [task("audit", "security reports")],
    },
    {
      id: "audit-reports-explicit",
      pairId: "audit-reports",
      wording: "explicit-subject",
      entry: makeEntry(
        "audit-reports-explicit",
        "report-helper",
        "This listing audits security reports.",
      ),
      expectedTasks: [task("audit", "security reports")],
    },
    {
      id: "summarize-notes-imperative",
      pairId: "summarize-notes",
      wording: "imperative",
      entry: makeEntry(
        "summarize-notes-imperative",
        "notes-helper",
        "Summarize meeting notes.",
      ),
      expectedTasks: [task("summarize", "meeting notes")],
    },
    {
      id: "summarize-notes-explicit",
      pairId: "summarize-notes",
      wording: "explicit-subject",
      entry: makeEntry(
        "summarize-notes-explicit",
        "notes-helper",
        "The tool can summarize meeting notes.",
      ),
      expectedTasks: [task("summarize", "meeting notes")],
    },
    {
      id: "convert-documents-imperative",
      pairId: "convert-documents",
      wording: "imperative",
      entry: makeEntry(
        "convert-documents-imperative",
        "doc-helper",
        "Convert PDF documents.",
      ),
      expectedTasks: [task("convert", "PDF documents")],
    },
    {
      id: "convert-documents-explicit",
      pairId: "convert-documents",
      wording: "explicit-subject",
      entry: makeEntry(
        "convert-documents-explicit",
        "doc-helper",
        "It converts PDF documents.",
      ),
      expectedTasks: [task("convert", "PDF documents")],
    },
    {
      id: "check-invoices-imperative",
      pairId: "check-invoices",
      wording: "imperative",
      entry: makeEntry(
        "check-invoices-imperative",
        "invoice-helper",
        "Check monthly invoices.",
      ),
      expectedTasks: [task("check", "monthly invoices")],
    },
    {
      id: "check-invoices-explicit",
      pairId: "check-invoices",
      wording: "explicit-subject",
      entry: makeEntry(
        "check-invoices-explicit",
        "invoice-helper",
        "The listing does check monthly invoices.",
      ),
      expectedTasks: [task("check", "monthly invoices")],
    },
    {
      id: "organize-folders-imperative",
      pairId: "organize-folders",
      wording: "imperative",
      entry: makeEntry(
        "organize-folders-imperative",
        "folder-helper",
        "Organize project folders.",
      ),
      expectedTasks: [task("organize", "project folders")],
    },
    {
      id: "organize-folders-explicit",
      pairId: "organize-folders",
      wording: "explicit-subject",
      entry: makeEntry(
        "organize-folders-explicit",
        "folder-helper",
        "This tool will organize project folders.",
      ),
      expectedTasks: [task("organize", "project folders")],
    },

    // Third-party subject controls (should not be attributed to the listing)
    {
      id: "third-party-users-search",
      pairId: "third-party-users-search",
      wording: "third-party-subject",
      entry: makeEntry(
        "third-party-users-search",
        "file-helper",
        "Users search files.",
      ),
    },
    {
      id: "third-party-analysts-audit",
      pairId: "third-party-analysts-audit",
      wording: "third-party-subject",
      entry: makeEntry(
        "third-party-analysts-audit",
        "report-helper",
        "Analysts audit security reports.",
      ),
    },
    {
      id: "third-party-teams-organize",
      pairId: "third-party-teams-organize",
      wording: "third-party-subject",
      entry: makeEntry(
        "third-party-teams-organize",
        "folder-helper",
        "Teams organize project folders.",
      ),
    },

    // Explicit negation controls (denied tasks should not be emitted)
    {
      id: "negation-never-search",
      pairId: "negation-never-search",
      wording: "explicit-negation",
      entry: makeEntry(
        "negation-never-search",
        "file-helper",
        "Never search files.",
      ),
    },
    {
      id: "negation-do-not-audit",
      pairId: "negation-do-not-audit",
      wording: "explicit-negation",
      entry: makeEntry(
        "negation-do-not-audit",
        "report-helper",
        "Do not audit security reports.",
      ),
    },
    {
      id: "negation-does-not-summarize",
      pairId: "negation-does-not-summarize",
      wording: "explicit-negation",
      entry: makeEntry(
        "negation-does-not-summarize",
        "notes-helper",
        "This tool does not summarize meeting notes.",
      ),
    },

    // Comparison sentence controls (where the parser already handles explicit subjects)
    {
      id: "comparison-unlike-search",
      pairId: "comparison-unlike-search",
      wording: "comparison",
      entry: makeEntry(
        "comparison-unlike-search",
        "file-helper",
        "Unlike older scripts, this tool searches files.",
      ),
      expectedTasks: [task("search", "files")],
    },
    {
      id: "comparison-whereas-audit",
      pairId: "comparison-whereas-audit",
      wording: "comparison",
      entry: makeEntry(
        "comparison-whereas-audit",
        "report-helper",
        "Whereas legacy apps scan logs, the listing audits security reports.",
      ),
      expectedTasks: [task("audit", "security reports")],
    },
    {
      id: "comparison-while-summarize",
      pairId: "comparison-while-summarize",
      wording: "comparison",
      entry: makeEntry(
        "comparison-while-summarize",
        "notes-helper",
        "Other apps skip notes, while this tool summarizes meeting notes.",
      ),
      expectedTasks: [task("summarize", "meeting notes")],
    },

    // Stated task controls (source-stated values must survive inferFields verbatim)
    {
      id: "stated-over-explicit-subject",
      pairId: "stated-over-explicit-subject",
      wording: "stated-task",
      entry: makeEntry(
        "stated-over-explicit-subject",
        "report-helper",
        "This tool searches files.",
        { value: [task("build", "archive index")], origin: "stated" },
      ),
      expectedTasks: [task("build", "archive index")],
    },
    {
      id: "stated-over-imperative",
      pairId: "stated-over-imperative",
      wording: "stated-task",
      entry: makeEntry(
        "stated-over-imperative",
        "invoice-helper",
        "Search files.",
        { value: [task("compare", "draft invoices")], origin: "stated" },
      ),
      expectedTasks: [task("compare", "draft invoices")],
    },
  ];

function validateCase(
  item: ExplicitSubjectEvaluationCase,
  seen: Set<string>,
): void {
  if (typeof item.id !== "string" || item.id.trim() === "") {
    throw new TypeError("case.id must be a non-empty string");
  }
  if (seen.has(item.id)) {
    throw new TypeError(`duplicate case id: ${item.id}`);
  }
  seen.add(item.id);
  if (typeof item.pairId !== "string" || item.pairId.trim() === "") {
    throw new TypeError(`pairId must be a non-empty string for ${item.id}`);
  }
  if (!wordingSet.has(item.wording)) {
    throw new TypeError(`unsupported wording ${item.wording} for ${item.id}`);
  }
  if (!item.entry || item.entry.id !== item.id) {
    throw new TypeError(`entry.id must match case.id for ${item.id}`);
  }
}

function classifyOutcome(
  expected: Task[] | undefined,
  actual: Task[] | undefined,
): TaskOutcome {
  if (expected === undefined) return "unlabelled";
  if (actual === undefined) return "left-empty";
  return sameValue(actual, expected) ? "correct" : "wrong";
}

function sameTaskListExact(
  left: readonly Task[] | undefined,
  right: readonly Task[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return (
    left.length === right.length &&
    left.every(
      (item, index) =>
        item.verb === right[index]?.verb &&
        item.object === right[index]?.object,
    )
  );
}

/**
 * Evaluates task inference across paired imperative and explicit-subject
 * descriptions alongside third-party, negation, comparison and stated-task
 * controls using inferFields and measureInference without modifying the parser.
 */
export function evaluateExplicitSubjectInference(
  cases: readonly ExplicitSubjectEvaluationCase[] = EXPLICIT_SUBJECT_EVALUATION_CASES,
): ExplicitSubjectEvaluationReport {
  const seen = new Set<string>();
  for (const item of cases) validateCase(item, seen);

  const labelledAll = cases.map((item) => ({
    entry: structuredClone(item.entry),
    ...(item.expectedTasks !== undefined ? { tasks: item.expectedTasks } : {}),
  }));
  const overallTasks = measureInference(labelledAll).tasks;

  const caseResults: ExplicitSubjectCaseResult[] = [];
  let statedChecked = 0;
  let statedPreservedCount = 0;

  for (const item of cases) {
    const inferred = inferFields(structuredClone(item.entry));
    const hasStatedTasks = item.entry.tasks?.origin === "stated";
    const statedPreserved =
      !hasStatedTasks ||
      (inferred.tasks?.origin === "stated" &&
        sameTaskListExact(inferred.tasks.value, item.entry.tasks?.value));

    if (hasStatedTasks) {
      statedChecked++;
      if (statedPreserved) statedPreservedCount++;
    }

    // For outcome classification against measureInference, run inference on a
    // copy with stated tasks removed (matching measureInference's contract).
    const stripped = structuredClone(item.entry);
    delete stripped.category;
    delete stripped.tasks;
    delete stripped.useCases;
    const inferredForScoring = inferFields(stripped);
    const predictedTasks = inferredForScoring.tasks?.value;
    const outcome = classifyOutcome(item.expectedTasks, predictedTasks);

    caseResults.push({
      id: item.id,
      pairId: item.pairId,
      wording: item.wording,
      description: item.entry.description ?? "",
      ...(item.expectedTasks !== undefined
        ? { expectedTasks: structuredClone(item.expectedTasks) }
        : {}),
      ...(predictedTasks !== undefined
        ? { predictedTasks: structuredClone(predictedTasks) }
        : {}),
      ...(inferredForScoring.tasks?.origin !== undefined
        ? { predictedOrigin: inferredForScoring.tasks.origin }
        : {}),
      outcome,
      statedPreserved,
    });
  }

  const byWording: WordingAccuracySummary[] = [];
  for (const wording of WORDING_ORDER) {
    const groupCases = cases.filter((item) => item.wording === wording);
    const groupResults = caseResults.filter((item) => item.wording === wording);
    if (groupCases.length === 0) continue;
    const labelledGroup = groupCases.map((item) => ({
      entry: structuredClone(item.entry),
      ...(item.expectedTasks !== undefined
        ? { tasks: item.expectedTasks }
        : {}),
    }));
    const measured = measureInference(labelledGroup).tasks;
    const groupStatedChecked = groupCases.filter(
      (item) => item.entry.tasks?.origin === "stated",
    ).length;
    const groupStatedPreserved = groupCases.filter(
      (item, index) =>
        item.entry.tasks?.origin === "stated" &&
        groupResults[index]?.statedPreserved === true,
    ).length;
    byWording.push({
      wording,
      total: groupCases.length,
      tasks: measured,
      statedChecked: groupStatedChecked,
      statedPreserved: groupStatedPreserved,
    });
  }

  const byPair = new Map<
    string,
    {
      imperative?: ExplicitSubjectCaseResult;
      explicitSubject?: ExplicitSubjectCaseResult;
    }
  >();
  for (const result of caseResults) {
    if (
      result.wording !== "imperative" &&
      result.wording !== "explicit-subject"
    ) {
      continue;
    }
    const slot = byPair.get(result.pairId) ?? {};
    if (result.wording === "imperative") slot.imperative = result;
    else slot.explicitSubject = result;
    byPair.set(result.pairId, slot);
  }

  const pairs: ChangedPrediction[] = [];
  for (const [pairId, slot] of byPair.entries()) {
    if (!slot.imperative || !slot.explicitSubject) continue;
    const changed = !sameValue(
      slot.imperative.predictedTasks,
      slot.explicitSubject.predictedTasks,
    );
    pairs.push({
      pairId,
      imperativeId: slot.imperative.id,
      explicitSubjectId: slot.explicitSubject.id,
      ...(slot.imperative.expectedTasks !== undefined
        ? { expectedTasks: structuredClone(slot.imperative.expectedTasks) }
        : {}),
      imperativeDescription: slot.imperative.description,
      explicitSubjectDescription: slot.explicitSubject.description,
      ...(slot.imperative.predictedTasks !== undefined
        ? { imperativeTasks: structuredClone(slot.imperative.predictedTasks) }
        : {}),
      ...(slot.explicitSubject.predictedTasks !== undefined
        ? {
            explicitSubjectTasks: structuredClone(
              slot.explicitSubject.predictedTasks,
            ),
          }
        : {}),
      imperativeOutcome: slot.imperative.outcome,
      explicitSubjectOutcome: slot.explicitSubject.outcome,
      changed,
    });
  }

  const changedPredictions = pairs.filter((pair) => pair.changed);

  return {
    validationBasis: "synthetic-hand-labelled-only",
    realAccuracyClaimed: false,
    overallTasks,
    byWording,
    changedPredictions,
    pairs,
    cases: caseResults,
    statedChecked,
    statedPreserved: statedPreservedCount,
  };
}
