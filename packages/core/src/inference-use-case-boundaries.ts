import type { IndexEntry } from "./index-entry.ts";
import { checkIndexEntry } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type UseCaseBoundaryExample = {
  id: string;
  description: string;
  expectedConditions: readonly string[];
  pair?: string;
  stated?: readonly string[];
};

export const USE_CASE_BOUNDARY_EXAMPLES: readonly UseCaseBoundaryExample[] = [
  {
    id: "dotted-file",
    pair: "filename-period",
    description:
      "Use this skill when validating config.json before deployment.",
    expectedConditions: ["validating config.json before deployment"],
  },
  {
    id: "ordinary-file-words",
    pair: "filename-period",
    description:
      "Use this skill when validating the config file before deployment.",
    expectedConditions: ["validating the config file before deployment"],
  },
  {
    id: "decimal-version",
    pair: "decimal-version",
    description: "Use when checking release 4.2.1 metadata before publication.",
    expectedConditions: ["checking release 4.2.1 metadata before publication"],
  },
  {
    id: "version-in-words",
    pair: "decimal-version",
    description:
      "Use when checking release four point two point one metadata before publication.",
    expectedConditions: [
      "checking release four point two point one metadata before publication",
    ],
  },
  {
    id: "abbreviation-example",
    pair: "abbreviation-period",
    description:
      "Use when reviewing API notes, e.g. migration guidance for SDK users.",
    expectedConditions: [
      "reviewing API notes, e.g. migration guidance for SDK users",
    ],
  },
  {
    id: "abbreviation-spelled-out",
    pair: "abbreviation-period",
    description:
      "Use when reviewing API notes, for example migration guidance for SDK users.",
    expectedConditions: [
      "reviewing API notes, for example migration guidance for SDK users",
    ],
  },
  {
    id: "two-conditions",
    description:
      "Use when checking config.json before launch. Use when comparing release 4.2 notes after launch.",
    expectedConditions: [
      "checking config.json before launch",
      "comparing release 4.2 notes after launch",
    ],
  },
  {
    id: "negated-then-positive",
    description:
      "Do not use this skill when approving invoices. Use this skill when reviewing invoice totals.",
    expectedConditions: ["reviewing invoice totals"],
  },
  {
    id: "equal-prefix-first-ending",
    description:
      "Use when checking config.json in staging. Use when checking config.yaml in staging.",
    expectedConditions: [
      "checking config.json in staging",
      "checking config.yaml in staging",
    ],
  },
  {
    id: "equal-prefix-second-ending",
    description:
      "Use when checking config.json in production. Use when checking config.yaml in production.",
    expectedConditions: [
      "checking config.json in production",
      "checking config.yaml in production",
    ],
  },
  {
    id: "missing-condition",
    description:
      "This synthetic helper describes a workflow without a use condition.",
    expectedConditions: [],
  },
  {
    id: "overlong-following-sentence-control",
    description:
      "Use when checking plain manifests; follow-up sentence describes a different workflow.",
    expectedConditions: ["checking plain manifests"],
  },
  {
    id: "stated-control",
    description:
      "Use when reviewing config.json and then inspect the generated report.",
    expectedConditions: [
      "reviewing config.json and then inspect the generated report",
    ],
    stated: ["owner stated condition label"],
  },
];

export type UseCaseBoundaryFailure = {
  id: string;
  expected: string;
  span: { start: number; end: number };
  inferred: string[];
  outcome: "missing" | "truncated" | "overlong" | "other";
};

export type UseCaseBoundaryReport = {
  counts: {
    examples: number;
    conditions: number;
    exact: number;
    missing: number;
    truncated: number;
    overlong: number;
    other: number;
  };
  pairs: Array<{
    pair: string;
    examples: number;
    exactConditions: number;
    conditions: number;
  }>;
  missingValueControls: {
    examples: number;
    correctlyEmpty: number;
    falseValues: number;
  };
  statedControls: { examples: number; preserved: number; changed: number };
  failures: UseCaseBoundaryFailure[];
};

function makeEntry(example: UseCaseBoundaryExample): IndexEntry {
  return checkIndexEntry({
    id: `skill:boundary-${example.id}`,
    name: "synthetic-condition-checker",
    description: example.description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    ...(example.stated === undefined
      ? {}
      : {
          useCases: { value: [...example.stated], origin: "stated" as const },
        }),
    private: false,
    mayBeSaved: true,
  });
}

function spanFor(
  description: string,
  expected: string,
): { start: number; end: number } {
  const start = description.indexOf(expected);
  if (start < 0)
    throw new Error(
      `Expected condition is absent from description: ${expected}`,
    );
  return { start, end: start + expected.length };
}

function classify(
  expected: string,
  inferred: readonly string[],
): UseCaseBoundaryFailure["outcome"] {
  if (inferred.length === 0) return "missing";
  if (inferred.some((value) => expected.startsWith(value))) return "truncated";
  if (inferred.some((value) => value.startsWith(expected))) return "overlong";
  return "other";
}

export function evaluateUseCaseBoundaries(
  examples: readonly UseCaseBoundaryExample[] = USE_CASE_BOUNDARY_EXAMPLES,
): UseCaseBoundaryReport {
  const report: UseCaseBoundaryReport = {
    counts: {
      examples: examples.length,
      conditions: 0,
      exact: 0,
      missing: 0,
      truncated: 0,
      overlong: 0,
      other: 0,
    },
    pairs: [],
    missingValueControls: { examples: 0, correctlyEmpty: 0, falseValues: 0 },
    statedControls: { examples: 0, preserved: 0, changed: 0 },
    failures: [],
  };
  const pairTotals = new Map<
    string,
    { examples: number; exactConditions: number; conditions: number }
  >();

  for (const example of examples) {
    const inferred = inferFields(makeEntry(example));
    const values = inferred.useCases?.value ?? [];
    if (example.stated !== undefined) {
      report.statedControls.examples++;
      if (
        inferred.useCases?.origin === "stated" &&
        JSON.stringify(values) === JSON.stringify(example.stated)
      ) {
        report.statedControls.preserved++;
      } else report.statedControls.changed++;
      continue;
    }
    if (example.expectedConditions.length === 0) {
      report.missingValueControls.examples++;
      if (values.length === 0) report.missingValueControls.correctlyEmpty++;
      else report.missingValueControls.falseValues++;
      continue;
    }

    if (example.pair) {
      const pair = pairTotals.get(example.pair) ?? {
        examples: 0,
        exactConditions: 0,
        conditions: 0,
      };
      pair.examples++;
      pair.conditions += example.expectedConditions.length;
      pairTotals.set(example.pair, pair);
    }

    for (const expected of example.expectedConditions) {
      report.counts.conditions++;
      const span = spanFor(example.description, expected);
      if (values.includes(expected)) {
        report.counts.exact++;
        if (example.pair) pairTotals.get(example.pair)!.exactConditions++;
      } else {
        const outcome = classify(expected, values);
        report.counts[outcome]++;
        report.failures.push({
          id: example.id,
          expected,
          span,
          inferred: [...values],
          outcome,
        });
      }
    }
  }
  report.pairs = [...pairTotals].map(([pair, counts]) => ({ pair, ...counts }));
  return report;
}
