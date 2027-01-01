import type { Category, FieldOrigin, IndexEntry, Task } from "./index-entry.ts";
import { inferFields, measureInference, sameValue } from "./infer-fields.ts";

export const MARKDOWN_TABLE_FIELDS = ["category", "tasks", "useCases"] as const;
export type MarkdownTableField = (typeof MARKDOWN_TABLE_FIELDS)[number];

export const MARKDOWN_TABLE_SCENARIOS = [
  "neighboring-supported-unsupported",
  "input-output-columns",
  "empty-cell",
  "header-only",
  "unrelated-setup-table",
  "stated-field-control",
  "unlabelled-observation",
] as const;
export type MarkdownTableScenario = (typeof MARKDOWN_TABLE_SCENARIOS)[number];

export type MarkdownTableOutcome = "correct" | "wrong" | "abstained";

export type MarkdownTableExpected = {
  category?: Category;
  tasks?: Task[];
  useCases?: string[];
};

export type MarkdownTablePair = {
  id: string;
  scenario: MarkdownTableScenario;
  table: IndexEntry;
  prose: IndexEntry;
  /** Hand-sorted labels; omit a field (or the whole object) to keep it unlabelled. */
  expected?: MarkdownTableExpected;
  /** Optional explicit reversed tasks to flag direction reversals in addition to automatic swap detection. */
  reversedTasks?: Task[];
};

export type MarkdownTableFieldCounts = {
  labelled: number;
  correct: number;
  wrong: number;
  abstained: number;
  unlabelled: number;
};

export type MarkdownTableFieldTransition = {
  id: string;
  scenario: MarkdownTableScenario;
  proseOutcome: MarkdownTableOutcome;
  tableOutcome: MarkdownTableOutcome;
  changed: boolean;
  proseValue?: unknown;
  tableValue?: unknown;
  proseOrigin?: FieldOrigin;
  tableOrigin?: FieldOrigin;
};

export type MarkdownTableFieldReport = {
  labelled: number;
  unlabelled: number;
  prose: MarkdownTableFieldCounts;
  table: MarkdownTableFieldCounts;
  transitions: MarkdownTableFieldTransition[];
};

export type TableTaskAnomaly = {
  id: string;
  scenario: MarkdownTableScenario;
  tasks: Task[];
  proseTasks: Task[];
  tableTasks: Task[];
  expectedTasks: Task[];
};

export type MarkdownTableUnlabelledRow = {
  id: string;
  scenario: MarkdownTableScenario;
  prose: Partial<
    Record<MarkdownTableField, { value: unknown; origin?: FieldOrigin }>
  >;
  table: Partial<
    Record<MarkdownTableField, { value: unknown; origin?: FieldOrigin }>
  >;
};

export type MarkdownTableControls = {
  statedFieldsChecked: number;
  statedFieldsPreserved: string[];
  statedFieldsChanged: string[];
  derivedFieldsChecked: number;
  derivedFieldsWithProvenance: number;
  derivedFieldsMissingProvenance: string[];
  inputProvenancePreserved: string[];
  inputProvenanceChanged: string[];
};

export type MarkdownTableAccuracyReport = {
  pendingIssue: 183;
  validationBasis: "explicitly-synthetic-supplied-fixtures-only";
  realAccuracyClaimed: false;
  inferenceRulesChanged: false;
  modelCallsUsed: false;
  totalPairs: number;
  labelledPairCount: number;
  unlabelledPairCount: number;
  fields: Record<MarkdownTableField, MarkdownTableFieldReport>;
  tableOnlyInventedTasks: TableTaskAnomaly[];
  tableOnlyReversedDirections: TableTaskAnomaly[];
  unlabelledPairs: MarkdownTableUnlabelledRow[];
  controls: MarkdownTableControls;
};

const INPUT_PROVENANCE_KEYS = [
  "kind",
  "sources",
  "provider",
  "sourceTags",
  "sourceCategories",
] as const;

const DIRECTION_PREPOSITIONS = ["to", "into", "from"] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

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

