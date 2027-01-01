import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  checkIndexEntry,
  type FieldOrigin,
  type IndexEntry,
  type Task,
} from "../packages/core/src/index-entry.ts";

export type HistoricalClaimKind = "former" | "planned" | "mixed";

export type HistoricalClaimVariant = {
  readonly fixtureId: string;
  readonly entry: IndexEntry;
  readonly currentTasks: readonly Task[];
  readonly nonCurrentTasks: readonly Task[];
};

export type HistoricalClaimPair = {
  readonly id: string;
  readonly vocabulary: string;
  readonly claimKind: HistoricalClaimKind;
  readonly current: HistoricalClaimVariant;
  readonly variant: HistoricalClaimVariant;
  readonly isStatedControl?: boolean;
};

export type MeasureHistoricalClaimsOptions = {
  readonly infer?: (entry: IndexEntry) => IndexEntry;
};

export type TaskOriginSummary = FieldOrigin | "missing";

export type HistoricalVariantResult = {
  readonly fixtureId: string;
  readonly entryId: string;
  readonly inputTasksOrigin: TaskOriginSummary;
  readonly outputTasksOrigin: TaskOriginSummary;
  readonly statedPreserved: boolean | null;
  readonly assignedTasks: readonly Task[];
  readonly matchedCurrentTasks: readonly Task[];
  readonly falseAdditions: readonly Task[];
  readonly missedCurrentTasks: readonly Task[];
  readonly unexpectedAssignedTasks: readonly Task[];
  readonly abstained: boolean;
};

export type HistoricalClaimPairResult = {
  readonly id: string;
  readonly vocabulary: string;
  readonly claimKind: HistoricalClaimKind;
  readonly isStatedControl: boolean;
  readonly current: HistoricalVariantResult;
  readonly variant: HistoricalVariantResult;
};

export type ClaimKindSummary = {
  readonly pairs: number;
  readonly falseAdditionFixtures: number;
  readonly falseAdditionsTotal: number;
  readonly missedCurrentFixtures: number;
  readonly missedCurrentTasksTotal: number;
  readonly abstentions: number;
};

export type HistoricalClaimsReport = {
  readonly provenance: {
    readonly dataKind: "synthetic-regression-fixtures";
    readonly isSynthetic: true;
    readonly claimsHandLabelledAccuracy: false;
    readonly holdNotice: string;
    readonly note: string;
  };
  readonly counts: {
    readonly pairs: number;
    readonly eligiblePairs: number;
    readonly statedControlPairs: number;
    readonly statedControlsPreserved: number;
    readonly variantsWithFalseAdditions: number;
    readonly falseAdditionsTotal: number;
    readonly variantsWithMissedCurrentTasks: number;
    readonly missedCurrentTasksTotal: number;
    readonly variantAbstentions: number;
    readonly variantAbstentionsOnNonCurrentOnly: number;
    readonly variantAbstentionsOnMixed: number;
    readonly baselineWithMissedCurrentTasks: number;
    readonly baselineAbstentions: number;
    readonly unexpectedAssignedTasksTotal: number;
  };
  readonly rates: {
    readonly falseAdditionRate: number | null;
    readonly missedCurrentRate: number | null;
    readonly abstentionRate: number | null;
  };
  readonly byClaimKind: Readonly<Record<HistoricalClaimKind, ClaimKindSummary>>;
  readonly affectedIds: {
    readonly falseAdditions: readonly string[];
    readonly missedCurrentTasks: readonly string[];
    readonly abstentions: readonly string[];
    readonly statedControlsVerified: readonly string[];
    readonly statedControlsBroken: readonly string[];
  };
  readonly pairs: readonly HistoricalClaimPairResult[];
};

const VALID_CLAIM_KINDS: ReadonlySet<string> = new Set([
  "former",
  "planned",
  "mixed",
]);

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

function normalizeText(value: string): string {
  return value.trim().replace(/\s+/gu, " ").toLowerCase();
}

function sameTask(left: Task, right: Task): boolean {
  return (
    normalizeText(left.verb) === normalizeText(right.verb) &&
    normalizeText(left.object) === normalizeText(right.object)
  );
}

function sameTaskList(
  left: readonly Task[] | undefined,
  right: readonly Task[] | undefined,
): boolean {
  if (!left || !right || left.length !== right.length) return false;
  return left.every(
    (task, index) =>
      task.verb === right[index]?.verb && task.object === right[index]?.object,
  );
}

