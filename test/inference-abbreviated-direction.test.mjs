import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { auditInferenceAbbreviations } from "../packages/core/src/inference-abbreviation-audit.ts";
import { measureFormatConversionPairs } from "../packages/core/src/inference-format-conversion-pairs.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const entry = (id, description, overrides = {}) => ({
  id,
  name: "format-converter",
  ...(description === undefined ? {} : { description }),
  kind: stated("tool"),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const abbreviationPair = (
  id,
  abbreviation,
  expansion,
  abbreviatedDescription,
  expandedDescription,
  reference = {},
  overrides = {},
) => ({
  id,
  abbreviation,
  expansion,
  abbreviated: entry(id, abbreviatedDescription, overrides),
  expanded: entry(id, expandedDescription, overrides),
  reference,
});

const conversionPair = (
  id,
  firstDescription,
  secondDescription,
  expected,
  reversed,
  overrides = {},
) => ({
  id,
  ...(expected ? { expected, reversed } : {}),
  first: entry(id, firstDescription, overrides),
  second: entry(id, secondDescription, overrides),
});

const pdfToCsv = task("convert", "PDF to CSV");
const csvToPdf = task("convert", "CSV to PDF");
const fullPdfToCsv = task("convert", "portable document format to CSV");
const csvToFullPdf = task("convert", "CSV to portable document format");

test("separates loss of a correct task, abstention, and reversed direction on single-endpoint expansion", () => {
  const lossPair = abbreviationPair(
    "single-endpoint-loss",
    "PDF",
    "portable document format",
    "Convert PDF to CSV.",
    "Convert portable document format to CSV.",
    { tasks: [pdfToCsv] },
  );
  const abstentionPair = abbreviationPair(
    "single-endpoint-abstention",
    "PDF",
    "portable document format",
    "Convert PDF source files to CSV export tables.",
    "Convert portable document format source files to CSV export tables.",
    { tasks: [task("convert", "PDF source files to CSV export tables")] },
  );

  const audit = auditInferenceAbbreviations([lossPair, abstentionPair]);
  assert.equal(audit.validationBasis, "supplied-pairs-and-labels-only");
  assert.deepEqual(audit.tasks.lostCorrect.ids, [
    "single-endpoint-loss",
    "single-endpoint-abstention",
  ]);
  assert.deepEqual(audit.tasks.abstentions.ids, ["single-endpoint-abstention"]);
  assert.deepEqual(audit.tasks.newlyCorrect.ids, []);
  assert.deepEqual(audit.tasks.unchangedCorrect.ids, []);

  // Trace directly back to inferFields: loss still predicts the forward
  // expanded task (neither abstained nor reversed), while the >8-word
  // expansion abstains completely.
  const lossBefore = inferFields(structuredClone(lossPair.abbreviated));
  const lossAfter = inferFields(structuredClone(lossPair.expanded));
  assert.deepEqual(lossBefore.tasks, {
    value: [pdfToCsv],
    origin: "worked-out",
  });
  assert.deepEqual(lossAfter.tasks, {
    value: [fullPdfToCsv],
    origin: "worked-out",
  });

  const abstainBefore = inferFields(
    structuredClone(abstentionPair.abbreviated),
  );
  const abstainAfter = inferFields(structuredClone(abstentionPair.expanded));
  assert.deepEqual(abstainBefore.tasks, {
    value: [task("convert", "PDF source files to CSV export tables")],
    origin: "worked-out",
  });
  assert.equal(abstainAfter.tasks, undefined);

  // Combine with measureFormatConversionPairs to separate reversal from loss
  // and abstention.
  const conversionReport = measureFormatConversionPairs([
    conversionPair(
      "abbreviated-swapped",
      "Convert PDF to CSV.",
      "Convert CSV to PDF.",
      pdfToCsv,
      csvToPdf,
    ),
    conversionPair(
      "expanded-swapped",
      "Convert portable document format to CSV.",
      "Convert CSV to portable document format.",
      fullPdfToCsv,
      csvToFullPdf,
    ),
    conversionPair(
      "expanded-vs-abbreviated-ref",
      "Convert portable document format to CSV.",
      "Convert CSV to portable document format.",
      pdfToCsv,
      csvToPdf,
    ),
    conversionPair(
      "expanded-over-word-limit",
      "Convert portable document format source files to CSV export tables.",
      "Convert CSV export tables to portable document format source files.",
      task("convert", "PDF source files to CSV export tables"),
      task("convert", "CSV export tables to PDF source files"),
    ),
    conversionPair(
      "reversed-only-forward-expected",
      "Convert CSV to PDF.",
      "Convert CSV to PDF.",
      pdfToCsv,
      csvToPdf,
    ),
  ]);

  assert.equal(conversionReport.validationBasis, "supplied-fixtures-only");
  assert.equal(conversionReport.realAccuracyClaimed, false);

  const byId = new Map(conversionReport.pairs.map((item) => [item.id, item]));
  assert.equal(byId.get("abbreviated-swapped").outcome, "both-directions");
  assert.equal(byId.get("abbreviated-swapped").first.outcome, "expected");
  assert.equal(byId.get("abbreviated-swapped").second.outcome, "reversed");

  assert.equal(byId.get("expanded-swapped").outcome, "both-directions");
  assert.equal(byId.get("expanded-swapped").first.outcome, "expected");
  assert.equal(byId.get("expanded-swapped").second.outcome, "reversed");

  // Expanded wording scored against the abbreviated reference loses both
  // matches (neither-direction), distinct from a reversal.
  assert.equal(
    byId.get("expanded-vs-abbreviated-ref").outcome,
    "neither-direction",
  );
  assert.deepEqual(byId.get("expanded-vs-abbreviated-ref").first.tasks, [
    fullPdfToCsv,
  ]);
  assert.deepEqual(byId.get("expanded-vs-abbreviated-ref").second.tasks, [
    csvToFullPdf,
  ]);

  // Over-limit expanded wording abstains (empty task arrays) rather than
  // reversing.
  assert.equal(
    byId.get("expanded-over-word-limit").outcome,
    "neither-direction",
  );
  assert.deepEqual(byId.get("expanded-over-word-limit").first.tasks, []);
  assert.deepEqual(byId.get("expanded-over-word-limit").second.tasks, []);

  // Reversed-only prediction is tracked separately from loss and abstention.
  assert.equal(
    byId.get("reversed-only-forward-expected").outcome,
    "same-one-way-task",
  );
  assert.equal(
    byId.get("reversed-only-forward-expected").first.outcome,
    "reversed",
  );
  assert.equal(
    byId.get("reversed-only-forward-expected").second.outcome,
    "reversed",
  );
});

