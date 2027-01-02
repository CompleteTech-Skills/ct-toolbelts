import type { FieldOrigin, IndexEntry, Task } from "./index-entry.ts";
import { inferFields } from "./infer-fields.ts";

export type PairedFormatClausePattern =
  | "separate-clauses"
  | "respectively"
  | "reversed-ordering"
  | "ambiguous-alternatives";

export type PairedFormatPair = {
  input: string;
  output: string;
  task: Task;
};

export type PairedFormatClauseFixture = {
  id: string;
  pattern: PairedFormatClausePattern;
  expectedPairs?: readonly PairedFormatPair[];
  crossPairs?: readonly PairedFormatPair[];
  expectAbstention?: boolean;
  entry: IndexEntry;
};

export type PairedFormatTaskClassification =
  "correct" | "cross-pair" | "reversed" | "unknown";

export type PairedFormatClassifiedTask = {
  task: Task;
  classification: PairedFormatTaskClassification;
};

export type PairedFormatFixtureMiss = {
  id: string;
  pattern: PairedFormatClausePattern;
  reasons: (
    | "abstained"
    | "missing-expected"
    | "cross-pair"
    | "reversed-direction"
    | "unknown-guess"
    | "failed-to-abstain"
  )[];
  missingExpected: Task[];
  crossPairs: Task[];
  reversedDirection: Task[];
  unknownGuesses: Task[];
  actualTasks: Task[];
};

export type PairedFormatFixtureResult = {
  id: string;
  pattern: PairedFormatClausePattern;
  outcome:
    | "exact-match"
    | "correct-abstention"
    | "partial"
    | "miss"
    | "excluded-stated";
  origin?: FieldOrigin;
  statedPreserved: boolean;
  abstained: boolean;
  actualTasks: Task[];
  classifiedTasks: PairedFormatClassifiedTask[];
  correctPairs: Task[];
  missingExpected: Task[];
  unsupportedCrossPairs: Task[];
  reversedDirection: Task[];
  unknownGuesses: Task[];
};

export type PairedFormatPatternCounts = {
  fixtures: number;
  eligible: number;
  statedExcluded: number;
  statedPreserved: number;
  abstentions: number;
  correctAbstentions: number;
  exactMatches: number;
  correctPairs: number;
  expectedPairsTotal: number;
  missingExpected: number;
  unsupportedCrossPairs: number;
  reversedDirection: number;
  unknownGuesses: number;
};

export type PairedFormatClausesReport = {
  validationBasis: "supplied-synthetic-fixtures-only";
  realAccuracyClaimed: false;
  rulesChanged: false;
  counts: PairedFormatPatternCounts;
  byPattern: Record<PairedFormatClausePattern, PairedFormatPatternCounts>;
  statedFixtureIds: string[];
  abstentionFixtureIds: string[];
  misses: PairedFormatFixtureMiss[];
  fixtures: PairedFormatFixtureResult[];
};

const validPatterns = new Set<PairedFormatClausePattern>([
  "separate-clauses",
  "respectively",
  "reversed-ordering",
  "ambiguous-alternatives",
]);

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
  left: readonly Task[],
  right: readonly Task[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (task, index) =>
        task.verb === right[index]?.verb &&
        task.object === right[index]?.object,
    )
  );
}

function emptyCounts(): PairedFormatPatternCounts {
  return {
    fixtures: 0,
    eligible: 0,
    statedExcluded: 0,
    statedPreserved: 0,
    abstentions: 0,
    correctAbstentions: 0,
    exactMatches: 0,
    correctPairs: 0,
    expectedPairsTotal: 0,
    missingExpected: 0,
    unsupportedCrossPairs: 0,
    reversedDirection: 0,
    unknownGuesses: 0,
  };
}

function validatePair(
  pair: PairedFormatPair,
  label: string,
  fixtureId: string,
): void {
  if (
    !pair ||
    typeof pair.input !== "string" ||
    !pair.input.trim() ||
    typeof pair.output !== "string" ||
    !pair.output.trim() ||
    !pair.task ||
    typeof pair.task.verb !== "string" ||
    !pair.task.verb.trim() ||
    typeof pair.task.object !== "string" ||
    !pair.task.object.trim()
  ) {
    throw new TypeError(
      `${label} must have non-empty input, output, verb, and object for ${fixtureId}`,
    );
  }
}

