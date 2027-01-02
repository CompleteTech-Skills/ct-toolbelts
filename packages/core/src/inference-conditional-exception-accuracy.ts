import type { IndexEntry } from "./index-entry.ts";
import { checkIndexEntry } from "./index-entry.ts";
import { MAX_USE_CASE_LENGTH, inferFields } from "./infer-fields.ts";

export type ConditionalExceptionOutcome =
  | "preserved"
  | "omitted-qualifier"
  | "abstained"
  | "attached-to-other"
  | "unexpected";

export type ConditionalExceptionVariant =
  | "plain-inline"
  | "comma-before-exception"
  | "semicolon-before-exception"
  | "period-before-exception"
  | "parenthetical-exception"
  | "unrelated-next-sentence"
  | "repeated-condition"
  | "distinct-repeated-conditions"
  | "overlong-then-short";

export type ConditionalExceptionPair = {
  id: string;
  synthetic: true;
  variant: ConditionalExceptionVariant;
  name: string;
  baseCondition: string;
  exceptionQualifier: string;
  withoutException: {
    description: string;
    expectedUseCases: readonly string[];
  };
  withException: {
    description: string;
    expectedUseCases: readonly string[];
    expectedExceptionClause: string;
  };
  notes?: string;
};

export type StatedControlExample = {
  id: string;
  synthetic: true;
  name: string;
  description: string;
  statedUseCases: readonly string[];
};

export type ConditionalExceptionPairResult = {
  id: string;
  synthetic: true;
  variant: ConditionalExceptionVariant;
  withoutException: {
    description: string;
    expected: string[];
    actual: string[];
    origin: "stated" | "worked-out" | undefined;
    exactMatch: boolean;
  };
  withException: {
    description: string;
    expected: string[];
    actual: string[];
    origin: "stated" | "worked-out" | undefined;
    outcome: ConditionalExceptionOutcome;
    baseConditionPresent: boolean;
    exceptionQualifierPresent: boolean;
    unrelatedSentenceLeaked: boolean;
  };
};

export type StatedControlResult = {
  id: string;
  synthetic: true;
  stated: string[];
  actual: string[];
  origin: "stated" | "worked-out" | undefined;
  preserved: boolean;
};

export type ConditionalExceptionReport = {
  validationBasis: "synthetic-pairs-only";
  realAccuracyClaimed: false;
  maxUseCaseLength: number;
  counts: {
    pairs: number;
    withoutExceptionExact: number;
    withoutExceptionMissed: number;
    preserved: number;
    omittedQualifier: number;
    abstained: number;
    attachedToOther: number;
    unexpected: number;
    statedControls: number;
    statedPreserved: number;
    statedChanged: number;
  };
  pairs: ConditionalExceptionPairResult[];
  statedControls: StatedControlResult[];
};

const OVERLONG_PREFIX =
  "checking archived regional staging deployment manifests and legacy environment configuration snapshots across multiple clusters";