function isValidTask(task: unknown): task is Task {
  return (
    isPlainObject(task) &&
    typeof task.verb === "string" &&
    task.verb.trim().length > 0 &&
    typeof task.object === "string" &&
    task.object.trim().length > 0
  );
}

function validateTaskList(tasks: unknown, label: string): void {
  if (!Array.isArray(tasks)) {
    throw new TypeError(`${label} must be an array`);
  }
  for (let index = 0; index < tasks.length; index++) {
    if (!isValidTask(tasks[index])) {
      throw new TypeError(
        `${label}[${index}] must have non-empty verb and object strings`,
      );
    }
  }
}

function validatePair(pair: MarkdownTablePair, seen: Set<string>): void {
  if (!isPlainObject(pair)) {
    throw new TypeError("pair must be a plain object");
  }
  if (typeof pair.id !== "string" || pair.id.trim().length === 0) {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) {
    throw new TypeError(`duplicate fixture id: ${pair.id}`);
  }
  seen.add(pair.id);

  if (!MARKDOWN_TABLE_SCENARIOS.includes(pair.scenario)) {
    throw new TypeError(
      `unsupported scenario for ${pair.id}: ${String(pair.scenario)}`,
    );
  }
  if (!isPlainObject(pair.table) || !isPlainObject(pair.prose)) {
    throw new TypeError(`pair ${pair.id} must include table and prose entries`);
  }
  if (pair.table.id !== pair.id || pair.prose.id !== pair.id) {
    throw new TypeError(`paired entry id mismatch for ${pair.id}`);
  }
  if (typeof pair.table.description !== "string") {
    throw new TypeError(`table.description must be a string for ${pair.id}`);
  }
  if (typeof pair.prose.description !== "string") {
    throw new TypeError(`prose.description must be a string for ${pair.id}`);
  }
  if (pair.expected !== undefined) {
    if (!isPlainObject(pair.expected)) {
      throw new TypeError(`expected must be a plain object for ${pair.id}`);
    }
    if (pair.expected.tasks !== undefined) {
      validateTaskList(pair.expected.tasks, `expected.tasks for ${pair.id}`);
    }
    if (pair.expected.useCases !== undefined) {
      if (!Array.isArray(pair.expected.useCases)) {
        throw new TypeError(
          `expected.useCases must be an array for ${pair.id}`,
        );
      }
    }
  }
  if (pair.reversedTasks !== undefined) {
    validateTaskList(pair.reversedTasks, `reversedTasks for ${pair.id}`);
  }
}

function emptyCounts(): MarkdownTableFieldCounts {
  return {
    labelled: 0,
    correct: 0,
    wrong: 0,
    abstained: 0,
    unlabelled: 0,
  };
}

function emptyFieldReport(): MarkdownTableFieldReport {
  return {
    labelled: 0,
    unlabelled: 0,
    prose: emptyCounts(),
    table: emptyCounts(),
    transitions: [],
  };
}

function fieldOutcome(
  actual: unknown,
  expected: unknown,
): MarkdownTableOutcome {
  if (actual === undefined) return "abstained";
  return sameValue(actual, expected) ? "correct" : "wrong";
}

function sameMarkedField(
  actual: IndexEntry[MarkdownTableField],
  expected: IndexEntry[MarkdownTableField],
): boolean {
  return (
    actual?.origin === expected?.origin &&
    sameValue(actual?.value, expected?.value)
  );
}

function parseDirectionObject(
  object: string,
): { preposition: string; first: string; second: string } | undefined {
  const normalized = normalizeText(object);
  for (const preposition of DIRECTION_PREPOSITIONS) {
    const marker = ` ${preposition} `;
    const index = normalized.indexOf(marker);
    if (index === -1) continue;
    const first = normalized.slice(0, index).trim();
    const second = normalized.slice(index + marker.length).trim();
    if (first && second && first !== second) {
      return { preposition, first, second };
    }
  }
  return undefined;
}

