import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureFormatConversionPairs } from "../packages/core/src/inference-format-conversion-pairs.ts";
import { evaluateUseCaseBoundaries } from "../packages/core/src/inference-use-case-boundaries.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const pdfToText = task("convert", "PDF to text");
const textToPdf = task("convert", "text to PDF");
const csvToJson = task("convert", "CSV to JSON");
const jsonToCsv = task("convert", "JSON to CSV");

function makeEntry(id, description, options = {}) {
  return checkIndexEntry({
    id,
    name: options.name ?? "synthetic-document-helper",
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    ...(options.tasks ? { tasks: options.tasks } : {}),
    ...(options.useCases ? { useCases: options.useCases } : {}),
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
}

function makePair(fixture) {
  return {
    id: fixture.id,
    ...(fixture.expected ? { expected: fixture.expected } : {}),
    ...(fixture.reversed ? { reversed: fixture.reversed } : {}),
    first: makeEntry(fixture.id, fixture.first, fixture.firstOptions),
    second: makeEntry(fixture.id, fixture.second, fixture.secondOptions),
  };
}

/**
 * Inspectable synthetic fixture table.
 * Each pair holds the main action fixed while varying condition direction
 * (opposing vs same) and clause position (leading, trailing, parenthetical,
 * separate sentence). No real listings are used and no real accuracy is claimed.
 */
const CONVERSION_CONDITION_FIXTURES = [
  {
    id: "pdf-trailing-when-clause",
    position: "trailing-when-clause",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert PDF to text when converting text to PDF.",
    second: "Convert PDF to text when converting PDF to text.",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "expected",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-leading-when-clause",
    position: "leading-when-clause",
    expected: pdfToText,
    reversed: textToPdf,
    first: "When converting text to PDF, convert PDF to text.",
    second: "When converting PDF to text, convert PDF to text.",
    expectedPairOutcome: "neither-direction",
    expectedFirstListing: "neither",
    expectedSecondListing: "neither",
  },
  {
    id: "pdf-trailing-use-when-sentence",
    position: "trailing-use-when-sentence",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert PDF to text. Use this skill when converting text to PDF.",
    second: "Convert PDF to text. Use this skill when converting PDF to text.",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "expected",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-leading-use-when-sentence",
    position: "leading-use-when-sentence",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Use this skill when converting text to PDF. Convert PDF to text.",
    second: "Use this skill when converting PDF to text. Convert PDF to text.",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "expected",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-parenthetical-condition",
    position: "parenthetical-condition",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert PDF to text (use when converting text to PDF).",
    second: "Convert PDF to text (use when converting PDF to text).",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "expected",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-trailing-bare-condition-sentence",
    position: "trailing-bare-condition-sentence",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert PDF to text. Converting text to PDF.",
    second: "Convert PDF to text. Converting PDF to text.",
    expectedPairOutcome: "both-directions",
    expectedFirstListing: "both-directions",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-leading-bare-condition-sentence",
    position: "leading-bare-condition-sentence",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Converting text to PDF. Convert PDF to text.",
    second: "Converting PDF to text. Convert PDF to text.",
    expectedPairOutcome: "both-directions",
    expectedFirstListing: "both-directions",
    expectedSecondListing: "expected",
  },
  {
    id: "pdf-mixed-leading-and-trailing",
    position: "mixed-position",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert PDF to text. Use when converting text to PDF.",
    second: "When converting text to PDF, convert PDF to text.",
    expectedPairOutcome: "mixed",
    expectedFirstListing: "expected",
    expectedSecondListing: "neither",
  },
  {
    id: "csv-trailing-use-when-sentence",
    position: "trailing-use-when-sentence",
    expected: csvToJson,
    reversed: jsonToCsv,
    first: "Convert CSV to JSON. Use when converting JSON to CSV.",
    second: "Convert CSV to JSON. Use when converting CSV to JSON.",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "expected",
    expectedSecondListing: "expected",
  },
  {
    id: "csv-leading-when-clause",
    position: "leading-when-clause",
    expected: csvToJson,
    reversed: jsonToCsv,
    first: "When converting JSON to CSV, convert CSV to JSON.",
    second: "When converting CSV to JSON, convert CSV to JSON.",
    expectedPairOutcome: "neither-direction",
    expectedFirstListing: "neither",
    expectedSecondListing: "neither",
  },
  {
    id: "reversed-main-with-opposing-condition",
    position: "trailing-use-when-sentence",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert text to PDF. Use when converting PDF to text.",
    second: "Convert text to PDF. Use when converting text to PDF.",
    expectedPairOutcome: "same-one-way-task",
    expectedFirstListing: "reversed",
    expectedSecondListing: "reversed",
  },
  {
    id: "control-stated-tasks-and-use-cases",
    position: "control-stated",
    expected: pdfToText,
    reversed: textToPdf,
    first: "Convert text to PDF. Use when converting PDF to text.",
    second: "When converting text to PDF, convert PDF to text.",
    firstOptions: {
      tasks: stated([pdfToText]),
      useCases: stated(["converting text to PDF"]),
    },
    secondOptions: {
      tasks: stated([pdfToText]),
      useCases: stated(["converting PDF to text"]),
    },
    expectedPairOutcome: "excluded-stated",
    expectedFirstListing: "stated",
    expectedSecondListing: "stated",
  },
];

const USE_CASE_CONDITION_EXAMPLES = [
  {
    id: "pdf-trailing-use-when",
    pair: "pdf-use-when-direction",
    description:
      "Convert PDF to text. Use this skill when converting text to PDF.",
    expectedConditions: ["converting text to PDF"],
  },
  {
    id: "pdf-leading-use-when",
    pair: "pdf-use-when-direction",
    description:
      "Use this skill when converting text to PDF. Convert PDF to text.",
    expectedConditions: ["converting text to PDF"],
  },
  {
    id: "pdf-dotted-filename-condition",
    description: "Convert PDF to text. Use when converting report.pdf to text.",
    expectedConditions: ["converting report.pdf to text"],
  },
  {
    id: "csv-trailing-use-when",
    pair: "csv-use-when-direction",
    description: "Convert CSV to JSON. Use when converting JSON to CSV.",
    expectedConditions: ["converting JSON to CSV"],
  },
  {
    id: "csv-leading-use-when",
    pair: "csv-use-when-direction",
    description: "Use when converting JSON to CSV. Convert CSV to JSON.",
    expectedConditions: ["converting JSON to CSV"],
  },
  {
    id: "bare-when-clause-no-use-prefix",
    description: "Convert PDF to text when converting text to PDF.",
    expectedConditions: [],
  },
  {
    id: "control-stated-use-case",
    description: "Convert text to PDF. Use when converting PDF to text.",
    expectedConditions: ["converting PDF to text"],
    stated: ["converting text to PDF"],
  },
];

test("paired conversion descriptions record reversed, mixed, abstained, and stated outcomes separately", () => {
  const pairs = CONVERSION_CONDITION_FIXTURES.map(makePair);
  const snapshot = structuredClone(pairs);

  const report = measureFormatConversionPairs(pairs);

  assert.deepEqual(pairs, snapshot, "evaluation must not mutate input pairs");
  assert.equal(report.validationBasis, "supplied-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);

  assert.deepEqual(report.counts, {
    pairs: 12,
    eligiblePairs: 11,
    bothDirections: 2,
    neitherDirection: 2,
    sameOneWayTask: 6,
    differentOneWayTasks: 0,
    mixed: 1,
    unlabelled: 0,
    statedExcluded: 1,
    statedPreserved: 1,
  });

  for (const fixture of CONVERSION_CONDITION_FIXTURES) {
    const actual = report.pairs.find((item) => item.id === fixture.id);
    assert.ok(actual, `missing pair result for ${fixture.id}`);
    assert.equal(
      actual.outcome,
      fixture.expectedPairOutcome,
      `unexpected pair outcome for ${fixture.id}`,
    );
    assert.equal(
      actual.first.outcome,
      fixture.expectedFirstListing,
      `unexpected first listing outcome for ${fixture.id}`,
    );
    assert.equal(
      actual.second.outcome,
      fixture.expectedSecondListing,
      `unexpected second listing outcome for ${fixture.id}`,
    );
  }

  assert.deepEqual(report.bothDirectionsPairIds, [
    "pdf-trailing-bare-condition-sentence",
    "pdf-leading-bare-condition-sentence",
  ]);
  assert.deepEqual(report.neitherDirectionPairIds, [
    "pdf-leading-when-clause",
    "csv-leading-when-clause",
  ]);
  assert.deepEqual(report.statedPairIds, [
    "control-stated-tasks-and-use-cases",
  ]);

  const reversedControl = report.pairs.find(
    (item) => item.id === "reversed-main-with-opposing-condition",
  );
  assert.equal(reversedControl.first.outcome, "reversed");
  assert.equal(reversedControl.second.outcome, "reversed");
  assert.equal(reversedControl.first.hasExpected, false);
  assert.equal(reversedControl.first.hasReversed, true);
});

test("use-case boundary evaluation separates condition extraction, truncation, abstention, and stated controls", () => {
  const report = evaluateUseCaseBoundaries(USE_CASE_CONDITION_EXAMPLES);

  assert.deepEqual(report.counts, {
    examples: 7,
    conditions: 5,
    exact: 4,
    missing: 0,
    truncated: 1,
    overlong: 0,
    other: 0,
  });
  assert.deepEqual(report.pairs, [
    {
      pair: "pdf-use-when-direction",
      examples: 2,
      exactConditions: 2,
      conditions: 2,
    },
    {
      pair: "csv-use-when-direction",
      examples: 2,
      exactConditions: 2,
      conditions: 2,
    },
  ]);
  assert.deepEqual(report.missingValueControls, {
    examples: 1,
    correctlyEmpty: 1,
    falseValues: 0,
  });
  assert.deepEqual(report.statedControls, {
    examples: 1,
    preserved: 1,
    changed: 0,
  });
  assert.deepEqual(
    report.failures.map(({ id, outcome, inferred }) => ({
      id,
      outcome,
      inferred,
    })),
    [
      {
        id: "pdf-dotted-filename-condition",
        outcome: "truncated",
        inferred: ["converting report"],
      },
    ],
  );
});

test("inferFields preserves explicit stated tasks and use cases intact and abstains on leading when-clause tasks", () => {
  const statedEntry = makeEntry(
    "skill:stated-conversion-control",
    "Convert text to PDF. Use when converting PDF to text.",
    {
      tasks: stated([pdfToText]),
      useCases: stated(["converting text to PDF"]),
    },
  );
  const statedSnapshot = structuredClone(statedEntry);
  const statedResult = inferFields(statedEntry);

  assert.deepEqual(statedEntry, statedSnapshot);
  assert.deepEqual(statedResult.tasks, {
    value: [pdfToText],
    origin: "stated",
  });
  assert.deepEqual(statedResult.useCases, {
    value: ["converting text to PDF"],
    origin: "stated",
  });
  assert.equal(statedResult.category?.origin, "worked-out");

  const leadingCondition = makeEntry(
    "skill:leading-when-abstention",
    "When converting text to PDF, convert PDF to text.",
  );
  const leadingResult = inferFields(leadingCondition);
  assert.equal(leadingResult.tasks, undefined);
  assert.equal(leadingResult.useCases, undefined);

  const nonConversionMain = makeEntry(
    "skill:check-with-conversion-condition",
    "Check formatting. Use when converting PDF to text.",
  );
  const nonConversionResult = inferFields(nonConversionMain);
  assert.deepEqual(nonConversionResult.tasks, {
    value: [task("check", "formatting")],
    origin: "worked-out",
  });
  assert.deepEqual(nonConversionResult.useCases, {
    value: ["converting PDF to text"],
    origin: "worked-out",
  });
});