export const CONDITIONAL_EXCEPTION_PAIRS: readonly ConditionalExceptionPair[] =
  [
    {
      id: "synthetic-plain-inline",
      synthetic: true,
      variant: "plain-inline",
      name: "synthetic-config-checker",
      baseCondition: "checking staging configs",
      exceptionQualifier: "production mode is enabled",
      withoutException: {
        description: "Use this skill when checking staging configs.",
        expectedUseCases: ["checking staging configs"],
      },
      withException: {
        description:
          "Use this skill when checking staging configs unless production mode is enabled.",
        expectedUseCases: [
          "checking staging configs unless production mode is enabled",
        ],
        expectedExceptionClause: "unless production mode is enabled",
      },
    },
    {
      id: "synthetic-comma-before-exception",
      synthetic: true,
      variant: "comma-before-exception",
      name: "synthetic-config-checker",
      baseCondition: "checking staging configs",
      exceptionQualifier: "a freeze is active",
      withoutException: {
        description: "Use this skill when checking staging configs.",
        expectedUseCases: ["checking staging configs"],
      },
      withException: {
        description:
          "Use this skill when checking staging configs, unless a freeze is active.",
        expectedUseCases: [
          "checking staging configs, unless a freeze is active",
        ],
        expectedExceptionClause: "unless a freeze is active",
      },
    },
    {
      id: "synthetic-semicolon-before-exception",
      synthetic: true,
      variant: "semicolon-before-exception",
      name: "synthetic-config-checker",
      baseCondition: "checking staging configs",
      exceptionQualifier: "manual review is required",
      withoutException: {
        description: "Use this skill when checking staging configs.",
        expectedUseCases: ["checking staging configs"],
      },
      withException: {
        description:
          "Use this skill when checking staging configs; unless manual review is required.",
        expectedUseCases: [
          "checking staging configs; unless manual review is required",
        ],
        expectedExceptionClause: "unless manual review is required",
      },
    },
    {
      id: "synthetic-period-before-exception",
      synthetic: true,
      variant: "period-before-exception",
      name: "synthetic-config-checker",
      baseCondition: "checking staging configs",
      exceptionQualifier: "the cluster is read-only",
      withoutException: {
        description: "Use this skill when checking staging configs.",
        expectedUseCases: ["checking staging configs"],
      },
      withException: {
        description:
          "Use this skill when checking staging configs. Unless the cluster is read-only.",
        expectedUseCases: [
          "checking staging configs. Unless the cluster is read-only",
        ],
        expectedExceptionClause: "unless the cluster is read-only",
      },
      notes:
        "A sentence period before Unless splits the clause under the current regex boundary.",
    },
    {
      id: "synthetic-parenthetical-exception",
      synthetic: true,
      variant: "parenthetical-exception",
      name: "synthetic-config-checker",
      baseCondition: "reviewing staging builds",
      exceptionQualifier: "a hotfix is pending",
      withoutException: {
        description: "Use this skill when reviewing staging builds.",
        expectedUseCases: ["reviewing staging builds"],
      },
      withException: {
        description:
          "Use this skill when reviewing staging builds (unless a hotfix is pending).",
        expectedUseCases: [
          "reviewing staging builds (unless a hotfix is pending)",
        ],
        expectedExceptionClause: "unless a hotfix is pending",
      },
    },
    {
      id: "synthetic-unrelated-next-sentence",
      synthetic: true,
      variant: "unrelated-next-sentence",
      name: "synthetic-config-checker",
      baseCondition: "validating staging manifests",
      exceptionQualifier: "a backup job is running",
      withoutException: {
        description:
          "Use this skill when validating staging manifests. Share the summary in chat.",
        expectedUseCases: ["validating staging manifests"],
      },
      withException: {
        description:
          "Use this skill when validating staging manifests (unless a backup job is running). Share the summary in chat.",
        expectedUseCases: [
          "validating staging manifests (unless a backup job is running)",
        ],
        expectedExceptionClause: "unless a backup job is running",
      },
    },
    {
      id: "synthetic-repeated-condition",
      synthetic: true,
      variant: "repeated-condition",
      name: "synthetic-budget-checker",
      baseCondition: "reviewing draft budgets",
      exceptionQualifier: "the ledger is locked",
      withoutException: {
        description:
          "Use when reviewing draft budgets. Use when reviewing draft budgets.",
        expectedUseCases: ["reviewing draft budgets"],
      },
      withException: {
        description:
          "Use when reviewing draft budgets unless the ledger is locked. Use when reviewing draft budgets unless the ledger is locked.",
        expectedUseCases: [
          "reviewing draft budgets unless the ledger is locked",
        ],
        expectedExceptionClause: "unless the ledger is locked",
      },
    },
    {
      id: "synthetic-distinct-repeated-conditions",
      synthetic: true,
      variant: "distinct-repeated-conditions",
      name: "synthetic-budget-checker",
      baseCondition: "reviewing draft budgets",
      exceptionQualifier: "the ledger is locked",
      withoutException: {
        description:
          "Use when reviewing draft budgets. Use when exporting quarterly reports.",
        expectedUseCases: [
          "reviewing draft budgets",
          "exporting quarterly reports",
        ],
      },
      withException: {
        description:
          "Use when reviewing draft budgets unless the ledger is locked. Use when exporting quarterly reports unless archived.",
        expectedUseCases: [
          "reviewing draft budgets unless the ledger is locked",
          "exporting quarterly reports unless archived",
        ],
        expectedExceptionClause: "unless the ledger is locked",
      },
    },
    {
      id: "synthetic-overlong-then-short",
      synthetic: true,
      variant: "overlong-then-short",
      name: "synthetic-audit-checker",
      baseCondition: "auditing receipts",
      exceptionQualifier: "the charge is waived",
      withoutException: {
        description: `Use when ${OVERLONG_PREFIX}. Use when auditing receipts.`,
        expectedUseCases: ["auditing receipts"],
      },
      withException: {
        description: `Use when ${OVERLONG_PREFIX} unless dry-run mode is active. Use when auditing receipts unless the charge is waived.`,
        expectedUseCases: ["auditing receipts unless the charge is waived"],
        expectedExceptionClause: "unless the charge is waived",
      },
      notes: `First candidate exceeds MAX_USE_CASE_LENGTH (${MAX_USE_CASE_LENGTH}) and is abstained from while the shorter valid phrase follows.`,
    },
  ];