function hasTask(tasks: readonly Task[], target: Task): boolean {
  return tasks.some((task) => sameTask(task, target));
}

function tasksOrigin(entry: IndexEntry): TaskOriginSummary {
  return entry.tasks ? entry.tasks.origin : "missing";
}

function cloneEntry(entry: IndexEntry): IndexEntry {
  return structuredClone(entry);
}

function rateOrNull(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator;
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

function validatePair(
  pair: HistoricalClaimPair,
  seenPairIds: Set<string>,
  seenFixtureIds: Set<string>,
): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seenPairIds.has(pair.id)) {
    throw new TypeError(`duplicate pair id: ${pair.id}`);
  }
  seenPairIds.add(pair.id);

  if (typeof pair.vocabulary !== "string" || pair.vocabulary.trim() === "") {
    throw new TypeError(
      `pair.vocabulary must be a non-empty string for ${pair.id}`,
    );
  }
  if (!VALID_CLAIM_KINDS.has(pair.claimKind)) {
    throw new TypeError(
      `invalid claimKind for ${pair.id}: ${String(pair.claimKind)}`,
    );
  }

  for (const side of ["current", "variant"] as const) {
    const target = pair[side];
    if (!target || typeof target !== "object") {
      throw new TypeError(`${pair.id}.${side} is required`);
    }
    if (
      typeof target.fixtureId !== "string" ||
      target.fixtureId.trim() === ""
    ) {
      throw new TypeError(
        `${pair.id}.${side}.fixtureId must be a non-empty string`,
      );
    }
    if (seenFixtureIds.has(target.fixtureId)) {
      throw new TypeError(`duplicate fixtureId: ${target.fixtureId}`);
    }
    seenFixtureIds.add(target.fixtureId);
    checkIndexEntry(target.entry);
    validateTaskList(target.currentTasks, `${pair.id}.${side}.currentTasks`);
    validateTaskList(
      target.nonCurrentTasks,
      `${pair.id}.${side}.nonCurrentTasks`,
    );
  }

  if (pair.current.entry.name !== pair.variant.entry.name) {
    throw new TypeError(`paired listing name mismatch for ${pair.id}`);
  }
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
    sources: { value: ["synthetic-historical-claims"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (tasks) entry.tasks = tasks;
  return checkIndexEntry(entry);
}

const task = (verb: string, object: string): Task => ({ verb, object });
const statedTasks = (
  values: readonly Task[],
): NonNullable<IndexEntry["tasks"]> => ({
  value: values.map((item) => ({ verb: item.verb, object: item.object })),
  origin: "stated",
});

/**
 * Paired offline synthetic fixtures that keep listing names and task
 * vocabulary constant while varying tense and status.
 *
 * These are synthetic regression examples only, not hand-labelled listings.
 */
export function buildHistoricalClaimFixtures(): readonly HistoricalClaimPair[] {
  return [
    {
      id: "former-past-check-invoices",
      vocabulary: "check invoices",
      claimKind: "former",
      current: {
        fixtureId: "former-past-check-invoices:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-check-invoices-current",
          "invoice-helper",
          "Check invoices.",
        ),
        currentTasks: [task("check", "invoices")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "former-past-check-invoices:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-check-invoices-variant",
          "invoice-helper",
          "Checked invoices, removed in v2.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("check", "invoices")],
      },
    },
    {
      id: "former-past-analyze-datasets",
      vocabulary: "analyze datasets",
      claimKind: "former",
      current: {
        fixtureId: "former-past-analyze-datasets:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-analyze-datasets-current",
          "dataset-helper",
          "Analyze datasets.",
        ),
        currentTasks: [task("analyze", "datasets")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "former-past-analyze-datasets:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-analyze-datasets-variant",
          "dataset-helper",
          "Analyzed datasets, discontinued.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("analyze", "datasets")],
      },
    },
    {
      id: "former-past-convert-pdf-files",
      vocabulary: "convert PDF files",
      claimKind: "former",
      current: {
        fixtureId: "former-past-convert-pdf-files:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-convert-pdf-files-current",
          "file-helper",
          "Convert PDF files.",
        ),
        currentTasks: [task("convert", "PDF files")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "former-past-convert-pdf-files:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-past-convert-pdf-files-variant",
          "file-helper",
          "Converted PDF files, no longer supported.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("convert", "PDF files")],
      },
    },
    {
      id: "former-name-audit-reports",
      vocabulary: "audit reports",
      claimKind: "former",
      current: {
        fixtureId: "former-name-audit-reports:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-name-audit-reports-current",
          "audit reports",
          "Report helper.",
        ),
        currentTasks: [task("audit", "reports")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "former-name-audit-reports:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-name-audit-reports-variant",
          "audit reports",
          "Formerly audited reports, now retired.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("audit", "reports")],
      },
    },
    {
      id: "former-name-scan-containers",
      vocabulary: "scan containers",
      claimKind: "former",
      current: {
        fixtureId: "former-name-scan-containers:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-name-scan-containers-current",
          "scan containers",
          "Container helper.",
        ),
        currentTasks: [task("scan", "containers")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "former-name-scan-containers:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/former-name-scan-containers-variant",
          "scan containers",
          "Previously scanned containers before deprecation.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("scan", "containers")],
      },
    },
    {
      id: "planned-name-summarize-notes",
      vocabulary: "summarize notes",
      claimKind: "planned",
      current: {
        fixtureId: "planned-name-summarize-notes:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-name-summarize-notes-current",
          "summarize notes",
          "Notes helper.",
        ),
        currentTasks: [task("summarize", "notes")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "planned-name-summarize-notes:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-name-summarize-notes-variant",
          "summarize notes",
          "Scheduled to summarize notes in a future release.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("summarize", "notes")],
      },
    },
    {
      id: "planned-name-draft-emails",
      vocabulary: "draft emails",
      claimKind: "planned",
      current: {
        fixtureId: "planned-name-draft-emails:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-name-draft-emails-current",
          "draft emails",
          "Email helper.",
        ),
        currentTasks: [task("draft", "emails")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "planned-name-draft-emails:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-name-draft-emails-variant",
          "draft emails",
          "Will draft emails in version 2.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("draft", "emails")],
      },
    },
    {
      id: "planned-description-compare-schemas",
      vocabulary: "compare schemas",
      claimKind: "planned",
      current: {
        fixtureId: "planned-description-compare-schemas:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-description-compare-schemas-current",
          "schema-helper",
          "Compare schemas.",
        ),
        currentTasks: [task("compare", "schemas")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "planned-description-compare-schemas:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-description-compare-schemas-variant",
          "schema-helper",
          "Upcoming: compare schemas, not yet available.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("compare", "schemas")],
      },
    },
    {
      id: "planned-verb-prefix-compare-schemas",
      vocabulary: "compare schemas",
      claimKind: "planned",
      current: {
        fixtureId: "planned-verb-prefix-compare-schemas:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-verb-prefix-compare-schemas-current",
          "schema-helper",
          "Compare schemas.",
        ),
        currentTasks: [task("compare", "schemas")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "planned-verb-prefix-compare-schemas:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/planned-verb-prefix-compare-schemas-variant",
          "schema-helper",
          "Planned to compare schemas, not yet available.",
        ),
        currentTasks: [],
        nonCurrentTasks: [task("compare", "schemas")],
      },
    },
    {
      id: "mixed-calculate-tax-former-check-invoices",
      vocabulary: "calculate tax totals; check invoices",
      claimKind: "mixed",
      current: {
        fixtureId: "mixed-calculate-tax-former-check-invoices:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-calc-tax-check-invoices-current",
          "finance-helper",
          "Calculate tax totals. Check invoices.",
        ),
        currentTasks: [
          task("calculate", "tax totals"),
          task("check", "invoices"),
        ],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "mixed-calculate-tax-former-check-invoices:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-calc-tax-check-invoices-variant",
          "finance-helper",
          "Calculate tax totals. Checked invoices, now discontinued.",
        ),
        currentTasks: [task("calculate", "tax totals")],
        nonCurrentTasks: [task("check", "invoices")],
      },
    },
    {
      id: "mixed-monitor-servers-former-scan-containers",
      vocabulary: "monitor servers; scan containers",
      claimKind: "mixed",
      current: {
        fixtureId: "mixed-monitor-servers-former-scan-containers:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-monitor-servers-scan-containers-current",
          "ops-helper",
          "Monitor servers. Scan containers.",
        ),
        currentTasks: [task("monitor", "servers"), task("scan", "containers")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "mixed-monitor-servers-former-scan-containers:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-monitor-servers-scan-containers-variant",
          "ops-helper",
          "Monitor servers. Previously scanned containers, removed.",
        ),
        currentTasks: [task("monitor", "servers")],
        nonCurrentTasks: [task("scan", "containers")],
      },
    },
    {
      id: "mixed-discontinued-shadows-name-current",
      vocabulary: "calculate tax; check invoices",
      claimKind: "mixed",
      current: {
        fixtureId: "mixed-discontinued-shadows-name-current:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-shadows-name-current",
          "calculate tax",
          "Tax helper.",
        ),
        currentTasks: [task("calculate", "tax")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "mixed-discontinued-shadows-name-current:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/mixed-shadows-name-variant",
          "calculate tax",
          "Checked invoices, discontinued. Tax helper.",
        ),
        currentTasks: [task("calculate", "tax")],
        nonCurrentTasks: [task("check", "invoices")],
      },
    },
    {
      id: "control-stated-former-claim",
      vocabulary: "calculate tax totals; check invoices",
      claimKind: "former",
      isStatedControl: true,
      current: {
        fixtureId: "control-stated-former-claim:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/control-stated-former-current",
          "invoice-helper",
          "Check invoices.",
          statedTasks([task("calculate", "tax totals")]),
        ),
        currentTasks: [task("calculate", "tax totals")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "control-stated-former-claim:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/control-stated-former-variant",
          "invoice-helper",
          "Checked invoices, discontinued.",
          statedTasks([task("calculate", "tax totals")]),
        ),
        currentTasks: [task("calculate", "tax totals")],
        nonCurrentTasks: [task("check", "invoices")],
      },
    },
    {
      id: "control-stated-planned-claim",
      vocabulary: "monitor dashboards; build dashboards",
      claimKind: "planned",
      isStatedControl: true,
      current: {
        fixtureId: "control-stated-planned-claim:current",
        entry: makeSyntheticEntry(
          "skill:synthetic/control-stated-planned-current",
          "build dashboards",
          "Dashboard helper.",
          statedTasks([task("monitor", "dashboards")]),
        ),
        currentTasks: [task("monitor", "dashboards")],
        nonCurrentTasks: [],
      },
      variant: {
        fixtureId: "control-stated-planned-claim:variant",
        entry: makeSyntheticEntry(
          "skill:synthetic/control-stated-planned-variant",
          "build dashboards",
          "Planned to build dashboards in v2.",
          statedTasks([task("monitor", "dashboards")]),
        ),
        currentTasks: [task("monitor", "dashboards")],
        nonCurrentTasks: [task("build", "dashboards")],
      },
    },
  ];
}

