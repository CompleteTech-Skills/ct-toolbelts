import type { IndexEntry } from "./index-entry.ts";
import { checkIndexEntry } from "./index-entry.ts";
import {
  MAX_INFERRED_USE_CASES,
  MAX_USE_CASE_LENGTH,
  inferFields,
} from "./infer-fields.ts";

export { MAX_INFERRED_USE_CASES, MAX_USE_CASE_LENGTH };

export type UseCaseSlotClause = {
  /** Standalone English clause text passed in isolation to inferFields. */
  text: string;
  /** Hand-labelled expected use case phrase for this clause, if any. */
  expected?: string;
};

export type UseCaseSlotFixture = {
  id: string;
  clauses: readonly UseCaseSlotClause[];
  /** Optional description override; defaults to joining clause texts with a space. */
  description?: string;
  /** Optional entry name; defaults to a synthetic checker name. */
  name?: string;
  /** Links two fixtures that move one relevant clause from first to last. */
  pair?: string;
  pairPosition?: "first" | "last";
  /** Expected phrase whose position is compared across a pair. */
  movedPhrase?: string;
  /** When present, represents a source-stated useCases field control. */
  stated?: readonly string[];
  /** True when the fixture intentionally provides no description evidence. */
  emptyControl?: boolean;
};

export type UseCaseSlotLossCause =
  | "retained"
  | "missed-extraction"
  | "exceeds-length"
  | "beyond-count"
  | "duplicate";

export type UseCaseSlotEntryResult = {
  fixtureId: string;
  expected: string;
  originalPosition: number;
  retainedPosition: number | null;
  isolatedExtracted: boolean;
  length: number;
  cause: UseCaseSlotLossCause;
};

export type UseCaseSlotFixtureCounts = {
  expected: number;
  uniqueExpected: number;
  retained: number;
  missedExtraction: number;
  exceedsLength: number;
  beyondCount: number;
  duplicates: number;
};

export type UseCaseSlotFixtureResult = {
  id: string;
  pair?: string;
  pairPosition?: "first" | "last";
  movedPhrase?: string;
  wholeInferred: string[];
  wholeOrigin: "stated" | "worked-out" | undefined;
  entries: UseCaseSlotEntryResult[];
  counts: UseCaseSlotFixtureCounts;
  statedPreserved?: boolean;
  emptyCorrect?: boolean;
};

export type UseCaseSlotPairComparison = {
  pair: string;
  movedPhrase: string;
  firstFixtureId: string;
  lastFixtureId: string;
  firstOriginalPosition: number;
  firstRetainedPosition: number | null;
  firstCause: UseCaseSlotLossCause;
  lastOriginalPosition: number;
  lastRetainedPosition: number | null;
  lastCause: UseCaseSlotLossCause;
  lostWhenMovedLast: boolean;
};

export type UseCaseSlotLossReport = {
  fixtures: UseCaseSlotFixtureResult[];
  entries: UseCaseSlotEntryResult[];
  pairs: UseCaseSlotPairComparison[];
  totals: {
    fixtures: number;
  } & UseCaseSlotFixtureCounts;
  statedControls: {
    fixtures: number;
    preserved: number;
    changed: number;
  };
  emptyControls: {
    fixtures: number;
    correctlyEmpty: number;
    falseValues: number;
  };
};

const EXACT_120_PHRASE = `${"a".repeat(119)}z`;
const OVER_121_PHRASE = `${"b".repeat(120)}y`;

/**
 * Synthetic English fixtures covering paired clause movement (first vs last),
 * exact length and count limits, duplicates near and past the cutoff, missed
 * extractions, a source-stated field control, and empty evidence.
 */