test("preserves both explicit directions across abbreviation expansion", () => {
  const abbreviatedFirst = "Convert PDF to CSV. Convert CSV to PDF.";
  const abbreviatedSecond = "Convert CSV to PDF. Convert PDF to CSV.";
  const expandedFirst =
    "Convert portable document format to CSV. Convert CSV to portable document format.";
  const expandedSecond =
    "Convert CSV to portable document format. Convert portable document format to CSV.";

  const audit = auditInferenceAbbreviations([
    abbreviationPair(
      "both-explicit-abbrev-ref",
      "PDF",
      "portable document format",
      abbreviatedFirst,
      expandedFirst,
      { tasks: [pdfToCsv, csvToPdf] },
    ),
    abbreviationPair(
      "both-explicit-expanded-ref",
      "PDF",
      "portable document format",
      abbreviatedFirst,
      expandedFirst,
      { tasks: [fullPdfToCsv, csvToFullPdf] },
    ),
  ]);

  assert.deepEqual(audit.tasks.lostCorrect.ids, ["both-explicit-abbrev-ref"]);
  assert.deepEqual(audit.tasks.newlyCorrect.ids, [
    "both-explicit-expanded-ref",
  ]);
  assert.deepEqual(audit.tasks.abstentions.ids, []);

  const report = measureFormatConversionPairs([
    conversionPair(
      "both-explicit-abbreviated",
      abbreviatedFirst,
      abbreviatedSecond,
      pdfToCsv,
      csvToPdf,
    ),
    conversionPair(
      "both-explicit-expanded",
      expandedFirst,
      expandedSecond,
      fullPdfToCsv,
      csvToFullPdf,
    ),
  ]);

  assert.deepEqual(report.bothDirectionsPairIds, [
    "both-explicit-abbreviated",
    "both-explicit-expanded",
  ]);
  for (const pairResult of report.pairs) {
    assert.equal(pairResult.first.outcome, "both-directions");
    assert.equal(pairResult.second.outcome, "both-directions");
  }

  assert.deepEqual(inferFields(entry("trace-1", expandedFirst)).tasks?.value, [
    fullPdfToCsv,
    csvToFullPdf,
  ]);
  assert.deepEqual(inferFields(entry("trace-2", expandedSecond)).tasks?.value, [
    csvToFullPdf,
    fullPdfToCsv,
  ]);
});

