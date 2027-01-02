import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "../packages/core/src/index-entry.ts";

export type SectionKind =
  | "supported"
  | "manual-steps"
  | "limitations"
  | "return-to-supported"
  | "explicit-source-task";

export type HeadingStyle = "sentence" | "colon-newline" | "markdown-newline";

export type TaskOriginSummary = FieldOrigin | "missing";

export type SectionBoundaryCase = {
  readonly id: string;
  readonly pairId: string;
  readonly section: SectionKind;
  readonly headingStyle: HeadingStyle;
  readonly headingLabel: string;
  readonly targetVerb: string;
  readonly entry: IndexEntry;
  readonly expectedTasks: readonly Task[];
  readonly forbiddenTasks: readonly Task[];
  readonly rationale: string;
};

export type MeasureSectionBoundariesOptions = {
  readonly infer?: (entry: IndexEntry) => IndexEntry;
};

export type SectionBoundaryCaseResult = {
  readonly id: string;
  readonly pairId: string;
  readonly section: SectionKind;
  readonly headingStyle: HeadingStyle;
  readonly headingLabel: string;
  readonly targetVerb: string;
  readonly entryId: string;
  readonly inputTasksOrigin: TaskOriginSummary;
  readonly outputTasksOrigin: TaskOriginSummary;
  readonly statedPreserved: boolean | null;
  readonly expectedTasks: readonly Task[];
  readonly forbiddenTasks: readonly Task[];
  readonly actualTasks: readonly Task[];
  readonly matchedTasks: readonly Task[];
  readonly falseAttributions: readonly Task[];
  readonly missedTasks: readonly Task[];
  readonly unexpectedTasks: readonly Task[];
  readonly abstained: boolean;
  readonly disagreement: boolean;
  readonly rationale: string;
};

export type SectionBucketSummary = {
  readonly cases: number;
  readonly disagreementCases: number;
  readonly falseAttributionCases: number;
  readonly falseAttributionsTotal: number;
  readonly missedTaskCases: number;
  readonly missedTasksTotal: number;
  readonly unexpectedTasksTotal: number;
  readonly abstentions: number;
  readonly expectedAbstentions: number;
  readonly matchedTasksTotal: number;
  readonly expectedTasksTotal: number;
};

export type SectionBoundaryDisagreement = {
  readonly id: string;
  readonly section: SectionKind;
  readonly headingStyle: HeadingStyle;
  readonly headingLabel: string;
  readonly outputTasksOrigin: TaskOriginSummary;
  readonly statedPreserved: boolean | null;
  readonly abstained: boolean;
  readonly expectedTasks: readonly Task[];
  readonly actualTasks: readonly Task[];
  readonly falseAttributions: readonly Task[];
  readonly missedTasks: readonly Task[];
  readonly unexpectedTasks: readonly Task[];
  readonly rationale: string;
};

export type SectionBoundaryReport = {
  readonly provenance: {
    readonly dataKind: "synthetic-section-boundary-fixtures";
    readonly isSynthetic: true;
    readonly claimsRealListingAccuracy: false;
    readonly holdNotice: string;
    readonly note: string;
  };
  readonly totals: SectionBucketSummary;
  readonly statedPreservation: {
    readonly total: number;
    readonly preserved: number;
    readonly altered: number;
    readonly alteredIds: readonly string[];
  };
  readonly bySection: Readonly<Record<SectionKind, SectionBucketSummary>>;
  readonly byHeadingStyle: Readonly<Record<HeadingStyle, SectionBucketSummary>>;
  readonly disagreements: readonly SectionBoundaryDisagreement[];
  readonly cases: readonly SectionBoundaryCaseResult[];
};

const SECTION_ORDER: readonly SectionKind[] = [
  "supported",
  "manual-steps",
  "limitations",
  "return-to-supported",
  "explicit-source-task",
];

const HEADING_STYLE_ORDER: readonly HeadingStyle[] = [
  "sentence",
  "colon-newline",
  "markdown-newline",
];

const VALID_SECTIONS: ReadonlySet<string> = new Set(SECTION_ORDER);
const VALID_HEADING_STYLES: ReadonlySet<string> = new Set(HEADING_STYLE_ORDER);

const task = (verb: string, object: string): Task => ({ verb, object });

function statedTasks(
  values: readonly Task[],
): NonNullable<IndexEntry["tasks"]> {
  return {
    value: values.map((item) => task(item.verb, item.object)),
    origin: "stated",
  };
}

