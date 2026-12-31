import assert from "node:assert/strict";
import test from "node:test";
import { measureFormatConversionPairs } from "../packages/core/src/inference-format-conversion-pairs.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const entry = (id, description, tasks) => ({
  id,
  name: "format-converter",
  ...(description === undefined ? {} : { description }),
  kind: { value: "tool", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});
const pair = (id, firstDescription, secondDescription, expected, reversed) => ({
  id,
  ...(expected ? { expected, reversed } : {}),
  first: entry(id, firstDescription),
  second: entry(id, secondDescription),
});

const pdfToText = task("convert", "PDF to text");
const textToPdf = task("convert", "text to PDF");

test("reports conversion direction fixtures and keeps unlabelled examples separate", () => {
  const symmetric = pair(
    "symmetric-converter",
    "Convert PDF to text. Convert text to PDF.",
    "Convert text to PDF. Convert PDF to text.",
    pdfToText,
    textToPdf,
  );
  const statedPair = pair(
    "stated-separate",
    "Convert PDF to text.",
    "Convert PDF to text.",
    pdfToText,
    textToPdf,
  );
  statedPair.first.tasks = stated([pdfToText]);
  statedPair.second.tasks = stated([textToPdf]);
  const snapshot = structuredClone(statedPair);

  const report = measureFormatConversionPairs([
    pair(
      "reversed-descriptions",
      "Convert PDF to text.",
      "Convert text to PDF.",
      pdfToText,
      textToPdf,
    ),
    symmetric,
    pair(
      "same-forward-guess",
      "Convert PDF to text.",
      "Convert PDF to text.",
      pdfToText,
      textToPdf,
    ),
    pair(
      "same-reverse-guess",
      "Convert text to PDF.",
      "Convert text to PDF.",
      pdfToText,
      textToPdf,
    ),
    pair(
      "repeated-format-names",
      "Convert PDF to PDF.",
      "Convert PDF to text.",
      pdfToText,
      textToPdf,
    ),
    pair(
      "missing-description",
      undefined,
      "Convert text to PDF.",
      pdfToText,
      textToPdf,
    ),
    pair(
      "neither-direction",
      "Supports PDF and text conversion.",
      "Handles many document formats.",
      pdfToText,
      textToPdf,
    ),
    pair(
      "ambiguous-without-label",
      "Supports PDF and text conversion.",
      "Handles many document formats.",
    ),
    statedPair,
  ]);

  assert.equal(report.validationBasis, "supplied-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(report.counts, {
    pairs: 9,
    eligiblePairs: 7,
    bothDirections: 2,
    neitherDirection: 1,
    sameOneWayTask: 2,
    differentOneWayTasks: 0,
    mixed: 2,
    unlabelled: 1,
    statedExcluded: 1,
    statedPreserved: 1,
  });
  assert.deepEqual(report.bothDirectionsPairIds, [
    "reversed-descriptions",
    "symmetric-converter",
  ]);
  assert.deepEqual(report.neitherDirectionPairIds, ["neither-direction"]);
  assert.deepEqual(report.sameOneWayTaskPairIds, [
    "same-forward-guess",
    "same-reverse-guess",
  ]);
  assert.equal(
    report.pairs.find(({ id }) => id === "repeated-format-names").outcome,
    "mixed",
  );
  assert.equal(
    report.pairs.find(({ id }) => id === "ambiguous-without-label").outcome,
    "unlabelled",
  );
  assert.equal(
    report.pairs.find(({ id }) => id === "stated-separate").outcome,
    "excluded-stated",
  );
  assert.deepEqual(statedPair, snapshot);
});

test("validates labels and pair identities", () => {
  const valid = pair(
    "valid",
    "Convert PDF to text.",
    "Convert text to PDF.",
    pdfToText,
    textToPdf,
  );
  assert.throws(
    () => measureFormatConversionPairs([valid, valid]),
    /duplicate pair id/u,
  );
  assert.throws(
    () => measureFormatConversionPairs([{ ...valid, reversed: undefined }]),
    /supplied together/u,
  );
  assert.throws(
    () =>
      measureFormatConversionPairs([
        { ...valid, second: entry("other", "Convert PDF to text.") },
      ]),
    /entry id mismatch/u,
  );
  assert.throws(
    () =>
      measureFormatConversionPairs([
        { ...valid, reversed: task("CONVERT", "pdf to text") },
      ]),
    /must differ/u,
  );
});