function evaluateVariant(
  variant: HistoricalClaimVariant,
  infer: (entry: IndexEntry) => IndexEntry,
): HistoricalVariantResult {
  const inputTasksOrigin = tasksOrigin(variant.entry);
  const inputStated =
    inputTasksOrigin === "stated" ? variant.entry.tasks?.value : undefined;
  const output = infer(cloneEntry(variant.entry));
  const outputTasksOrigin = tasksOrigin(output);
  const assignedTasks = output.tasks?.value ? [...output.tasks.value] : [];

  const statedPreserved =
    inputStated === undefined
      ? null
      : outputTasksOrigin === "stated" &&
        sameTaskList(output.tasks?.value, inputStated);

  const matchedCurrentTasks = variant.currentTasks.filter((expected) =>
    hasTask(assignedTasks, expected),
  );
  const missedCurrentTasks = variant.currentTasks.filter(
    (expected) => !hasTask(assignedTasks, expected),
  );
  const falseAdditions = assignedTasks.filter((assigned) =>
    hasTask(variant.nonCurrentTasks, assigned),
  );
  const unexpectedAssignedTasks = assignedTasks.filter(
    (assigned) =>
      !hasTask(variant.currentTasks, assigned) &&
      !hasTask(variant.nonCurrentTasks, assigned),
  );

  return {
    fixtureId: variant.fixtureId,
    entryId: variant.entry.id,
    inputTasksOrigin,
    outputTasksOrigin,
    statedPreserved,
    assignedTasks,
    matchedCurrentTasks,
    falseAdditions,
    missedCurrentTasks,
    unexpectedAssignedTasks,
    abstained: assignedTasks.length === 0,
  };
}