export const USE_CASE_SLOT_LOSS_FIXTURES: readonly UseCaseSlotFixture[] = [
  {
    id: "pair-overflow-first",
    pair: "moved-clause-overflow",
    pairPosition: "first",
    movedPhrase: "checking rollback steps",
    clauses: [
      {
        text: "Use when checking rollback steps.",
        expected: "checking rollback steps",
      },
      {
        text: "Use when validating config headers.",
        expected: "validating config headers",
      },
      {
        text: "Use when inspecting schema diffs.",
        expected: "inspecting schema diffs",
      },
      {
        text: "Use when auditing access lists.",
        expected: "auditing access lists",
      },
      {
        text: "Use when verifying backup tags.",
        expected: "verifying backup tags",
      },
      {
        text: "Use when comparing release notes.",
        expected: "comparing release notes",
      },
    ],
  },
  {
    id: "pair-overflow-last",
    pair: "moved-clause-overflow",
    pairPosition: "last",
    movedPhrase: "checking rollback steps",
    clauses: [
      {
        text: "Use when validating config headers.",
        expected: "validating config headers",
      },
      {
        text: "Use when inspecting schema diffs.",
        expected: "inspecting schema diffs",
      },
      {
        text: "Use when auditing access lists.",
        expected: "auditing access lists",
      },
      {
        text: "Use when verifying backup tags.",
        expected: "verifying backup tags",
      },
      {
        text: "Use when comparing release notes.",
        expected: "comparing release notes",
      },
      {
        text: "Use when checking rollback steps.",
        expected: "checking rollback steps",
      },
    ],
  },
  {
    id: "exact-length-and-count",
    clauses: [
      {
        text: `Use when ${EXACT_120_PHRASE}.`,
        expected: EXACT_120_PHRASE,
      },
      {
        text: `Use when ${OVER_121_PHRASE}.`,
        expected: OVER_121_PHRASE,
      },
      {
        text: "Use when reviewing manifest keys.",
        expected: "reviewing manifest keys",
      },
      {
        text: "Use when scanning lock files.",
        expected: "scanning lock files",
      },
      {
        text: "Use when checking CSV columns.",
        expected: "checking CSV columns",
      },
      {
        text: "Use when linting YAML specs.",
        expected: "linting YAML specs",
      },
      {
        text: "Use when summarizing audit logs.",
        expected: "summarizing audit logs",
      },
    ],
  },
  {
    id: "duplicates-near-cutoff",
    clauses: [
      {
        text: "Use when sorting input rows.",
        expected: "sorting input rows",
      },
      {
        text: "Use when trimming blank lines.",
        expected: "trimming blank lines",
      },
      {
        text: "Use when checking date formats.",
        expected: "checking date formats",
      },
      {
        text: "Use when flagging missing ids.",
        expected: "flagging missing ids",
      },
      {
        text: "Use when flagging missing ids.",
        expected: "flagging missing ids",
      },
      {
        text: "Use when exporting CSV totals.",
        expected: "exporting CSV totals",
      },
      {
        text: "Use when archiving old reports.",
        expected: "archiving old reports",
      },
      {
        text: "Use when archiving old reports.",
        expected: "archiving old reports",
      },
    ],
  },
  {
    id: "missed-extraction-mixed",
    clauses: [
      {
        text: "This helper reviews stale tickets.",
        expected: "reviewing stale tickets",
      },
      {
        text: "This helper reviews stale tickets.",
        expected: "reviewing stale tickets",
      },
      {
        text: "Do not use when deleting archives.",
        expected: "deleting archives",
      },
      {
        text: "Use when triaging open bugs.",
        expected: "triaging open bugs",
      },
    ],
  },
  {
    id: "stated-control",
    stated: ["owner stated workflow"],
    clauses: [
      {
        text: "Use when checking rollback steps.",
        expected: "checking rollback steps",
      },
      {
        text: "Use when validating config headers.",
        expected: "validating config headers",
      },
    ],
  },
  {
    id: "empty-evidence",
    emptyControl: true,
    clauses: [],
  },
];

function makeEntry(
  id: string,
  name: string,
  description: string | undefined,
  stated?: readonly string[],
): IndexEntry {
  const hasDescription =
    description !== undefined && description.trim().length > 0;
  return checkIndexEntry({
    id,
    name,
    ...(hasDescription ? { description } : {}),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    ...(stated === undefined
      ? {}
      : { useCases: { value: [...stated], origin: "stated" as const } }),
    private: false,
    mayBeSaved: true,
  });
}