function isReversedTask(
  candidate: Task,
  expectedTasks: readonly Task[],
  explicitReversedKeys: ReadonlySet<string>,
): boolean {
  if (explicitReversedKeys.has(taskKey(candidate))) return true;
  const parsedCandidate = parseDirectionObject(candidate.object);
  if (!parsedCandidate) return false;
  const candidateVerb = normalizeText(candidate.verb);
  return expectedTasks.some((expected) => {
    if (normalizeText(expected.verb) !== candidateVerb) return false;
    const parsedExpected = parseDirectionObject(expected.object);
    if (!parsedExpected) return false;
    return (
      parsedCandidate.preposition === parsedExpected.preposition &&
      parsedCandidate.first === parsedExpected.second &&
      parsedCandidate.second === parsedExpected.first
    );
  });
}

function stripInferredTargets(entry: IndexEntry): IndexEntry {
  const stripped = structuredClone(entry);
  for (const field of MARKDOWN_TABLE_FIELDS) {
    delete stripped[field];
  }
  return stripped;
}

function hasAnyLabel(expected: MarkdownTableExpected | undefined): boolean {
  if (!expected) return false;
  return MARKDOWN_TABLE_FIELDS.some((field) => expected[field] !== undefined);
}

/**
 * Measures inference on descriptions that list capabilities in a Markdown
 * table paired against prose equivalents, using `inferFields` on both without
 * altering production heuristics or making model calls.
 */