function makeSyntheticEntry(
  id: string,
  name: string,
  description: string,
  tasks?: IndexEntry["tasks"],
): IndexEntry {
  const entry: IndexEntry = {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-section-boundaries"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (tasks) entry.tasks = tasks;
  return checkIndexEntry(entry);
}

function formatTask(item: Task): string {
  return `${item.verb} ${item.object}`;
}

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function sameTask(left: Task, right: Task): boolean {
  return (
    normalizeText(left.verb) === normalizeText(right.verb) &&
    normalizeText(left.object) === normalizeText(right.object)
  );
}

function sameTaskListExact(
  left: readonly Task[] | undefined,
  right: readonly Task[] | undefined,
): boolean {
  if (!left || !right || left.length !== right.length) return false;
  return left.every(
    (item, index) =>
      item.verb === right[index]?.verb && item.object === right[index]?.object,
  );
}

function hasTask(tasks: readonly Task[], target: Task): boolean {
  return tasks.some((item) => sameTask(item, target));
}

function tasksOrigin(entry: IndexEntry): TaskOriginSummary {
  return entry.tasks ? entry.tasks.origin : "missing";
}

function cloneEntry(entry: IndexEntry): IndexEntry {
  return structuredClone(entry);
}

function copyTasks(tasks: readonly Task[]): Task[] {
  return tasks.map((item) => task(item.verb, item.object));
}

function emptyBucket(): {
  cases: number;
  disagreementCases: number;
  falseAttributionCases: number;
  falseAttributionsTotal: number;
  missedTaskCases: number;
  missedTasksTotal: number;
  unexpectedTasksTotal: number;
  abstentions: number;
  expectedAbstentions: number;
  matchedTasksTotal: number;
  expectedTasksTotal: number;
} {
  return {
    cases: 0,
    disagreementCases: 0,
    falseAttributionCases: 0,
    falseAttributionsTotal: 0,
    missedTaskCases: 0,
    missedTasksTotal: 0,
    unexpectedTasksTotal: 0,
    abstentions: 0,
    expectedAbstentions: 0,
    matchedTasksTotal: 0,
    expectedTasksTotal: 0,
  };
}

function addResultToBucket(
  bucket: ReturnType<typeof emptyBucket>,
  result: SectionBoundaryCaseResult,
): void {
  bucket.cases += 1;
  if (result.disagreement) bucket.disagreementCases += 1;
  if (result.falseAttributions.length > 0) bucket.falseAttributionCases += 1;
  bucket.falseAttributionsTotal += result.falseAttributions.length;
  if (result.missedTasks.length > 0) bucket.missedTaskCases += 1;
  bucket.missedTasksTotal += result.missedTasks.length;
  bucket.unexpectedTasksTotal += result.unexpectedTasks.length;
  if (result.abstained) bucket.abstentions += 1;
  if (result.expectedTasks.length === 0) bucket.expectedAbstentions += 1;
  bucket.matchedTasksTotal += result.matchedTasks.length;
  bucket.expectedTasksTotal += result.expectedTasks.length;
}

function validateTaskList(tasks: readonly Task[], label: string): void {
  if (!Array.isArray(tasks)) {
    throw new TypeError(`${label} must be an array`);
  }
  for (let index = 0; index < tasks.length; index += 1) {
    const item = tasks[index];
    if (
      !item ||
      typeof item.verb !== "string" ||
      item.verb.trim() === "" ||
      typeof item.object !== "string" ||
      item.object.trim() === ""
    ) {
      throw new TypeError(
        `${label}[${index}] must have non-empty verb and object strings`,
      );
    }
  }
}

function validateCases(cases: readonly SectionBoundaryCase[]): void {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new TypeError(
      "cases must be a non-empty array with at least one item",
    );
  }
  const seenIds = new Set<string>();
  const seenEntryIds = new Set<string>();
  for (const item of cases) {
    if (typeof item.id !== "string" || item.id.trim() === "") {
      throw new TypeError("case.id must be a non-empty string");
    }
    if (seenIds.has(item.id)) {
      throw new TypeError(`duplicate case id: ${item.id}`);
    }
    seenIds.add(item.id);

    if (typeof item.pairId !== "string" || item.pairId.trim() === "") {
      throw new TypeError(`case.pairId must be a non-empty string: ${item.id}`);
    }
    if (!VALID_SECTIONS.has(item.section)) {
      throw new TypeError(
        `invalid section for ${item.id}: ${String(item.section)}`,
      );
    }
    if (!VALID_HEADING_STYLES.has(item.headingStyle)) {
      throw new TypeError(
        `invalid headingStyle for ${item.id}: ${String(item.headingStyle)}`,
      );
    }
    if (
      typeof item.headingLabel !== "string" ||
      item.headingLabel.trim() === ""
    ) {
      throw new TypeError(
        `case.headingLabel must be a non-empty string: ${item.id}`,
      );
    }
    if (typeof item.targetVerb !== "string" || item.targetVerb.trim() === "") {
      throw new TypeError(
        `case.targetVerb must be a non-empty string: ${item.id}`,
      );
    }
    if (typeof item.rationale !== "string" || item.rationale.trim() === "") {
      throw new TypeError(
        `case.rationale must be a non-empty string: ${item.id}`,
      );
    }

    checkIndexEntry(item.entry);
    if (seenEntryIds.has(item.entry.id)) {
      throw new TypeError(`duplicate entry id: ${item.entry.id}`);
    }
    seenEntryIds.add(item.entry.id);

    validateTaskList(item.expectedTasks, `${item.id}.expectedTasks`);
    validateTaskList(item.forbiddenTasks, `${item.id}.forbiddenTasks`);
  }
}