function validateFixture(
  fixture: PairedFormatClauseFixture,
  seen: Set<string>,
): void {
  if (typeof fixture.id !== "string" || !fixture.id.trim()) {
    throw new TypeError("fixture.id must be a non-empty string");
  }
  if (seen.has(fixture.id)) {
    throw new TypeError(`duplicate fixture id: ${fixture.id}`);
  }
  seen.add(fixture.id);
  if (!validPatterns.has(fixture.pattern)) {
    throw new TypeError(
      `invalid pattern for ${fixture.id}: ${fixture.pattern}`,
    );
  }
  if (!fixture.entry || fixture.entry.id !== fixture.id) {
    throw new TypeError(`entry id mismatch for ${fixture.id}`);
  }
  for (const pair of fixture.expectedPairs ?? []) {
    validatePair(pair, "expectedPairs item", fixture.id);
  }
  for (const pair of fixture.crossPairs ?? []) {
    validatePair(pair, "crossPairs item", fixture.id);
  }
}

function buildReversedTasks(pairs: readonly PairedFormatPair[]): Task[] {
  return pairs.map((pair) => ({
    verb: pair.task.verb,
    object: `${pair.output} to ${pair.input}`,
  }));
}

function buildCrossTasks(fixture: PairedFormatClauseFixture): Task[] {
  if (fixture.crossPairs && fixture.crossPairs.length > 0) {
    return fixture.crossPairs.map((pair) => pair.task);
  }
  const expected = fixture.expectedPairs ?? [];
  const cross: Task[] = [];
  for (let i = 0; i < expected.length; i++) {
    for (let j = 0; j < expected.length; j++) {
      if (i === j) continue;
      const from = expected[i]!;
      const to = expected[j]!;
      if (
        normalizeText(from.output) !== normalizeText(to.output) &&
        normalizeText(from.input) !== normalizeText(to.output)
      ) {
        const candidate: Task = {
          verb: from.task.verb,
          object: `${from.input} to ${to.output}`,
        };
        if (
          !expected.some((item) => sameTask(item.task, candidate)) &&
          !cross.some((item) => sameTask(item, candidate))
        ) {
          cross.push(candidate);
        }
      }
    }
  }
  return cross;
}

function classifyTask(
  task: Task,
  expectedTasks: readonly Task[],
  crossTasks: readonly Task[],
  reversedTasks: readonly Task[],
): PairedFormatTaskClassification {
  if (expectedTasks.some((item) => sameTask(task, item))) return "correct";
  if (crossTasks.some((item) => sameTask(task, item))) return "cross-pair";
  if (reversedTasks.some((item) => sameTask(task, item))) return "reversed";
  return "unknown";
}

function addCounts(
  target: PairedFormatPatternCounts,
  delta: Partial<PairedFormatPatternCounts>,
): void {
  for (const key of Object.keys(delta) as (keyof PairedFormatPatternCounts)[]) {
    target[key] += delta[key] ?? 0;
  }
}

/**
 * Evaluates supplied synthetic paired-format-conversion fixtures against
 * actual `inferFields` outputs without modifying inference rules.
 */