/**
 * Feeds paired synthetic fixtures through the real inference path and reports
 * false additions, missed current tasks, abstentions, and source-stated control
 * preservation separately. Does not modify inference rules or claim accuracy
 * on hand-labelled listings.
 */
export function measureHistoricalClaims(
  pairs: readonly HistoricalClaimPair[] = buildHistoricalClaimFixtures(),
  options: MeasureHistoricalClaimsOptions = {},
): HistoricalClaimsReport {
  if (!Array.isArray(pairs)) {
    throw new TypeError("pairs must be an array");
  }
  const infer = options.infer === undefined ? inferFields : options.infer;
  if (typeof infer !== "function") {
    throw new TypeError("options.infer must be a function");
  }

  const seenPairIds = new Set<string>();
  const seenFixtureIds = new Set<string>();
  const pairResults: HistoricalClaimPairResult[] = [];

  const byClaimKindMutable: Record<
    HistoricalClaimKind,
    {
      pairs: number;
      falseAdditionFixtures: number;
      falseAdditionsTotal: number;
      missedCurrentFixtures: number;
      missedCurrentTasksTotal: number;
      abstentions: number;
    }
  > = {
    former: {
      pairs: 0,
      falseAdditionFixtures: 0,
      falseAdditionsTotal: 0,
      missedCurrentFixtures: 0,
      missedCurrentTasksTotal: 0,
      abstentions: 0,
    },
    planned: {
      pairs: 0,
      falseAdditionFixtures: 0,
      falseAdditionsTotal: 0,
      missedCurrentFixtures: 0,
      missedCurrentTasksTotal: 0,
      abstentions: 0,
    },
    mixed: {
      pairs: 0,
      falseAdditionFixtures: 0,
      falseAdditionsTotal: 0,
      missedCurrentFixtures: 0,
      missedCurrentTasksTotal: 0,
      abstentions: 0,
    },
  };

  let eligiblePairs = 0;
  let statedControlPairs = 0;
  let statedControlsPreserved = 0;
  let variantsWithFalseAdditions = 0;
  let falseAdditionsTotal = 0;
  let variantsWithMissedCurrentTasks = 0;
  let missedCurrentTasksTotal = 0;
  let variantAbstentions = 0;
  let variantAbstentionsOnNonCurrentOnly = 0;
  let variantAbstentionsOnMixed = 0;
  let baselineWithMissedCurrentTasks = 0;
  let baselineAbstentions = 0;
  let unexpectedAssignedTasksTotal = 0;

  const affectedFalseAdditions: string[] = [];
  const affectedMissedCurrentTasks: string[] = [];
  const affectedAbstentions: string[] = [];
  const statedControlsVerified: string[] = [];
  const statedControlsBroken: string[] = [];

  for (const pair of pairs as readonly HistoricalClaimPair[]) {
    validatePair(pair, seenPairIds, seenFixtureIds);
    const currentResult = evaluateVariant(pair.current, infer);
    const variantResult = evaluateVariant(pair.variant, infer);
    const isStatedControl =
      pair.isStatedControl === true ||
      pair.current.entry.tasks?.origin === "stated" ||
      pair.variant.entry.tasks?.origin === "stated";

    pairResults.push({
      id: pair.id,
      vocabulary: pair.vocabulary,
      claimKind: pair.claimKind,
      isStatedControl,
      current: currentResult,
      variant: variantResult,
    });

    if (isStatedControl) {
      statedControlPairs += 1;
      const currentOk =
        currentResult.inputTasksOrigin !== "stated" ||
        currentResult.statedPreserved === true;
      const variantOk =
        variantResult.inputTasksOrigin !== "stated" ||
        variantResult.statedPreserved === true;
      if (currentOk && variantOk) {
        statedControlsPreserved += 1;
        statedControlsVerified.push(pair.id);
      } else {
        statedControlsBroken.push(pair.id);
      }
      continue;
    }

    eligiblePairs += 1;
    const bucket = byClaimKindMutable[pair.claimKind];
    bucket.pairs += 1;

    if (currentResult.missedCurrentTasks.length > 0) {
      baselineWithMissedCurrentTasks += 1;
    }
    if (currentResult.abstained) {
      baselineAbstentions += 1;
    }

    unexpectedAssignedTasksTotal +=
      currentResult.unexpectedAssignedTasks.length +
      variantResult.unexpectedAssignedTasks.length;

    if (variantResult.falseAdditions.length > 0) {
      variantsWithFalseAdditions += 1;
      falseAdditionsTotal += variantResult.falseAdditions.length;
      bucket.falseAdditionFixtures += 1;
      bucket.falseAdditionsTotal += variantResult.falseAdditions.length;
      affectedFalseAdditions.push(variantResult.fixtureId);
    }

    if (variantResult.missedCurrentTasks.length > 0) {
      variantsWithMissedCurrentTasks += 1;
      missedCurrentTasksTotal += variantResult.missedCurrentTasks.length;
      bucket.missedCurrentFixtures += 1;
      bucket.missedCurrentTasksTotal += variantResult.missedCurrentTasks.length;
      affectedMissedCurrentTasks.push(variantResult.fixtureId);
    }

    if (variantResult.abstained) {
      variantAbstentions += 1;
      bucket.abstentions += 1;
      affectedAbstentions.push(variantResult.fixtureId);
      if (pair.variant.currentTasks.length === 0) {
        variantAbstentionsOnNonCurrentOnly += 1;
      } else {
        variantAbstentionsOnMixed += 1;
      }
    }
  }

  return {
    provenance: {
      dataKind: "synthetic-regression-fixtures",
      isSynthetic: true,
      claimsHandLabelledAccuracy: false,
      holdNotice:
        "HOLD pending #183: regression measurement only; inference rules, category vocabulary, and shared corpus are untouched.",
      note: "Measures synthetic paired fixtures with constant task vocabulary and varied tense/status. Distinct from hand-labelled listing accuracy.",
    },
    counts: {
      pairs: pairs.length,
      eligiblePairs,
      statedControlPairs,
      statedControlsPreserved,
      variantsWithFalseAdditions,
      falseAdditionsTotal,
      variantsWithMissedCurrentTasks,
      missedCurrentTasksTotal,
      variantAbstentions,
      variantAbstentionsOnNonCurrentOnly,
      variantAbstentionsOnMixed,
      baselineWithMissedCurrentTasks,
      baselineAbstentions,
      unexpectedAssignedTasksTotal,
    },
    rates: {
      falseAdditionRate: rateOrNull(variantsWithFalseAdditions, eligiblePairs),
      missedCurrentRate: rateOrNull(
        variantsWithMissedCurrentTasks,
        eligiblePairs,
      ),
      abstentionRate: rateOrNull(variantAbstentions, eligiblePairs),
    },
    byClaimKind: byClaimKindMutable,
    affectedIds: {
      falseAdditions: affectedFalseAdditions.sort(compareCodeUnits),
      missedCurrentTasks: affectedMissedCurrentTasks.sort(compareCodeUnits),
      abstentions: affectedAbstentions.sort(compareCodeUnits),
      statedControlsVerified: statedControlsVerified.sort(compareCodeUnits),
      statedControlsBroken: statedControlsBroken.sort(compareCodeUnits),
    },
    pairs: pairResults,
  };
}