test("preserves source-stated conversion tasks across every wording variant", () => {
  const statedOverride = { tasks: stated([pdfToCsv]) };
  const variants = [
    abbreviationPair(
      "stated-forward",
      "PDF",
      "portable document format",
      "Convert PDF to CSV.",
      "Convert portable document format to CSV.",
      { tasks: [pdfToCsv] },
      statedOverride,
    ),
    abbreviationPair(
      "stated-swapped",
      "PDF",
      "portable document format",
      "Convert CSV to PDF.",
      "Convert CSV to portable document format.",
      { tasks: [pdfToCsv] },
      statedOverride,
    ),
    abbreviationPair(
      "stated-both-directions",
      "PDF",
      "portable document format",
      "Convert PDF to CSV. Convert CSV to PDF.",
      "Convert portable document format to CSV. Convert CSV to portable document format.",
      { tasks: [pdfToCsv] },
      statedOverride,
    ),
    abbreviationPair(
      "stated-over-word-limit",
      "PDF",
      "portable document format",
      "Convert PDF source files to CSV export tables.",
      "Convert portable document format source files to CSV export tables.",
      { tasks: [pdfToCsv] },
      statedOverride,
    ),
  ];

  const auditSnapshot = structuredClone(variants);
  const audit = auditInferenceAbbreviations(variants);
  assert.deepEqual(variants, auditSnapshot);
  assert.deepEqual(audit.tasks.preservedStated.ids, [
    "stated-forward",
    "stated-swapped",
    "stated-both-directions",
    "stated-over-word-limit",
  ]);
  assert.deepEqual(audit.tasks.newlyCorrect.ids, []);
  assert.deepEqual(audit.tasks.lostCorrect.ids, []);
  assert.deepEqual(audit.tasks.unchangedCorrect.ids, []);
  assert.deepEqual(audit.tasks.unchangedMisses.ids, []);
  assert.deepEqual(audit.tasks.abstentions.ids, []);

  const conversionFixtures = variants.map((variant) =>
    conversionPair(
      variant.id,
      variant.abbreviated.description,
      variant.expanded.description,
      pdfToCsv,
      csvToPdf,
      statedOverride,
    ),
  );
  const conversionSnapshot = structuredClone(conversionFixtures);
  const conversionReport = measureFormatConversionPairs(conversionFixtures);
  assert.deepEqual(conversionFixtures, conversionSnapshot);
  assert.equal(conversionReport.counts.eligiblePairs, 0);
  assert.equal(conversionReport.counts.statedExcluded, variants.length);
  assert.equal(conversionReport.counts.statedPreserved, variants.length);
  for (const item of conversionReport.pairs) {
    assert.equal(item.outcome, "excluded-stated");
    assert.equal(item.statedPreserved, true);
    assert.deepEqual(item.first.tasks, [pdfToCsv]);
    assert.deepEqual(item.second.tasks, [pdfToCsv]);
  }

  // Direct inferFields check confirms origin stays "stated" and value matches.
  for (const variant of variants) {
    for (const listing of [variant.abbreviated, variant.expanded]) {
      const inferred = inferFields(structuredClone(listing));
      assert.deepEqual(inferred.tasks, stated([pdfToCsv]));
    }
  }
});