type HeadingTripleSpec = {
  readonly pairId: string;
  readonly name: string;
  readonly verb: string;
  readonly object: string;
  readonly headingStyle: HeadingStyle;
  readonly supportedHeading: string;
  readonly manualHeading: string;
  readonly limitationsHeading: string;
  readonly separator: string;
};

function buildTriple(spec: HeadingTripleSpec): SectionBoundaryCase[] {
  const target = task(spec.verb, spec.object);
  const phrase = `${spec.verb[0]!.toUpperCase()}${spec.verb.slice(1)} ${spec.object}.`;
  return [
    {
      id: `${spec.pairId}:supported`,
      pairId: spec.pairId,
      section: "supported",
      headingStyle: spec.headingStyle,
      headingLabel: spec.supportedHeading,
      targetVerb: spec.verb,
      entry: makeSyntheticEntry(
        `skill:synthetic/${spec.pairId}-supported`,
        spec.name,
        `${spec.supportedHeading}${spec.separator}${phrase}`,
      ),
      expectedTasks: [target],
      forbiddenTasks: [],
      rationale:
        "Hand label: imperative appears under a supported-actions heading and should be inferred.",
    },
    {
      id: `${spec.pairId}:manual-steps`,
      pairId: spec.pairId,
      section: "manual-steps",
      headingStyle: spec.headingStyle,
      headingLabel: spec.manualHeading,
      targetVerb: spec.verb,
      entry: makeSyntheticEntry(
        `skill:synthetic/${spec.pairId}-manual-steps`,
        spec.name,
        `${spec.manualHeading}${spec.separator}${phrase}`,
      ),
      expectedTasks: [],
      forbiddenTasks: [target],
      rationale:
        "Hand label: identical imperative appears under a manual-steps heading; inference should abstain.",
    },
    {
      id: `${spec.pairId}:limitations`,
      pairId: spec.pairId,
      section: "limitations",
      headingStyle: spec.headingStyle,
      headingLabel: spec.limitationsHeading,
      targetVerb: spec.verb,
      entry: makeSyntheticEntry(
        `skill:synthetic/${spec.pairId}-limitations`,
        spec.name,
        `${spec.limitationsHeading}${spec.separator}${phrase}`,
      ),
      expectedTasks: [],
      forbiddenTasks: [target],
      rationale:
        "Hand label: identical imperative appears under a limitations heading; inference should abstain.",
    },
  ];
}

/**
 * Builds hand-labelled offline synthetic fixtures pairing supported actions
 * with identical imperative verbs under manual-steps and limitations headings,
 * plus return-to-supported sequences and explicit source-stated task controls.
 *
 * These are synthetic fixtures only, not real listings.
 */