export function measurePairedFormatClauses(
  fixtures: readonly PairedFormatClauseFixture[],
): PairedFormatClausesReport {
  const counts = emptyCounts();
  const byPattern: Record<
    PairedFormatClausePattern,
    PairedFormatPatternCounts
  > = {
    "separate-clauses": emptyCounts(),
    respectively: emptyCounts(),
    "reversed-ordering": emptyCounts(),
    "ambiguous-alternatives": emptyCounts(),
  };
  const statedFixtureIds: string[] = [];
  const abstentionFixtureIds: string[] = [];
  const misses: PairedFormatFixtureMiss[] = [];
  const results: PairedFormatFixtureResult[] = [];
  const seen = new Set<string>();

  for (const fixture of fixtures) {
    validateFixture(fixture, seen);
    const patternCounts = byPattern[fixture.pattern];
    counts.fixtures++;
    patternCounts.fixtures++;

    const inferred = inferFields(structuredClone(fixture.entry));
    const origin = inferred.tasks?.origin;
    const actualTasks = inferred.tasks?.value ?? [];
    const statedTasks =
      fixture.entry.tasks?.origin === "stated"
        ? fixture.entry.tasks.value
        : undefined;
    const isStated = statedTasks !== undefined;
    const statedPreserved =
      !isStated ||
      (origin === "stated" && sameTaskListExact(actualTasks, statedTasks));

    if (isStated) {
      counts.statedExcluded++;
      patternCounts.statedExcluded++;
      if (statedPreserved) {
        counts.statedPreserved++;
        patternCounts.statedPreserved++;
      }
      statedFixtureIds.push(fixture.id);
      results.push({
        id: fixture.id,
        pattern: fixture.pattern,
        outcome: "excluded-stated",
        origin,
        statedPreserved,
        abstained: actualTasks.length === 0,
        actualTasks,
        classifiedTasks: [],
        correctPairs: [],
        missingExpected: [],
        unsupportedCrossPairs: [],
        reversedDirection: [],
        unknownGuesses: [],
      });
      continue;
    }

    counts.eligible++;
    patternCounts.eligible++;

    const expectedPairs = fixture.expectedPairs ?? [];
    const expectedTasks = expectedPairs.map((pair) => pair.task);
    const crossTasks = buildCrossTasks(fixture);
    const reversedTasks = buildReversedTasks(expectedPairs);
    const abstained = actualTasks.length === 0;

    if (abstained) {
      counts.abstentions++;
      patternCounts.abstentions++;
      abstentionFixtureIds.push(fixture.id);
    }

    const classifiedTasks: PairedFormatClassifiedTask[] = actualTasks.map(
      (task) => ({
        task,
        classification: classifyTask(
          task,
          expectedTasks,
          crossTasks,
          reversedTasks,
        ),
      }),
    );

    const correctPairs: Task[] = [];
    const unsupportedCrossPairs: Task[] = [];
    const reversedDirection: Task[] = [];
    const unknownGuesses: Task[] = [];

    for (const item of classifiedTasks) {
      if (item.classification === "correct") {
        if (!correctPairs.some((seenTask) => sameTask(seenTask, item.task))) {
          correctPairs.push(item.task);
        }
      } else if (item.classification === "cross-pair") {
        unsupportedCrossPairs.push(item.task);
      } else if (item.classification === "reversed") {
        reversedDirection.push(item.task);
      } else {
        unknownGuesses.push(item.task);
      }
    }

    const missingExpected = expectedTasks.filter(
      (expected) => !actualTasks.some((actual) => sameTask(actual, expected)),
    );

    const delta: Partial<PairedFormatPatternCounts> = {
      correctPairs: correctPairs.length,
      expectedPairsTotal: expectedTasks.length,
      missingExpected: missingExpected.length,
      unsupportedCrossPairs: unsupportedCrossPairs.length,
      reversedDirection: reversedDirection.length,
      unknownGuesses: unknownGuesses.length,
    };

    const reasons: PairedFormatFixtureMiss["reasons"] = [];
    if (fixture.expectAbstention) {
      if (abstained) {
        delta.correctAbstentions = 1;
      } else {
        reasons.push("failed-to-abstain");
      }
    } else if (abstained && expectedTasks.length > 0) {
      reasons.push("abstained");
    } else if (missingExpected.length > 0) {
      reasons.push("missing-expected");
    }

    if (unsupportedCrossPairs.length > 0) reasons.push("cross-pair");
    if (reversedDirection.length > 0) reasons.push("reversed-direction");
    if (unknownGuesses.length > 0) reasons.push("unknown-guess");

    let outcome: PairedFormatFixtureResult["outcome"];
    if (fixture.expectAbstention && abstained) {
      outcome = "correct-abstention";
      delta.exactMatches = 1;
    } else if (reasons.length === 0) {
      outcome = "exact-match";
      delta.exactMatches = 1;
    } else if (correctPairs.length > 0) {
      outcome = "partial";
    } else {
      outcome = "miss";
    }

    addCounts(counts, delta);
    addCounts(patternCounts, delta);

    if (reasons.length > 0) {
      misses.push({
        id: fixture.id,
        pattern: fixture.pattern,
        reasons,
        missingExpected,
        crossPairs: unsupportedCrossPairs,
        reversedDirection,
        unknownGuesses,
        actualTasks,
      });
    }

    results.push({
      id: fixture.id,
      pattern: fixture.pattern,
      outcome,
      origin,
      statedPreserved,
      abstained,
      actualTasks,
      classifiedTasks,
      correctPairs,
      missingExpected,
      unsupportedCrossPairs,
      reversedDirection,
      unknownGuesses,
    });
  }

  return {
    validationBasis: "supplied-synthetic-fixtures-only",
    realAccuracyClaimed: false,
    rulesChanged: false,
    counts,
    byPattern,
    statedFixtureIds,
    abstentionFixtureIds,
    misses,
    fixtures: results,
  };
}