function emptyCounts(): UseCaseSlotFixtureCounts {
  return {
    expected: 0,
    uniqueExpected: 0,
    retained: 0,
    missedExtraction: 0,
    exceedsLength: 0,
    beyondCount: 0,
    duplicates: 0,
  };
}

function incrementCause(
  counts: UseCaseSlotFixtureCounts,
  cause: UseCaseSlotLossCause,
): void {
  counts.expected++;
  if (cause === "duplicate") {
    counts.duplicates++;
    return;
  }
  counts.uniqueExpected++;
  if (cause === "retained") counts.retained++;
  else if (cause === "missed-extraction") counts.missedExtraction++;
  else if (cause === "exceeds-length") counts.exceedsLength++;
  else counts.beyondCount++;
}

function sameStringList(
  actual: readonly string[],
  expected: readonly string[],
): boolean {
  return (
    actual.length === expected.length &&
    actual.every((item, index) => item === expected[index])
  );
}

/**
 * Evaluate how inferFields retains or loses expected use case phrases when
 * clauses compete for the available slots. Compares isolated clause results
 * with whole-description results and reports paired first-vs-last movement.
 */
export function evaluateUseCaseSlotLoss(
  fixtures: readonly UseCaseSlotFixture[] = USE_CASE_SLOT_LOSS_FIXTURES,
): UseCaseSlotLossReport {
  const fixtureResults: UseCaseSlotFixtureResult[] = [];
  const allEntries: UseCaseSlotEntryResult[] = [];
  const totals: { fixtures: number } & UseCaseSlotFixtureCounts = {
    fixtures: fixtures.length,
    ...emptyCounts(),
  };
  const statedControls = { fixtures: 0, preserved: 0, changed: 0 };
  const emptyControls = { fixtures: 0, correctlyEmpty: 0, falseValues: 0 };

  for (const fixture of fixtures) {
    const name = fixture.name ?? "synthetic-slot-checker";
    const description =
      fixture.description ??
      (fixture.clauses.length > 0
        ? fixture.clauses.map((clause) => clause.text).join(" ")
        : undefined);
    const whole = inferFields(
      makeEntry(`skill:slot-${fixture.id}`, name, description, fixture.stated),
    );
    const wholeInferred = [...(whole.useCases?.value ?? [])];
    const wholeOrigin = whole.useCases?.origin;
    const counts = emptyCounts();

    if (fixture.stated !== undefined) {
      statedControls.fixtures++;
      const preserved =
        wholeOrigin === "stated" &&
        sameStringList(wholeInferred, fixture.stated);
      if (preserved) statedControls.preserved++;
      else statedControls.changed++;
      fixtureResults.push({
        id: fixture.id,
        ...(fixture.pair === undefined ? {} : { pair: fixture.pair }),
        ...(fixture.pairPosition === undefined
          ? {}
          : { pairPosition: fixture.pairPosition }),
        ...(fixture.movedPhrase === undefined
          ? {}
          : { movedPhrase: fixture.movedPhrase }),
        wholeInferred,
        wholeOrigin,
        entries: [],
        counts,
        statedPreserved: preserved,
      });
      continue;
    }

    const hasExpected = fixture.clauses.some(
      (clause) => clause.expected !== undefined,
    );
    if (fixture.emptyControl || !hasExpected) {
      emptyControls.fixtures++;
      const emptyCorrect = wholeInferred.length === 0;
      if (emptyCorrect) emptyControls.correctlyEmpty++;
      else emptyControls.falseValues++;
      fixtureResults.push({
        id: fixture.id,
        ...(fixture.pair === undefined ? {} : { pair: fixture.pair }),
        ...(fixture.pairPosition === undefined
          ? {}
          : { pairPosition: fixture.pairPosition }),
        ...(fixture.movedPhrase === undefined
          ? {}
          : { movedPhrase: fixture.movedPhrase }),
        wholeInferred,
        wholeOrigin,
        entries: [],
        counts,
        emptyCorrect,
      });
      continue;
    }

    const entries: UseCaseSlotEntryResult[] = [];
    const seenExpected = new Set<string>();

    for (
      let originalPosition = 0;
      originalPosition < fixture.clauses.length;
      originalPosition++
    ) {
      const clause = fixture.clauses[originalPosition]!;
      if (clause.expected === undefined) continue;
      const expected = clause.expected;
      const isolated = inferFields(
        makeEntry(
          `skill:slot-${fixture.id}-${originalPosition}`,
          name,
          clause.text,
        ),
      );
      const isolatedValues = isolated.useCases?.value ?? [];
      const isolatedExtracted = isolatedValues.includes(expected);
      const retainedIndex = wholeInferred.indexOf(expected);
      const retainedPosition = retainedIndex >= 0 ? retainedIndex : null;
      const length = expected.length;

      let cause: UseCaseSlotLossCause;
      if (seenExpected.has(expected)) {
        cause = "duplicate";
      } else {
        seenExpected.add(expected);
        if (retainedPosition !== null) {
          cause = "retained";
        } else if (length > MAX_USE_CASE_LENGTH) {
          cause = "exceeds-length";
        } else if (!isolatedExtracted) {
          cause = "missed-extraction";
        } else if (wholeInferred.length >= MAX_INFERRED_USE_CASES) {
          cause = "beyond-count";
        } else {
          cause = "missed-extraction";
        }
      }

      const entryResult: UseCaseSlotEntryResult = {
        fixtureId: fixture.id,
        expected,
        originalPosition,
        retainedPosition,
        isolatedExtracted,
        length,
        cause,
      };
      entries.push(entryResult);
      allEntries.push(entryResult);
      incrementCause(counts, cause);
      incrementCause(totals, cause);
    }

    fixtureResults.push({
      id: fixture.id,
      ...(fixture.pair === undefined ? {} : { pair: fixture.pair }),
      ...(fixture.pairPosition === undefined
        ? {}
        : { pairPosition: fixture.pairPosition }),
      ...(fixture.movedPhrase === undefined
        ? {}
        : { movedPhrase: fixture.movedPhrase }),
      wholeInferred,
      wholeOrigin,
      entries,
      counts,
    });
  }

  const pairGroups = new Map<
    string,
    { first?: UseCaseSlotFixtureResult; last?: UseCaseSlotFixtureResult }
  >();
  for (const result of fixtureResults) {
    if (!result.pair || !result.pairPosition) continue;
    const group = pairGroups.get(result.pair) ?? {};
    group[result.pairPosition] = result;
    pairGroups.set(result.pair, group);
  }

  const pairs: UseCaseSlotPairComparison[] = [];
  for (const [pair, group] of pairGroups) {
    const first = group.first;
    const last = group.last;
    if (!first || !last) continue;
    const movedPhrase = first.movedPhrase ?? last.movedPhrase;
    if (!movedPhrase) continue;
    const firstEntry = first.entries.find(
      (entry) => entry.expected === movedPhrase,
    );
    const lastEntry = last.entries.find(
      (entry) => entry.expected === movedPhrase,
    );
    if (!firstEntry || !lastEntry) continue;
    pairs.push({
      pair,
      movedPhrase,
      firstFixtureId: first.id,
      lastFixtureId: last.id,
      firstOriginalPosition: firstEntry.originalPosition,
      firstRetainedPosition: firstEntry.retainedPosition,
      firstCause: firstEntry.cause,
      lastOriginalPosition: lastEntry.originalPosition,
      lastRetainedPosition: lastEntry.retainedPosition,
      lastCause: lastEntry.cause,
      lostWhenMovedLast:
        firstEntry.cause === "retained" && lastEntry.cause !== "retained",
    });
  }

  return {
    fixtures: fixtureResults,
    entries: allEntries,
    pairs,
    totals,
    statedControls,
    emptyControls,
  };
}