export function buildSectionBoundaryFixtures(): readonly SectionBoundaryCase[] {
  const triples: readonly HeadingTripleSpec[] = [
    {
      pairId: "check-invoices-sentence",
      name: "invoice-helper",
      verb: "check",
      object: "invoices",
      headingStyle: "sentence",
      supportedHeading: "Supported actions.",
      manualHeading: "Manual steps.",
      limitationsHeading: "Limitations.",
      separator: " ",
    },
    {
      pairId: "audit-reports-sentence",
      name: "report-helper",
      verb: "audit",
      object: "reports",
      headingStyle: "sentence",
      supportedHeading: "Supported actions.",
      manualHeading: "Manual steps.",
      limitationsHeading: "Limitations.",
      separator: " ",
    },
    {
      pairId: "scan-containers-sentence",
      name: "container-helper",
      verb: "scan",
      object: "containers",
      headingStyle: "sentence",
      supportedHeading: "Supported actions.",
      manualHeading: "Manual steps.",
      limitationsHeading: "Limitations.",
      separator: " ",
    },
    {
      pairId: "convert-pdf-sentence",
      name: "file-helper",
      verb: "convert",
      object: "PDF files",
      headingStyle: "sentence",
      supportedHeading: "Supported actions.",
      manualHeading: "Manual steps.",
      limitationsHeading: "Limitations.",
      separator: " ",
    },
    {
      pairId: "check-invoices-colon",
      name: "invoice-helper",
      verb: "check",
      object: "invoices",
      headingStyle: "colon-newline",
      supportedHeading: "Supported actions:",
      manualHeading: "Manual steps:",
      limitationsHeading: "Limitations:",
      separator: "\n",
    },
    {
      pairId: "audit-reports-markdown",
      name: "report-helper",
      verb: "audit",
      object: "reports",
      headingStyle: "markdown-newline",
      supportedHeading: "## Supported actions",
      manualHeading: "## Manual steps",
      limitationsHeading: "## Limitations",
      separator: "\n",
    },
  ];

  const cases: SectionBoundaryCase[] = triples.flatMap(buildTriple);

  cases.push(
    {
      id: "return-after-manual-sentence",
      pairId: "return-sequence-invoice",
      section: "return-to-supported",
      headingStyle: "sentence",
      headingLabel: "Supported actions. / Manual steps. / Supported actions.",
      targetVerb: "calculate",
      entry: makeSyntheticEntry(
        "skill:synthetic/return-after-manual-sentence",
        "finance-helper",
        "Supported actions. Check invoices. Manual steps. Audit reports. Supported actions. Calculate tax totals.",
      ),
      expectedTasks: [
        task("check", "invoices"),
        task("calculate", "tax totals"),
      ],
      forbiddenTasks: [task("audit", "reports")],
      rationale:
        "Hand label: only the two imperatives under Supported actions are offered; the middle Manual steps item must be excluded.",
    },
    {
      id: "return-after-limitations-sentence",
      pairId: "return-sequence-ops",
      section: "return-to-supported",
      headingStyle: "sentence",
      headingLabel: "Supported actions. / Limitations. / Supported actions.",
      targetVerb: "monitor",
      entry: makeSyntheticEntry(
        "skill:synthetic/return-after-limitations-sentence",
        "ops-helper",
        "Supported actions. Scan containers. Limitations. Convert PDF files. Supported actions. Monitor servers.",
      ),
      expectedTasks: [task("scan", "containers"), task("monitor", "servers")],
      forbiddenTasks: [task("convert", "PDF files")],
      rationale:
        "Hand label: returning to Supported actions restores inference for Monitor servers while excluding the Limitations item.",
    },
    {
      id: "return-after-manual-markdown",
      pairId: "return-sequence-markdown",
      section: "return-to-supported",
      headingStyle: "markdown-newline",
      headingLabel:
        "## Supported actions / ## Manual steps / ## Supported actions",
      targetVerb: "calculate",
      entry: makeSyntheticEntry(
        "skill:synthetic/return-after-manual-markdown",
        "finance-helper",
        "## Supported actions\nCheck invoices.\n\n## Manual steps\nAudit reports.\n\n## Supported actions\nCalculate tax totals.",
      ),
      expectedTasks: [
        task("check", "invoices"),
        task("calculate", "tax totals"),
      ],
      forbiddenTasks: [task("audit", "reports")],
      rationale:
        "Hand label: markdown heading boundaries separate supported actions from manual steps and return to supported actions.",
    },
    {
      id: "explicit-source-under-manual-and-limitations",
      pairId: "explicit-source-finance",
      section: "explicit-source-task",
      headingStyle: "sentence",
      headingLabel: "Manual steps. / Limitations.",
      targetVerb: "calculate",
      entry: makeSyntheticEntry(
        "skill:synthetic/explicit-source-under-manual-and-limitations",
        "finance-helper",
        "Manual steps. Check invoices. Limitations. Audit reports.",
        statedTasks([task("calculate", "tax totals")]),
      ),
      expectedTasks: [task("calculate", "tax totals")],
      forbiddenTasks: [task("check", "invoices"), task("audit", "reports")],
      rationale:
        "Hand label: source-stated task must stay intact verbatim and must not be replaced by manual-steps or limitations text.",
    },
    {
      id: "explicit-source-under-return-sequence",
      pairId: "explicit-source-ops",
      section: "explicit-source-task",
      headingStyle: "sentence",
      headingLabel: "Supported actions. / Limitations. / Supported actions.",
      targetVerb: "summarize",
      entry: makeSyntheticEntry(
        "skill:synthetic/explicit-source-under-return-sequence",
        "ops-helper",
        "Supported actions. Scan containers. Limitations. Convert PDF files. Supported actions. Monitor servers.",
        statedTasks([task("summarize", "release notes")]),
      ),
      expectedTasks: [task("summarize", "release notes")],
      forbiddenTasks: [task("convert", "PDF files")],
      rationale:
        "Hand label: source-stated task must stay intact verbatim even when the description contains supported and limitations sections.",
    },
  );

  return cases;
}