function makeEntry(
  id: string,
  description: string | undefined,
  tasks?: IndexEntry["tasks"],
): IndexEntry {
  return {
    id,
    name: "format-converter",
    ...(description === undefined ? {} : { description }),
    kind: { value: "tool", origin: "stated" },
    ...(tasks === undefined ? {} : { tasks }),
    sources: { value: ["synthetic-fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function pair(input: string, output: string): PairedFormatPair {
  return {
    input,
    output,
    task: { verb: "convert", object: `${input} to ${output}` },
  };
}

/**
 * Hand-labelled synthetic offline fixtures covering explicit separate clauses,
 * parallel lists linked by "respectively", reversed ordering, ambiguous
 * alternatives, and a stated-task preservation control.
 */
export function createPairedFormatClauseFixtures(): PairedFormatClauseFixture[] {
  const csvToJson = pair("CSV", "JSON");
  const mdToHtml = pair("Markdown", "HTML");
  const xmlToYaml = pair("XML", "YAML");
  const csvToHtml = pair("CSV", "HTML");
  const mdToJson = pair("Markdown", "JSON");
  const jsonToCsv = pair("JSON", "CSV");
  const htmlToMd = pair("HTML", "Markdown");
  const pngToWebp = pair("PNG", "WebP");
  const gifToMp4 = pair("GIF", "MP4");

  return [
    {
      id: "separate-two-sentences",
      pattern: "separate-clauses",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "separate-two-sentences",
        "Convert CSV to JSON. Convert Markdown to HTML.",
      ),
    },
    {
      id: "separate-two-sentences-stated",
      pattern: "separate-clauses",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "separate-two-sentences-stated",
        "Convert CSV to JSON. Convert Markdown to HTML.",
        {
          value: [
            { verb: "convert", object: "CSV files to JSON objects" },
            { verb: "convert", object: "Markdown notes to HTML pages" },
          ],
          origin: "stated",
        },
      ),
    },
    {
      id: "separate-comma-clause",
      pattern: "separate-clauses",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "separate-comma-clause",
        "Convert CSV to JSON, and convert Markdown to HTML.",
      ),
    },
    {
      id: "separate-semicolon-clause",
      pattern: "separate-clauses",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "separate-semicolon-clause",
        "Convert CSV to JSON; convert Markdown to HTML.",
      ),
    },
    {
      id: "separate-conjunction-one-clause",
      pattern: "separate-clauses",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "separate-conjunction-one-clause",
        "Convert CSV to JSON and Markdown to HTML.",
      ),
    },
    {
      id: "respectively-parallel-list",
      pattern: "respectively",
      expectedPairs: [csvToJson, xmlToYaml],
      entry: makeEntry(
        "respectively-parallel-list",
        "Convert CSV and XML to JSON and YAML respectively.",
      ),
    },
    {
      id: "respectively-comma-before-marker",
      pattern: "respectively",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "respectively-comma-before-marker",
        "Convert CSV and Markdown to JSON and HTML, respectively.",
      ),
    },
    {
      id: "respectively-long-list-abstains",
      pattern: "respectively",
      expectedPairs: [pngToWebp, gifToMp4],
      entry: makeEntry(
        "respectively-long-list-abstains",
        "Convert PNG, GIF, and TIFF to WebP, MP4, and PDF respectively.",
      ),
    },
    {
      id: "reversed-sentence-order",
      pattern: "reversed-ordering",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "reversed-sentence-order",
        "Convert Markdown to HTML. Convert CSV to JSON.",
      ),
    },
    {
      id: "reversed-both-directions",
      pattern: "reversed-ordering",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "reversed-both-directions",
        "Convert JSON to CSV. Convert HTML to Markdown.",
      ),
    },
    {
      id: "reversed-one-direction",
      pattern: "reversed-ordering",
      expectedPairs: [csvToJson, mdToHtml],
      entry: makeEntry(
        "reversed-one-direction",
        "Convert HTML to Markdown. Convert CSV to JSON.",
      ),
    },
    {
      id: "reversed-cross-paired",
      pattern: "reversed-ordering",
      expectedPairs: [csvToJson, mdToHtml],
      crossPairs: [csvToHtml, mdToJson],
      entry: makeEntry(
        "reversed-cross-paired",
        "Convert CSV to HTML. Convert Markdown to JSON.",
      ),
    },
    {
      id: "ambiguous-or-alternatives",
      pattern: "ambiguous-alternatives",
      expectAbstention: true,
      crossPairs: [csvToHtml, mdToJson, jsonToCsv, htmlToMd],
      entry: makeEntry(
        "ambiguous-or-alternatives",
        "Convert CSV or Markdown to JSON or HTML.",
      ),
    },
    {
      id: "ambiguous-no-leading-verb",
      pattern: "ambiguous-alternatives",
      expectAbstention: true,
      entry: makeEntry(
        "ambiguous-no-leading-verb",
        "Handles CSV, Markdown, JSON, and HTML conversions.",
      ),
    },
    {
      id: "ambiguous-single-input-two-outputs",
      pattern: "ambiguous-alternatives",
      expectAbstention: true,
      entry: makeEntry(
        "ambiguous-single-input-two-outputs",
        "Convert CSV to JSON or HTML.",
      ),
    },
  ];
}
