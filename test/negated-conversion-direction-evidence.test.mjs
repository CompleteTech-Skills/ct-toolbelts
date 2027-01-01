import assert from "node:assert/strict";
import test from "node:test";

import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceNegationPairs } from "../packages/core/src/inference-negation-pairs.ts";
import { reviewInferenceTaskDirection } from "../packages/core/src/inference-task-direction-review.ts";

function entry(id, name, overrides = {}) {
  return {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });

const textToPdf = task("convert", "text to PDF");
const pdfToText = task("convert", "PDF to text");
const markdownToHtml = task("convert", "Markdown to HTML");
const htmlToMarkdown = task("convert", "HTML to Markdown");
const csvToJson = task("convert", "CSV to JSON");
const jsonToCsv = task("convert", "JSON to CSV");

function normalizedTaskKey(item) {
  return JSON.stringify([
    item.verb.trim().toLowerCase(),
    item.object.trim().replace(/\s+/gu, " ").toLowerCase(),
  ]);
}

function reportNegativeClauseOnlyInference(examples) {
  const rows = [];
  for (const example of examples) {
    const input = structuredClone(example.entry);
    const result = inferFields(input);
    const predicted = result.tasks?.value ?? [];
    const inferredOrigin = result.tasks?.origin;
    const matchedDeniedDirection = predicted.some(
      (item) =>
        normalizedTaskKey(item) === normalizedTaskKey(example.deniedDirection),
    );
    const matchedSupportedDirection = predicted.some(
      (item) =>
        normalizedTaskKey(item) ===
        normalizedTaskKey(example.supportedDirection),
    );
    const inferredFromNegativeClause =
      inferredOrigin === "worked-out" &&
      predicted.length > 0 &&
      !matchedSupportedDirection;
    rows.push({
      id: example.id,
      deniedDirection: example.deniedDirection,
      supportedDirection: example.supportedDirection,
      inferred: predicted,
      inferredOrigin: inferredOrigin ?? null,
      inferredFromNegativeClause,
      matchedDeniedDirection,
      matchedSupportedDirection,
    });
  }
  return {
    basis: "hand-labelled-negative-only-examples",
    total: rows.length,
    abstentions: rows.filter((row) => row.inferred.length === 0).length,
    flaggedIds: rows
      .filter((row) => row.inferredFromNegativeClause)
      .map((row) => row.id),
    rows,
  };
}

test("inferFields handles swapped directions and moved negated clauses without mutation", () => {
  const cases = [
    {
      id: "sentence-after-t2p",
      input: entry("sentence-after-t2p", "format-converter", {
        description: "Convert text to PDF. Do not convert PDF to text.",
      }),
      expected: [textToPdf],
    },
    {
      id: "sentence-after-p2t",
      input: entry("sentence-after-p2t", "format-converter", {
        description: "Convert PDF to text. Do not convert text to PDF.",
      }),
      expected: [pdfToText],
    },
    {
      id: "sentence-before-m2h",
      input: entry("sentence-before-m2h", "doc-converter", {
        description:
          "Do not convert HTML to Markdown. Convert Markdown to HTML.",
      }),
      expected: [markdownToHtml],
    },
    {
      id: "sentence-before-h2m",
      input: entry("sentence-before-h2m", "doc-converter", {
        description:
          "Do not convert Markdown to HTML. Convert HTML to Markdown.",
      }),
      expected: [htmlToMarkdown],
    },
    {
      id: "but-after-c2j",
      input: entry("but-after-c2j", "data-converter", {
        description: "Convert CSV to JSON, but do not convert JSON to CSV.",
      }),
      expected: [csvToJson],
    },
    {
      id: "but-after-j2c",
      input: entry("but-after-j2c", "data-converter", {
        description: "Convert JSON to CSV, but do not convert CSV to JSON.",
      }),
      expected: [jsonToCsv],
    },
    {
      id: "but-before-t2p-abstains",
      input: entry("but-before-t2p-abstains", "format-converter", {
        description: "Do not convert PDF to text, but convert text to PDF.",
      }),
      expected: undefined,
    },
    {
      id: "but-before-p2t-abstains",
      input: entry("but-before-p2t-abstains", "format-converter", {
        description: "Do not convert text to PDF, but convert PDF to text.",
      }),
      expected: undefined,
    },
    {
      id: "while-after-m2h",
      input: entry("while-after-m2h", "doc-converter", {
        description:
          "Convert Markdown to HTML while not converting HTML to Markdown.",
      }),
      expected: [markdownToHtml],
    },
    {
      id: "while-before-m2h-abstains",
      input: entry("while-before-m2h-abstains", "doc-converter", {
        description:
          "Do not convert HTML to Markdown while converting Markdown to HTML.",
      }),
      expected: undefined,
    },
    {
      id: "unlike-t2p",
      input: entry("unlike-t2p", "format-converter", {
        description:
          "Unlike tools that convert PDF to text, this tool converts text to PDF.",
      }),
      expected: [textToPdf],
    },
    {
      id: "unlike-p2t",
      input: entry("unlike-p2t", "format-converter", {
        description:
          "Unlike tools that convert text to PDF, this tool converts PDF to text.",
      }),
      expected: [pdfToText],
    },
  ];

  for (const item of cases) {
    const snapshot = structuredClone(item.input);
    const once = inferFields(item.input);
    const twice = inferFields(once);
    assert.deepEqual(item.input, snapshot, `${item.id}: input mutated`);
    assert.deepEqual(twice, once, `${item.id}: inferFields must be idempotent`);
    if (item.expected === undefined) {
      assert.equal(once.tasks, undefined, `${item.id}: expected abstention`);
    } else {
      assert.deepEqual(
        once.tasks,
        { value: item.expected, origin: "worked-out" },
        `${item.id}: unexpected inferred tasks`,
      );
    }
  }
});