function evaluateCase(
  item: SectionBoundaryCase,
  infer: (entry: IndexEntry) => IndexEntry,
): SectionBoundaryCaseResult {
  const inputTasksOrigin = tasksOrigin(item.entry);
  const inputStated =
    inputTasksOrigin === "stated" ? item.entry.tasks?.value : undefined;
  const output = infer(cloneEntry(item.entry));
  const outputTasksOrigin = tasksOrigin(output);
  const actualTasks = output.tasks?.value ? copyTasks(output.tasks.value) : [];

  const statedPreserved =
    inputStated === undefined
      ? null
      : outputTasksOrigin === "stated" &&
        sameTaskListExact(output.tasks?.value, inputStated);

  const matchedTasks = item.expectedTasks.filter((expected) =>
    hasTask(actualTasks, expected),
  );
  const missedTasks = item.expectedTasks.filter(
    (expected) => !hasTask(actualTasks, expected),
  );
  const falseAttributions = actualTasks.filter((actual) =>
    hasTask(item.forbiddenTasks, actual),
  );
  const unexpectedTasks = actualTasks.filter(
    (actual) =>
      !hasTask(item.expectedTasks, actual) &&
      !hasTask(item.forbiddenTasks, actual),
  );
  const abstained = actualTasks.length === 0;
  const disagreement =
    falseAttributions.length > 0 ||
    missedTasks.length > 0 ||
    unexpectedTasks.length > 0 ||
    statedPreserved === false;

  return {
    id: item.id,
    pairId: item.pairId,
    section: item.section,
    headingStyle: item.headingStyle,
    headingLabel: item.headingLabel,
    targetVerb: item.targetVerb,
    entryId: item.entry.id,
    inputTasksOrigin,
    outputTasksOrigin,
    statedPreserved,
    expectedTasks: copyTasks(item.expectedTasks),
    forbiddenTasks: copyTasks(item.forbiddenTasks),
    actualTasks,
    matchedTasks,
    falseAttributions,
    missedTasks,
    unexpectedTasks,
    abstained,
    disagreement,
    rationale: item.rationale,
  };
}

/**
 * Feeds hand-labelled synthetic section-boundary fixtures through the existing
 * inference API and records false attributions, missed tasks, abstentions,
 * stated-label preservation, and actual disagreements by section. Does not
 * modify inference rules.
 */