export const STATED_CONDITIONAL_EXCEPTION_CONTROLS: readonly StatedControlExample[] =
  [
    {
      id: "synthetic-stated-control-preserves-exception",
      synthetic: true,
      name: "synthetic-stated-skill",
      description:
        "Use this skill when checking staging configs. Unless the cluster is read-only.",
      statedUseCases: ["owner-stated staging check unless read-only"],
    },
  ];

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/\s+/gu, " ").trim();
}

function sameStringSet(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  if (actual.length !== expected.length) return false;
  const sortedActual = [...actual].sort();
  const sortedExpected = [...expected].sort();
  return sortedActual.every((value, index) => value === sortedExpected[index]);
}

function buildEntry(
  id: string,
  name: string,
  description: string,
  statedUseCases?: readonly string[],
): IndexEntry {
  return checkIndexEntry({
    id: `skill:cond-exc-${id}`,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    ...(statedUseCases === undefined
      ? {}
      : {
          useCases: { value: [...statedUseCases], origin: "stated" as const },
        }),
    private: false,
    mayBeSaved: true,
  });
}

/**
 * Classify how inferred use cases handled an explicit conditional exception.
 * Distinguishes preserved conditions, omitted qualifiers, complete abstention,
 * accidental attachment to another use case, and other unexpected outputs.
 */
export function classifyConditionalExceptionOutcome(input: {
  actual: readonly string[];
  expected: readonly string[];
  baseCondition: string;
  exceptionQualifier: string;
}): ConditionalExceptionOutcome {
  const { actual, expected, baseCondition, exceptionQualifier } = input;
  if (actual.length === 0) return "abstained";

  const normBase = normalizeText(baseCondition);
  const normException = normalizeText(exceptionQualifier);

  const exceptionMatches = actual.filter((value) =>
    normalizeText(value).includes(normException),
  );
  const attachedToOther = exceptionMatches.some(
    (value) => !normalizeText(value).includes(normBase),
  );
  if (attachedToOther) return "attached-to-other";

  if (sameStringSet(actual, expected)) return "preserved";

  const baseMatches = actual.filter((value) =>
    normalizeText(value).includes(normBase),
  );
  if (baseMatches.length > 0 && exceptionMatches.length === 0) {
    return "omitted-qualifier";
  }

  return "unexpected";
}

function validatePair(pair: ConditionalExceptionPair, seen: Set<string>): void {
  if (typeof pair.id !== "string" || pair.id.trim() === "") {
    throw new TypeError("pair.id must be a non-empty string");
  }
  if (seen.has(pair.id)) throw new TypeError(`duplicate pair id: ${pair.id}`);
  seen.add(pair.id);
  if (pair.synthetic !== true) {
    throw new TypeError(`pair ${pair.id} must be explicitly marked synthetic`);
  }
  if (
    pair.baseCondition.trim() === "" ||
    pair.exceptionQualifier.trim() === ""
  ) {
    throw new TypeError(
      `pair ${pair.id} must define baseCondition and exceptionQualifier`,
    );
  }
}