test("reviewInferenceTaskDirection separates abstention, reversed, other, and source-stated outcomes", () => {
  const report = reviewInferenceTaskDirection([
    {
      pairId: "sentence-negation-after",
      left: {
        entry: entry("sna-l", "format-converter", {
          description: "Convert text to PDF. Do not convert PDF to text.",
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("sna-r", "format-converter", {
          description: "Convert PDF to text. Do not convert text to PDF.",
        }),
        expected: pdfToText,
      },
    },
    {
      pairId: "sentence-negation-before",
      left: {
        entry: entry("snb-l", "doc-converter", {
          description:
            "Do not convert HTML to Markdown. Convert Markdown to HTML.",
        }),
        expected: markdownToHtml,
      },
      right: {
        entry: entry("snb-r", "doc-converter", {
          description:
            "Do not convert Markdown to HTML. Convert HTML to Markdown.",
        }),
        expected: htmlToMarkdown,
      },
    },
    {
      pairId: "but-negation-after",
      left: {
        entry: entry("bna-l", "data-converter", {
          description: "Convert CSV to JSON, but do not convert JSON to CSV.",
        }),
        expected: csvToJson,
      },
      right: {
        entry: entry("bna-r", "data-converter", {
          description: "Convert JSON to CSV, but do not convert CSV to JSON.",
        }),
        expected: jsonToCsv,
      },
    },
    {
      pairId: "but-negation-before",
      left: {
        entry: entry("bnb-l", "format-converter", {
          description: "Do not convert PDF to text, but convert text to PDF.",
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("bnb-r", "format-converter", {
          description: "Do not convert text to PDF, but convert PDF to text.",
        }),
        expected: pdfToText,
      },
    },
    {
      pairId: "unlike-comparison",
      left: {
        entry: entry("uc-l", "doc-converter", {
          description:
            "Unlike tools that convert HTML to Markdown, this tool converts Markdown to HTML.",
        }),
        expected: markdownToHtml,
      },
      right: {
        entry: entry("uc-r", "doc-converter", {
          description:
            "Unlike tools that convert Markdown to HTML, this tool converts HTML to Markdown.",
        }),
        expected: htmlToMarkdown,
      },
    },
    {
      pairId: "stated-overrides-negation",
      left: {
        entry: entry("son-l", "convertPdfToText", {
          description: "Convert PDF to text. Do not convert text to PDF.",
          tasks: stated([textToPdf]),
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("son-r", "format-converter", {
          description: "Convert PDF to text. Do not convert text to PDF.",
        }),
        expected: pdfToText,
      },
    },
    {
      pairId: "reversed-name-collapse",
      left: {
        entry: entry("rnc-l", "convertPdfToText", {
          description: "Do not convert text to PDF.",
        }),
        expected: textToPdf,
      },
      right: {
        entry: entry("rnc-r", "convertPdfToText", {
          description: "Do not convert text to PDF.",
        }),
        expected: pdfToText,
      },
    },
    {
      pairId: "passive-negative-only",
      left: {
        entry: entry("pno-l", "data-converter", {
          description: "Convert JSON to CSV is not supported.",
        }),
        expected: csvToJson,
      },
      right: {
        entry: entry("pno-r", "data-converter", {
          description: "Convert CSV to JSON is not supported.",
        }),
        expected: jsonToCsv,
      },
    },
  ]);

  assert.equal(report.basis, "caller-supplied-pairs-and-labels-only");
  assert.deepEqual(report.totals, {
    correct: 10,
    reversed: 1,
    other: 2,
    abstention: 2,
    sourceStated: 1,
    missingLabel: 0,
  });
  assert.equal(report.pairs.total, 8);
  assert.equal(report.pairs.comparable, 7);
  assert.equal(report.pairs.collapsed, 1);
  assert.equal(report.pairs.samePredictionRate, 1 / 7);
  assert.deepEqual(report.pairs.collapsedPairIds, ["reversed-name-collapse"]);

  const byId = new Map(report.outcomes.map((row) => [row.id, row]));
  assert.equal(byId.get("bnb-l").status, "abstention");
  assert.equal(byId.get("bnb-r").status, "abstention");
  assert.equal(byId.get("son-l").status, "source-stated");
  assert.equal(byId.get("rnc-l").status, "reversed");
  assert.equal(byId.get("rnc-r").status, "correct");
  assert.equal(byId.get("pno-l").status, "other");
  assert.equal(byId.get("pno-r").status, "other");
});

test("measureInferenceNegationPairs reports paired conversion denials and stated preservation", () => {
  const report = measureInferenceNegationPairs([
    {
      id: "deny-pdf-to-text",
      neutral: entry("deny-pdf-to-text", "convertPdfToText", {
        description: "Format converter.",
      }),
      denying: entry("deny-pdf-to-text", "convertPdfToText", {
        description: "Do not convert PDF to text.",
      }),
      deniedTask: pdfToText,
    },
    {
      id: "deny-text-to-pdf",
      neutral: entry("deny-text-to-pdf", "convertTextToPdf", {
        description: "Format converter.",
      }),
      denying: entry("deny-text-to-pdf", "convertTextToPdf", {
        description: "Never convert text to PDF.",
      }),
      deniedTask: textToPdf,
    },
    {
      id: "deny-csv-contraction",
      neutral: entry("deny-csv-contraction", "convertCsvToJson", {
        description: "Data converter.",
      }),
      denying: entry("deny-csv-contraction", "convertCsvToJson", {
        description: "You shouldn't convert the CSV to JSON.",
      }),
      deniedTask: csvToJson,
    },
    {
      id: "deny-reverse-keeps-named-task",
      neutral: entry("deny-reverse-keeps-named-task", "convertTextToPdf", {
        description: "Format converter.",
      }),
      denying: entry("deny-reverse-keeps-named-task", "convertTextToPdf", {
        description: "Do not convert PDF to text.",
      }),
      deniedTask: textToPdf,
    },
    {
      id: "deny-with-affirmed-reverse",
      neutral: entry("deny-with-affirmed-reverse", "convertPdfToText", {
        description: "Format converter.",
      }),
      denying: entry("deny-with-affirmed-reverse", "convertPdfToText", {
        description: "Do not convert PDF to text. Convert text to PDF.",
      }),
      deniedTask: pdfToText,
    },
    {
      id: "generic-name-no-initial-guess",
      neutral: entry("generic-name-no-initial-guess", "format-converter", {
        description: "Format converter.",
      }),
      denying: entry("generic-name-no-initial-guess", "format-converter", {
        description: "Do not convert PDF to text.",
      }),
      deniedTask: pdfToText,
    },
    {
      id: "stated-conversion-preserved",
      neutral: entry("stated-conversion-preserved", "convertTextToPdf", {
        description: "Format converter.",
        tasks: stated([textToPdf]),
      }),
      denying: entry("stated-conversion-preserved", "convertTextToPdf", {
        description: "Never convert text to PDF.",
        tasks: stated([textToPdf]),
      }),
      deniedTask: textToPdf,
    },
  ]);

  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(report.counts, {
    pairs: 7,
    eligiblePairs: 6,
    correctAbstentions: 4,
    remainingIncorrectGuesses: 1,
    unrelatedTaskLosses: 0,
    noInitialGuess: 1,
    statedExcluded: 1,
    statedPreserved: 1,
  });

  const byId = new Map(report.pairs.map((row) => [row.id, row]));
  assert.equal(
    byId.get("deny-reverse-keeps-named-task").denialTargetPresent,
    true,
  );
  assert.deepEqual(
    byId.get("deny-with-affirmed-reverse").denialUnrelatedTasks,
    [textToPdf],
  );
  assert.equal(
    byId.get("generic-name-no-initial-guess").outcome,
    "no-initial-guess",
  );
  assert.equal(
    byId.get("stated-conversion-preserved").outcome,
    "excluded-stated",
  );
  assert.equal(byId.get("stated-conversion-preserved").statedPreserved, true);
});

test("flags unsupported directions inferred solely from negative clauses against labelled pairs", () => {
  const examples = [
    {
      id: "neg-only-text-pdf-neutral",
      entry: entry("neg-only-text-pdf-neutral", "format-converter", {
        description: "Do not convert PDF to text.",
      }),
      deniedDirection: pdfToText,
      supportedDirection: textToPdf,
    },
    {
      id: "neg-only-md-html-neutral",
      entry: entry("neg-only-md-html-neutral", "doc-converter", {
        description: "Never convert Markdown to HTML.",
      }),
      deniedDirection: markdownToHtml,
      supportedDirection: htmlToMarkdown,
    },
    {
      id: "neg-only-pdf-text-named-denied",
      entry: entry("neg-only-pdf-text-named-denied", "convertPdfToText", {
        description: "Do not convert PDF to text.",
      }),
      deniedDirection: pdfToText,
      supportedDirection: textToPdf,
    },
    {
      id: "neg-only-pdf-text-passive",
      entry: entry("neg-only-pdf-text-passive", "format-converter", {
        description: "Convert PDF to text is not supported.",
      }),
      deniedDirection: pdfToText,
      supportedDirection: textToPdf,
    },
    {
      id: "neg-only-json-csv-passive",
      entry: entry("neg-only-json-csv-passive", "data-converter", {
        description: "Convert JSON to CSV is not supported.",
      }),
      deniedDirection: jsonToCsv,
      supportedDirection: csvToJson,
    },
  ];

  const report = reportNegativeClauseOnlyInference(examples);
  assert.equal(report.total, 5);
  assert.equal(report.abstentions, 3);
  assert.deepEqual(report.flaggedIds, [
    "neg-only-pdf-text-passive",
    "neg-only-json-csv-passive",
  ]);

  const byId = new Map(report.rows.map((row) => [row.id, row]));
  assert.equal(
    byId.get("neg-only-text-pdf-neutral").inferredFromNegativeClause,
    false,
  );
  assert.equal(
    byId.get("neg-only-md-html-neutral").inferredFromNegativeClause,
    false,
  );
  assert.equal(
    byId.get("neg-only-pdf-text-named-denied").inferredFromNegativeClause,
    false,
  );
  assert.deepEqual(byId.get("neg-only-pdf-text-passive").inferred, [
    task("convert", "PDF to text is not supported"),
  ]);
  assert.equal(
    byId.get("neg-only-pdf-text-passive").inferredOrigin,
    "worked-out",
  );
  assert.deepEqual(byId.get("neg-only-json-csv-passive").inferred, [
    task("convert", "JSON to CSV is not supported"),
  ]);
  assert.equal(
    byId.get("neg-only-json-csv-passive").inferredOrigin,
    "worked-out",
  );
});

test("source-stated conversion tasks retain provenance under conflicting negative clauses", () => {
  const left = entry("stated-left", "convertPdfToText", {
    description: "Convert PDF to text. Do not convert text to PDF.",
    tasks: stated([textToPdf]),
  });
  const right = entry("stated-right", "convertTextToPdf", {
    description: "Do not convert PDF to text. Convert text to PDF.",
    tasks: stated([pdfToText]),
  });

  const leftSnapshot = structuredClone(left);
  const rightSnapshot = structuredClone(right);
  const inferredLeft = inferFields(left);
  const inferredRight = inferFields(right);

  assert.deepEqual(left, leftSnapshot);
  assert.deepEqual(right, rightSnapshot);
  assert.deepEqual(inferredLeft.tasks, {
    value: [textToPdf],
    origin: "stated",
  });
  assert.deepEqual(inferredRight.tasks, {
    value: [pdfToText],
    origin: "stated",
  });

  const review = reviewInferenceTaskDirection([
    {
      pairId: "both-stated",
      left: { entry: left, expected: textToPdf },
      right: { entry: right, expected: pdfToText },
    },
  ]);
  assert.equal(review.totals.sourceStated, 2);
  assert.equal(review.totals.correct, 0);
  assert.equal(review.totals.reversed, 0);
  assert.equal(review.totals.abstention, 0);
  assert.equal(review.pairs.comparable, 0);
  assert.equal(review.pairs.samePredictionRate, null);
});