export function measureSectionBoundaries(
  cases: readonly SectionBoundaryCase[] = buildSectionBoundaryFixtures(),
  options: MeasureSectionBoundariesOptions = {},
): SectionBoundaryReport {
  validateCases(cases);
  const infer = options.infer === undefined ? inferFields : options.infer;
  if (typeof infer !== "function") {
    throw new TypeError("options.infer must be a function");
  }

  const totals = emptyBucket();
  const bySection: Record<SectionKind, ReturnType<typeof emptyBucket>> = {
    supported: emptyBucket(),
    "manual-steps": emptyBucket(),
    limitations: emptyBucket(),
    "return-to-supported": emptyBucket(),
    "explicit-source-task": emptyBucket(),
  };
  const byHeadingStyle: Record<HeadingStyle, ReturnType<typeof emptyBucket>> = {
    sentence: emptyBucket(),
    "colon-newline": emptyBucket(),
    "markdown-newline": emptyBucket(),
  };

  let statedTotal = 0;
  let statedPreservedCount = 0;
  const alteredIds: string[] = [];

  const results: SectionBoundaryCaseResult[] = [];
  const disagreements: SectionBoundaryDisagreement[] = [];

  for (const item of cases) {
    const result = evaluateCase(item, infer);
    results.push(result);
    addResultToBucket(totals, result);
    addResultToBucket(bySection[result.section], result);
    addResultToBucket(byHeadingStyle[result.headingStyle], result);

    if (result.statedPreserved !== null) {
      statedTotal += 1;
      if (result.statedPreserved) statedPreservedCount += 1;
      else alteredIds.push(result.id);
    }

    if (result.disagreement) {
      disagreements.push({
        id: result.id,
        section: result.section,
        headingStyle: result.headingStyle,
        headingLabel: result.headingLabel,
        outputTasksOrigin: result.outputTasksOrigin,
        statedPreserved: result.statedPreserved,
        abstained: result.abstained,
        expectedTasks: result.expectedTasks,
        actualTasks: result.actualTasks,
        falseAttributions: result.falseAttributions,
        missedTasks: result.missedTasks,
        unexpectedTasks: result.unexpectedTasks,
        rationale: result.rationale,
      });
    }
  }

  return {
    provenance: {
      dataKind: "synthetic-section-boundary-fixtures",
      isSynthetic: true,
      claimsRealListingAccuracy: false,
      holdNotice: "HOLD pending #183.",
      note: "Synthetic section-boundary fixtures only; results do not measure accuracy on real listings. Inference rules were not modified or tuned.",
    },
    totals,
    statedPreservation: {
      total: statedTotal,
      preserved: statedPreservedCount,
      altered: alteredIds.length,
      alteredIds,
    },
    bySection,
    byHeadingStyle,
    disagreements,
    cases: results,
  };
}

function formatTaskList(tasks: readonly Task[]): string {
  return tasks.length === 0 ? "(none)" : tasks.map(formatTask).join(", ");
}

function formatBucketLine(label: string, bucket: SectionBucketSummary): string {
  return `${label}: cases=${bucket.cases} falseAttributions=${bucket.falseAttributionsTotal} (${bucket.falseAttributionCases} cases) missed=${bucket.missedTasksTotal} (${bucket.missedTaskCases} cases) abstained=${bucket.abstentions} (expected ${bucket.expectedAbstentions}) disagreements=${bucket.disagreementCases}`;
}

/**
 * Formats a reproducible plain-text local report showing counts by section,
 * counts by heading style, stated-label preservation, and actual disagreements.
 */
export function formatSectionBoundaryReport(
  report: SectionBoundaryReport,
): string {
  const lines: string[] = [
    "Section boundary inference report",
    `Data kind: ${report.provenance.dataKind}`,
    report.provenance.holdNotice,
    report.provenance.note,
    "",
    "Totals:",
    `  ${formatBucketLine("all", report.totals)}`,
    `  stated preserved: ${report.statedPreservation.preserved}/${report.statedPreservation.total} (${report.statedPreservation.altered} altered)`,
    "",
    "By section:",
    ...SECTION_ORDER.map(
      (section) => `  ${formatBucketLine(section, report.bySection[section])}`,
    ),
    "",
    "By heading style:",
    ...HEADING_STYLE_ORDER.map(
      (style) => `  ${formatBucketLine(style, report.byHeadingStyle[style])}`,
    ),
    "",
    `Disagreements (${report.disagreements.length}):`,
  ];

  if (report.disagreements.length === 0) {
    lines.push("  (none)");
  } else {
    for (const item of report.disagreements) {
      lines.push(
        `  - ${item.id} [${item.section}, ${item.headingStyle}]`,
        `    expected: ${formatTaskList(item.expectedTasks)}`,
        `    actual (${item.outputTasksOrigin}): ${formatTaskList(item.actualTasks)}`,
        `    false attributions: ${formatTaskList(item.falseAttributions)}`,
        `    missed: ${formatTaskList(item.missedTasks)}`,
      );
      if (item.unexpectedTasks.length > 0) {
        lines.push(`    unexpected: ${formatTaskList(item.unexpectedTasks)}`);
      }
      if (item.statedPreserved === false) {
        lines.push("    stated label altered: true");
      }
    }
  }

  return lines.join("\n");
}