test("excludes ambiguous abbreviations without supplied references from correctness totals", () => {
  const ambiguousPairs = [
    abbreviationPair(
      "ambiguous-ps-postscript",
      "PS",
      "PostScript",
      "Convert PS to PDF.",
      "Convert PostScript to PDF.",
    ),
    abbreviationPair(
      "ambiguous-ps-photoshop",
      "PS",
      "Photoshop",
      "Convert PS to PNG.",
      "Convert Photoshop to PNG.",
    ),
  ];

  const audit = auditInferenceAbbreviations(ambiguousPairs);
  assert.equal(audit.pairedEntries, 2);
  assert.equal(audit.validationBasis, "supplied-pairs-and-labels-only");
  for (const field of [audit.category, audit.tasks, audit.useCases]) {
    assert.deepEqual(field.missingReference.ids, [
      "ambiguous-ps-postscript",
      "ambiguous-ps-photoshop",
    ]);
    assert.equal(field.newlyCorrect.count, 0);
    assert.equal(field.lostCorrect.count, 0);
    assert.equal(field.unchangedCorrect.count, 0);
    assert.equal(field.unchangedMisses.count, 0);
    assert.equal(field.abstentions.count, 0);
  }

  const conversionReport = measureFormatConversionPairs([
    conversionPair(
      "ambiguous-ps-postscript",
      "Convert PS to PDF.",
      "Convert PostScript to PDF.",
    ),
    conversionPair(
      "ambiguous-ps-photoshop",
      "Convert PS to PNG.",
      "Convert Photoshop to PNG.",
    ),
  ]);
  assert.equal(conversionReport.realAccuracyClaimed, false);
  assert.equal(conversionReport.counts.eligiblePairs, 0);
  assert.equal(conversionReport.counts.unlabelled, 2);
  assert.equal(conversionReport.counts.bothDirections, 0);
  assert.equal(conversionReport.counts.sameOneWayTask, 0);
  assert.equal(conversionReport.counts.differentOneWayTasks, 0);
  for (const item of conversionReport.pairs) {
    assert.equal(item.outcome, "unlabelled");
  }
});

test("traces every pair discrepancy directly to inferFields without mutating inputs", () => {
  const fixtures = [
    conversionPair(
      "trace-swapped",
      "Convert PDF to CSV.",
      "Convert CSV to PDF.",
      pdfToCsv,
      csvToPdf,
    ),
    conversionPair(
      "trace-single-expanded",
      "Convert PDF to CSV.",
      "Convert portable document format to CSV.",
      pdfToCsv,
      csvToPdf,
    ),
    conversionPair(
      "trace-both-directions",
      "Convert PDF to CSV. Convert CSV to PDF.",
      "Convert CSV to portable document format. Convert portable document format to CSV.",
      pdfToCsv,
      csvToPdf,
    ),
  ];
  const snapshot = structuredClone(fixtures);
  const report = measureFormatConversionPairs(fixtures);
  assert.deepEqual(fixtures, snapshot);

  for (let i = 0; i < fixtures.length; i++) {
    const fixture = fixtures[i];
    const result = report.pairs[i];
    const firstInferred = inferFields(structuredClone(fixture.first));
    const secondInferred = inferFields(structuredClone(fixture.second));
    assert.deepEqual(result.first.tasks, firstInferred.tasks?.value ?? []);
    assert.deepEqual(result.second.tasks, secondInferred.tasks?.value ?? []);
    assert.equal(firstInferred.tasks?.origin, "worked-out");
    assert.equal(secondInferred.tasks?.origin, "worked-out");
  }

  const singleExpanded = report.pairs.find(
    (item) => item.id === "trace-single-expanded",
  );
  assert.equal(singleExpanded.outcome, "mixed");
  assert.equal(singleExpanded.first.outcome, "expected");
  assert.equal(singleExpanded.second.outcome, "neither");
});