export function measureMarkdownTableAccuracy(
  pairs: readonly MarkdownTablePair[],
): MarkdownTableAccuracyReport {
  const seen = new Set<string>();
  const fields: Record<MarkdownTableField, MarkdownTableFieldReport> = {
    category: emptyFieldReport(),
    tasks: emptyFieldReport(),
    useCases: emptyFieldReport(),
  };
  const tableOnlyInventedTasks: TableTaskAnomaly[] = [];
  const tableOnlyReversedDirections: TableTaskAnomaly[] = [];
  const unlabelledPairs: MarkdownTableUnlabelledRow[] = [];

  const statedFieldsPreserved: string[] = [];
  const statedFieldsChanged: string[] = [];
  const derivedFieldsMissingProvenance: string[] = [];
  const inputProvenancePreserved: string[] = [];
  const inputProvenanceChanged: string[] = [];

  const proseMeasureInputs: Array<{
    entry: IndexEntry;
    category?: Category;
    tasks?: Task[];
    useCases?: string[];
  }> = [];
  const tableMeasureInputs: Array<{
    entry: IndexEntry;
    category?: Category;
    tasks?: Task[];
    useCases?: string[];
  }> = [];

  let labelledPairCount = 0;
  let unlabelledPairCount = 0;
  let statedFieldsChecked = 0;
  let derivedFieldsChecked = 0;
  let derivedFieldsWithProvenance = 0;

  for (const pair of pairs) {
    validatePair(pair, seen);

    const proseOriginal = structuredClone(pair.prose);
    const tableOriginal = structuredClone(pair.table);

    // Run inferFields on clones keeping any stated fields to verify survival & provenance.
    const proseWithStated = inferFields(structuredClone(pair.prose));
    const tableWithStated = inferFields(structuredClone(pair.table));

    let pairHasStated = false;
    let pairStatedOk = true;
    for (const side of [
      { label: "prose", original: proseOriginal, inferred: proseWithStated },
      { label: "table", original: tableOriginal, inferred: tableWithStated },
    ] as const) {
      for (const field of MARKDOWN_TABLE_FIELDS) {
        const before = side.original[field];
        const after = side.inferred[field];
        if (before?.origin === "stated") {
          pairHasStated = true;
          statedFieldsChecked++;
          if (!sameMarkedField(after, before)) {
            pairStatedOk = false;
          }
        } else if (after !== undefined) {
          derivedFieldsChecked++;
          if (after.origin === "worked-out") {
            derivedFieldsWithProvenance++;
          } else {
            derivedFieldsMissingProvenance.push(
              `${pair.id}:${side.label}:${field}`,
            );
          }
        }
      }
    }
    if (pairHasStated) {
      if (pairStatedOk) statedFieldsPreserved.push(pair.id);
      else statedFieldsChanged.push(pair.id);
    }

    const provenanceOk = INPUT_PROVENANCE_KEYS.every(
      (key) =>
        JSON.stringify(proseWithStated[key]) ===
          JSON.stringify(proseOriginal[key]) &&
        JSON.stringify(tableWithStated[key]) ===
          JSON.stringify(tableOriginal[key]),
    );
    if (provenanceOk) inputProvenancePreserved.push(pair.id);
    else inputProvenanceChanged.push(pair.id);

    // Run inferFields on stripped inputs so stated labels do not mask rule accuracy.
    const proseInferred = inferFields(stripInferredTargets(pair.prose));
    const tableInferred = inferFields(stripInferredTargets(pair.table));

    if (!hasAnyLabel(pair.expected)) {
      unlabelledPairCount++;
      const row: MarkdownTableUnlabelledRow = {
        id: pair.id,
        scenario: pair.scenario,
        prose: {},
        table: {},
      };
      for (const field of MARKDOWN_TABLE_FIELDS) {
        fields[field].unlabelled++;
        fields[field].prose.unlabelled++;
        fields[field].table.unlabelled++;
        if (proseInferred[field] !== undefined) {
          row.prose[field] = {
            value: structuredClone(proseInferred[field]!.value),
            origin: proseInferred[field]!.origin,
          };
        }
        if (tableInferred[field] !== undefined) {
          row.table[field] = {
            value: structuredClone(tableInferred[field]!.value),
            origin: tableInferred[field]!.origin,
          };
        }
      }
      unlabelledPairs.push(row);
      continue;
    }

    labelledPairCount++;
    const expected = pair.expected!;
    proseMeasureInputs.push({
      entry: structuredClone(pair.prose),
      ...(expected.category === undefined
        ? {}
        : { category: expected.category }),
      ...(expected.tasks === undefined
        ? {}
        : { tasks: cloneTasks(expected.tasks) }),
      ...(expected.useCases === undefined
        ? {}
        : { useCases: [...expected.useCases] }),
    });
    tableMeasureInputs.push({
      entry: structuredClone(pair.table),
      ...(expected.category === undefined
        ? {}
        : { category: expected.category }),
      ...(expected.tasks === undefined
        ? {}
        : { tasks: cloneTasks(expected.tasks) }),
      ...(expected.useCases === undefined
        ? {}
        : { useCases: [...expected.useCases] }),
    });

    for (const field of MARKDOWN_TABLE_FIELDS) {
      const expectedValue = expected[field];
      const report = fields[field];
      if (expectedValue === undefined) {
        report.unlabelled++;
        report.prose.unlabelled++;
        report.table.unlabelled++;
        continue;
      }
      const proseValue = proseInferred[field]?.value;
      const tableValue = tableInferred[field]?.value;
      const proseOutcome = fieldOutcome(proseValue, expectedValue);
      const tableOutcome = fieldOutcome(tableValue, expectedValue);

      report.labelled++;
      report.prose.labelled++;
      report.table.labelled++;
      report.prose[proseOutcome]++;
      report.table[tableOutcome]++;
      report.transitions.push({
        id: pair.id,
        scenario: pair.scenario,
        proseOutcome,
        tableOutcome,
        changed: !sameValue(proseValue, tableValue),
        ...(proseValue === undefined ? {} : { proseValue }),
        ...(tableValue === undefined ? {} : { tableValue }),
        ...(proseInferred[field]?.origin === undefined
          ? {}
          : { proseOrigin: proseInferred[field]!.origin }),
        ...(tableInferred[field]?.origin === undefined
          ? {}
          : { tableOrigin: tableInferred[field]!.origin }),
      });
    }

    if (expected.tasks !== undefined) {
      const expectedTasks = cloneTasks(expected.tasks);
      const proseTasks = cloneTasks(proseInferred.tasks?.value);
      const tableTasks = cloneTasks(tableInferred.tasks?.value);
      const expectedKeys = new Set(expectedTasks.map(taskKey));
      const proseKeys = new Set(proseTasks.map(taskKey));
      const explicitReversedKeys = new Set(
        (pair.reversedTasks ?? []).map(taskKey),
      );

      const invented = tableTasks.filter(
        (task) =>
          !proseKeys.has(taskKey(task)) && !expectedKeys.has(taskKey(task)),
      );
      if (invented.length > 0) {
        tableOnlyInventedTasks.push({
          id: pair.id,
          scenario: pair.scenario,
          tasks: invented,
          proseTasks,
          tableTasks,
          expectedTasks,
        });
      }

      const reversed = tableTasks.filter(
        (task) =>
          !proseKeys.has(taskKey(task)) &&
          isReversedTask(task, expectedTasks, explicitReversedKeys),
      );
      if (reversed.length > 0) {
        tableOnlyReversedDirections.push({
          id: pair.id,
          scenario: pair.scenario,
          tasks: reversed,
          proseTasks,
          tableTasks,
          expectedTasks,
        });
      }
    }
  }

  // Cross-check counts against the repository's existing measureInference evaluator.
  const evaluatedProse = measureInference(proseMeasureInputs);
  const evaluatedTable = measureInference(tableMeasureInputs);
  for (const field of MARKDOWN_TABLE_FIELDS) {
    const report = fields[field];
    const p = evaluatedProse[field];
    const t = evaluatedTable[field];
    if (
      report.prose.correct !== p.correct ||
      report.prose.wrong !== p.wrong ||
      report.prose.abstained !== p.leftEmpty ||
      report.table.correct !== t.correct ||
      report.table.wrong !== t.wrong ||
      report.table.abstained !== t.leftEmpty
    ) {
      throw new Error(
        `table/prose counts disagree with measureInference for ${field}`,
      );
    }
  }

  return {
    pendingIssue: 183,
    validationBasis: "explicitly-synthetic-supplied-fixtures-only",
    realAccuracyClaimed: false,
    inferenceRulesChanged: false,
    modelCallsUsed: false,
    totalPairs: pairs.length,
    labelledPairCount,
    unlabelledPairCount,
    fields,
    tableOnlyInventedTasks,
    tableOnlyReversedDirections,
    unlabelledPairs,
    controls: {
      statedFieldsChecked,
      statedFieldsPreserved,
      statedFieldsChanged,
      derivedFieldsChecked,
      derivedFieldsWithProvenance,
      derivedFieldsMissingProvenance,
      inputProvenancePreserved,
      inputProvenanceChanged,
    },
  };
}

