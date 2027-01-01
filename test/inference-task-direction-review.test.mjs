import assert from "node:assert/strict";
import test from "node:test";

import { reviewInferenceTaskDirection } from "../packages/core/src/inference-task-direction-review.ts";

function entry(id, name, overrides = {}) {
  return {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

const textToPdf = { verb: "convert", object: "text to PDF" };
const pdfToText = { verb: "convert", object: "PDF to text" };

test("reports direction outcomes separately and counts pair collapse", () => {
  const report = reviewInferenceTaskDirection([
    {
      pairId: "names",
      left: { entry: entry("n1", "convertTextToPdf"), expected: textToPdf },
      right: { entry: entry("n2", "convertPdfToText"), expected: pdfToText },
    },
    {
      pairId: "description-heading",
      left: {
        entry: entry("d1", "Text to PDF", {
          description: "Convert text to PDF files.",
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("d2", "PDF to text", {
          description: "Convert PDF documents to text.",
        }),
        expected: pdfToText,
      },
    },
    {
      pairId: "tags-and-missing-label",
      left: {
        entry: entry("t1", "Text conversion", {
          sourceTags: ["convert text to PDF"],
        }),
        expected: textToPdf,
      },
      right: { entry: entry("t2", "PDF conversion") },
    },
    {
      pairId: "stated-and-order",
      left: {
        entry: entry("s1", "convertTextToPdf", {
          tasks: { value: [textToPdf], origin: "stated" },
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("s2", "convertTextToPdf"),
        expected: { verb: "convert", object: "text PDF to" },
      },
    },
    {
      pairId: "missed-rule-example",
      left: { entry: entry("m1", "convertPdfToMarkdown"), expected: textToPdf },
      right: { entry: entry("m2", "convertTextToHtml"), expected: pdfToText },
    },
  ]);

  assert.deepEqual(report.totals, {
    correct: 2,
    reversed: 1,
    other: 4,
    abstention: 1,
    sourceStated: 1,
    missingLabel: 1,
  });
  assert.equal(report.pairs.total, 5);
  assert.equal(report.pairs.comparable, 3);
  assert.equal(report.pairs.collapsed, 0);
  assert.equal(report.pairs.samePredictionRate, 0);
  assert.equal(
    report.outcomes.find((row) => row.id === "t1").status,
    "abstention",
  );
  assert.equal(
    report.outcomes.find((row) => row.id === "t2").status,
    "missing-label",
  );
  assert.equal(
    report.outcomes.find((row) => row.id === "s1").status,
    "source-stated",
  );
  assert.equal(
    report.outcomes.find((row) => row.id === "s2").status,
    "reversed",
  );
  assert.equal(report.outcomes.find((row) => row.id === "m1").status, "other");
  assert.equal(report.outcomes.find((row) => row.id === "m2").status, "other");
});

test("identifies reverse-direction predictions and pair collapse", () => {
  const report = reviewInferenceTaskDirection([
    {
      pairId: "reverse",
      left: { entry: entry("r1", "convertPdfToText"), expected: textToPdf },
      right: { entry: entry("r2", "convertPdfToText"), expected: pdfToText },
    },
  ]);
  assert.deepEqual(report.totals, {
    correct: 1,
    reversed: 1,
    other: 0,
    abstention: 0,
    sourceStated: 0,
    missingLabel: 0,
  });
  assert.equal(report.pairs.collapsed, 1);
  assert.equal(report.pairs.samePredictionRate, 1);
});