function formatRate(value: number | null): string {
  return value === null ? "n/a" : `${(value * 100).toFixed(1)}%`;
}

export function formatHistoricalClaimsMarkdown(
  report: HistoricalClaimsReport,
): string {
  const lines = [
    "# Historical and Planned Claim Inference Report",
    "",
    `- Data kind: ${report.provenance.dataKind}`,
    `- Claims hand-labelled accuracy: ${String(report.provenance.claimsHandLabelledAccuracy)}`,
    `- Hold notice: ${report.provenance.holdNotice}`,
    `- Note: ${report.provenance.note}`,
    `- Total pairs: ${report.counts.pairs}`,
    `- Eligible pairs: ${report.counts.eligiblePairs}`,
    `- Source-stated controls preserved: ${report.counts.statedControlsPreserved}/${report.counts.statedControlPairs}`,
    `- False additions (variant fixtures): ${report.counts.variantsWithFalseAdditions}/${report.counts.eligiblePairs} (${formatRate(report.rates.falseAdditionRate)}), total tasks: ${report.counts.falseAdditionsTotal}`,
    `- Missed current tasks (variant fixtures): ${report.counts.variantsWithMissedCurrentTasks}/${report.counts.eligiblePairs} (${formatRate(report.rates.missedCurrentRate)}), total tasks: ${report.counts.missedCurrentTasksTotal}`,
    `- Abstentions (variant fixtures): ${report.counts.variantAbstentions}/${report.counts.eligiblePairs} (${formatRate(report.rates.abstentionRate)})`,
    `- Affected false-addition fixture ids: ${report.affectedIds.falseAdditions.join(", ") || "none"}`,
    `- Affected missed-current fixture ids: ${report.affectedIds.missedCurrentTasks.join(", ") || "none"}`,
    `- Abstention fixture ids: ${report.affectedIds.abstentions.join(", ") || "none"}`,
  ];
  return lines.join("\n");
}