/**
 * Offline evaluation of whether real inferFields output preserves explicit
 * conditional exceptions across synthetic paired descriptions.
 * Source-stated controls are tracked separately and never mixed into counts.
 */
export function evaluateConditionalExceptionAccuracy(
  pairs: readonly ConditionalExceptionPair[] = CONDITIONAL_EXCEPTION_PAIRS,
  statedControls: readonly StatedControlExample[] = STATED_CONDITIONAL_EXCEPTION_CONTROLS,
): ConditionalExceptionReport {
  const seen = new Set<string>();
  const counts: ConditionalExceptionReport["counts"] = {
    pairs: pairs.length,
    withoutExceptionExact: 0,
    withoutExceptionMissed: 0,
    preserved: 0,
    omittedQualifier: 0,
    abstained: 0,
    attachedToOther: 0,
    unexpected: 0,
    statedControls: statedControls.length,
    statedPreserved: 0,
    statedChanged: 0,
  };

  const pairResults: ConditionalExceptionPairResult[] = [];
  for (const pair of pairs) {
    validatePair(pair, seen);

    const withoutInferred = inferFields(
      buildEntry(
        `${pair.id}-without`,
        pair.name,
        pair.withoutException.description,
      ),
    );
    const withInferred = inferFields(
      buildEntry(`${pair.id}-with`, pair.name, pair.withException.description),
    );

    const withoutActual = [...(withoutInferred.useCases?.value ?? [])];
    const withActual = [...(withInferred.useCases?.value ?? [])];
    const withoutExact = sameStringSet(
      withoutActual,
      pair.withoutException.expectedUseCases,
    );
    if (withoutExact) counts.withoutExceptionExact++;
    else counts.withoutExceptionMissed++;

    const outcome = classifyConditionalExceptionOutcome({
      actual: withActual,
      expected: pair.withException.expectedUseCases,
      baseCondition: pair.baseCondition,
      exceptionQualifier: pair.exceptionQualifier,
    });

    if (outcome === "preserved") counts.preserved++;
    else if (outcome === "omitted-qualifier") counts.omittedQualifier++;
    else if (outcome === "abstained") counts.abstained++;
    else if (outcome === "attached-to-other") counts.attachedToOther++;
    else counts.unexpected++;

    const normBase = normalizeText(pair.baseCondition);
    const normException = normalizeText(pair.exceptionQualifier);
    const unrelatedSentenceLeaked = withActual.some((value) =>
      normalizeText(value).includes("share the summary in chat"),
    );

    pairResults.push({
      id: pair.id,
      synthetic: true,
      variant: pair.variant,
      withoutException: {
        description: pair.withoutException.description,
        expected: [...pair.withoutException.expectedUseCases],
        actual: withoutActual,
        origin: withoutInferred.useCases?.origin,
        exactMatch: withoutExact,
      },
      withException: {
        description: pair.withException.description,
        expected: [...pair.withException.expectedUseCases],
        actual: withActual,
        origin: withInferred.useCases?.origin,
        outcome,
        baseConditionPresent: withActual.some((value) =>
          normalizeText(value).includes(normBase),
        ),
        exceptionQualifierPresent: withActual.some((value) =>
          normalizeText(value).includes(normException),
        ),
        unrelatedSentenceLeaked,
      },
    });
  }

  const controlResults: StatedControlResult[] = [];
  for (const control of statedControls) {
    const inferred = inferFields(
      buildEntry(
        `control-${control.id}`,
        control.name,
        control.description,
        control.statedUseCases,
      ),
    );
    const actual = [...(inferred.useCases?.value ?? [])];
    const preserved =
      inferred.useCases?.origin === "stated" &&
      sameStringSet(actual, control.statedUseCases);
    if (preserved) counts.statedPreserved++;
    else counts.statedChanged++;
    controlResults.push({
      id: control.id,
      synthetic: true,
      stated: [...control.statedUseCases],
      actual,
      origin: inferred.useCases?.origin,
      preserved,
    });
  }

  return {
    validationBasis: "synthetic-pairs-only",
    realAccuracyClaimed: false,
    maxUseCaseLength: MAX_USE_CASE_LENGTH,
    counts,
    pairs: pairResults,
    statedControls: controlResults,
  };
}