function syntheticEntry(
  id: string,
  description: string,
  overrides: Partial<IndexEntry> = {},
): IndexEntry {
  return {
    id,
    name: "Table Fixture Helper",
    kind: { value: "skill", origin: "stated" },
    description,
    sources: { value: ["synthetic-markdown-table-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

/**
 * Synthetic offline fixture pairs covering supported and unsupported actions in
 * neighboring rows, separate input and output columns, an empty cell, a header
 * with no examples, an unrelated setup table, a pre-existing stated control,
 * and an unlabelled observation kept separate from accuracy totals.
 */
export function createSyntheticMarkdownTablePairs(): MarkdownTablePair[] {
  return [
    {
      id: "syn-table-neighboring-supported-unsupported",
      scenario: "neighboring-supported-unsupported",
      prose: syntheticEntry(
        "syn-table-neighboring-supported-unsupported",
        "Check JSON schemas. Do not audit network traffic. Use when validating config files.",
      ),
      table: syntheticEntry(
        "syn-table-neighboring-supported-unsupported",
        [
          "Capabilities:",
          "",
          "| Action | Supported |",
          "| --- | --- |",
          "| Check JSON schemas | Yes |",
          "| Audit network traffic | No |",
          "",
          "Use when validating config files.",
        ].join("\n"),
      ),
      expected: {
        category: "testing-and-quality",
        tasks: [{ verb: "check", object: "JSON schemas" }],
        useCases: ["validating config files"],
      },
    },
    {
      id: "syn-table-input-output-columns",
      scenario: "input-output-columns",
      prose: syntheticEntry(
        "syn-table-input-output-columns",
        "Convert CSV to JSON. Use when exporting reports.",
      ),
      table: syntheticEntry(
        "syn-table-input-output-columns",
        [
          "| Input | Output | Action |",
          "| --- | --- | --- |",
          "| CSV | JSON | Convert CSV to JSON |",
          "",
          "Use when exporting reports.",
        ].join("\n"),
      ),
      expected: {
        category: "data-and-analysis",
        tasks: [{ verb: "convert", object: "CSV to JSON" }],
        useCases: ["exporting reports"],
      },
      reversedTasks: [{ verb: "convert", object: "JSON to CSV" }],
    },
    {
      id: "syn-table-empty-cell",
      scenario: "empty-cell",
      prose: syntheticEntry(
        "syn-table-empty-cell",
        "Extract text from PDF files.",
      ),
      table: syntheticEntry(
        "syn-table-empty-cell",
        [
          "| Action | Notes |",
          "| --- | --- |",
          "| Extract text from PDF files | |",
          "|  | Optional metadata |",
        ].join("\n"),
      ),
      expected: {
        category: "documents-and-files",
        tasks: [{ verb: "extract", object: "text from PDF files" }],
        useCases: [],
      },
    },
    {
      id: "syn-table-header-only",
      scenario: "header-only",
      prose: syntheticEntry(
        "syn-table-header-only",
        "Capabilities listed by input and output.",
      ),
      table: syntheticEntry(
        "syn-table-header-only",
        ["| Action | Input | Output |", "| --- | --- | --- |"].join("\n"),
      ),
      expected: {
        category: "other",
        tasks: [],
        useCases: [],
      },
    },
    {
      id: "syn-table-unrelated-setup-table",
      scenario: "unrelated-setup-table",
      prose: syntheticEntry(
        "syn-table-unrelated-setup-table",
        "Summarize meeting notes. Requires Node 22 and local config.",
      ),
      table: syntheticEntry(
        "syn-table-unrelated-setup-table",
        [
          "| Setting | Value |",
          "| --- | --- |",
          "| Runtime | Node 22 |",
          "| Config | local |",
          "",
          "Summarize meeting notes.",
        ].join("\n"),
      ),
      expected: {
        category: "communication",
        tasks: [{ verb: "summarize", object: "meeting notes" }],
        useCases: [],
      },
    },
    {
      id: "syn-table-stated-field-control",
      scenario: "stated-field-control",
      prose: syntheticEntry(
        "syn-table-stated-field-control",
        "Draft release notes.",
        {
          category: { value: "writing-and-content", origin: "stated" },
          tasks: {
            value: [{ verb: "draft", object: "release notes" }],
            origin: "stated",
          },
          useCases: { value: ["shipping a release"], origin: "stated" },
        },
      ),
      table: syntheticEntry(
        "syn-table-stated-field-control",
        [
          "| Action | Output |",
          "| --- | --- |",
          "| Draft release notes | Markdown |",
        ].join("\n"),
        {
          category: { value: "writing-and-content", origin: "stated" },
          tasks: {
            value: [{ verb: "draft", object: "release notes" }],
            origin: "stated",
          },
          useCases: { value: ["shipping a release"], origin: "stated" },
        },
      ),
      expected: {
        category: "writing-and-content",
        tasks: [{ verb: "draft", object: "release notes" }],
        useCases: ["shipping a release"],
      },
    },
    {
      id: "syn-table-unlabelled-observation",
      scenario: "unlabelled-observation",
      prose: syntheticEntry(
        "syn-table-unlabelled-observation",
        "Scan container images for vulnerabilities.",
      ),
      table: syntheticEntry(
        "syn-table-unlabelled-observation",
        [
          "| Target | Action |",
          "| --- | --- |",
          "| Container images | Scan container images for vulnerabilities |",
        ].join("\n"),
      ),
    },
  ];
}
