import assert from "node:assert/strict";
import test from "node:test";
import { measurePassiveTaskDirection } from "../packages/core/src/inference-passive-task-direction.ts";

const entry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: { value: "skill", origin: "stated" },
  ...(tasks ? { tasks } : {}),
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});
const stated = (value) => ({ value, origin: "stated" });
const task = (verb, object) => ({ verb, object });

const pdfToText = task("convert", "PDF to text");
const textToPdf = task("convert", "text to PDF");

test("measures active and passive PDF/text conversion direction pairs without rule changes", () => {
  const report = measurePassiveTaskDirection([
    {
      id: "pdf-passive-missing",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "pdf-passive-missing",
        "doc-converter",
        "Convert PDF to text.",
      ),
      passive: entry(
        "pdf-passive-missing",
        "doc-converter",
        "PDF is converted to text.",
      ),
    },
    {
      id: "pdf-passive-reversed",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "pdf-passive-reversed",
        "doc-converter",
        "Convert PDF to text.",
      ),
      passive: entry(
        "pdf-passive-reversed",
        "doc-converter",
        "Convert text to PDF.",
      ),
    },
    {
      id: "text-to-pdf-both-directions",
      expected: textToPdf,
      reversed: pdfToText,
      active: entry(
        "text-to-pdf-both-directions",
        "doc-converter",
        "Convert text to PDF.",
      ),
      passive: entry(
        "text-to-pdf-both-directions",
        "doc-converter",
        "Convert PDF to text. Convert text to PDF.",
      ),
    },
    {
      id: "ambiguous-no-task",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "ambiguous-no-task",
        "doc-converter",
        "Handles PDF and text conversions.",
      ),
      passive: entry(
        "ambiguous-no-task",
        "doc-converter",
        "PDF and text conversions are handled.",
      ),
    },
    {
      id: "both-reversed-wrong-agreement",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "both-reversed-wrong-agreement",
        "doc-converter",
        "Convert text to PDF.",
      ),
      passive: entry(
        "both-reversed-wrong-agreement",
        "doc-converter",
        "Convert text to PDF.",
      ),
    },
    {
      id: "missing-passive-partner",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "missing-passive-partner",
        "doc-converter",
        "Convert PDF to text.",
      ),
    },
    {
      id: "stated-tasks-separate",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry(
        "stated-tasks-separate",
        "doc-converter",
        "Convert PDF to text.",
        stated([pdfToText]),
      ),
      passive: entry(
        "stated-tasks-separate",
        "doc-converter",
        "PDF is converted to text.",
        stated([pdfToText]),
      ),
    },
  ]);

  assert.equal(report.validationBasis, "supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(report.counts, {
    pairs: 7,
    eligiblePairs: 5,
    preserved: 0,
    failingPairs: 5,
    wrongAgreements: 2,
    passiveReversed: 1,
    passiveMissing: 1,
    passiveOther: 1,
    otherFailures: 2,
    missingPartner: 1,
    statedExcluded: 1,
    statedPreserved: 1,
  });
  assert.deepEqual(report.active, {
    correct: 4,
    reversed: 1,
    missing: 1,
    other: 0,
    stated: 1,
    missingPartner: 0,
  });
  assert.deepEqual(report.passive, {
    correct: 0,
    reversed: 2,
    missing: 2,
    other: 1,
    stated: 1,
    missingPartner: 1,
  });
  assert.deepEqual(report.failingPairIds, [
    "pdf-passive-missing",
    "pdf-passive-reversed",
    "text-to-pdf-both-directions",
    "ambiguous-no-task",
    "both-reversed-wrong-agreement",
  ]);
  assert.deepEqual(report.wrongAgreementPairIds, [
    "ambiguous-no-task",
    "both-reversed-wrong-agreement",
  ]);
  assert.deepEqual(report.missingPartnerPairIds, ["missing-passive-partner"]);
  assert.deepEqual(report.statedPairIds, ["stated-tasks-separate"]);

  const bothDirections = report.pairs.find(
    ({ id }) => id === "text-to-pdf-both-directions",
  );
  assert.equal(bothDirections.outcome, "passive-other");
  assert.equal(bothDirections.passive.hasExpected, true);
  assert.equal(bothDirections.passive.hasReversed, true);
  assert.equal(bothDirections.passive.bothDirections, true);

  const missingPartner = report.pairs.find(
    ({ id }) => id === "missing-passive-partner",
  );
  assert.equal(missingPartner.outcome, "missing-partner");
  assert.equal(missingPartner.missingPartner, "passive");
  assert.equal(missingPartner.active.outcome, "correct");
  assert.equal(missingPartner.passive.outcome, "missing-partner");

  const statedPair = report.pairs.find(
    ({ id }) => id === "stated-tasks-separate",
  );
  assert.equal(statedPair.outcome, "excluded-stated");
  assert.equal(statedPair.statedPreserved, true);
  assert.deepEqual(statedPair.active.tasks, [pdfToText]);
  assert.deepEqual(statedPair.passive.tasks, [pdfToText]);
});

test("counts a pair as preserved only when both sides infer strictly the expected task", () => {
  const report = measurePassiveTaskDirection([
    {
      id: "both-correct",
      expected: pdfToText,
      reversed: textToPdf,
      active: entry("both-correct", "doc-converter", "Convert PDF to text."),
      passive: entry("both-correct", "doc-converter", "Convert pdf to text."),
    },
  ]);

  assert.equal(report.counts.preserved, 1);
  assert.equal(report.counts.failingPairs, 0);
  assert.equal(report.counts.wrongAgreements, 0);
  assert.deepEqual(report.failingPairIds, []);
  assert.equal(report.pairs[0].directionPreserved, true);
  assert.equal(report.pairs[0].bothCorrect, true);
  assert.equal(report.pairs[0].wrongAgreement, false);
});

test("handles missing active partner and does not mutate caller entries", () => {
  const active = entry(
    "one-stated",
    "doc-converter",
    "Convert PDF to text.",
    stated([pdfToText]),
  );
  const snapshot = structuredClone(active);

  const report = measurePassiveTaskDirection([
    {
      id: "missing-active",
      expected: pdfToText,
      reversed: textToPdf,
      passive: entry(
        "missing-active",
        "doc-converter",
        "PDF is converted to text.",
      ),
    },
    {
      id: "one-stated",
      expected: pdfToText,
      reversed: textToPdf,
      active,
      passive: entry("one-stated", "doc-converter", "Convert text to PDF."),
    },
  ]);

  assert.equal(report.pairs[0].missingPartner, "active");
  assert.equal(report.pairs[0].outcome, "missing-partner");
  assert.equal(report.pairs[1].outcome, "excluded-stated");
  assert.equal(report.pairs[1].statedPreserved, true);
  assert.equal(report.pairs[1].passive.outcome, "reversed");
  assert.deepEqual(active, snapshot);
});

test("rejects duplicate pair ids, missing labels, and identical expected/reversed tasks", () => {
  const valid = {
    id: "valid",
    expected: pdfToText,
    reversed: textToPdf,
    active: entry("valid", "doc-converter", "Convert PDF to text."),
  };

  assert.throws(
    () => measurePassiveTaskDirection([valid, valid]),
    /duplicate pair id/u,
  );
  assert.throws(
    () =>
      measurePassiveTaskDirection([
        {
          ...valid,
          id: "same-labels",
          reversed: task("CONVERT", "pdf to text"),
        },
      ]),
    /must differ/u,
  );
  assert.throws(
    () =>
      measurePassiveTaskDirection([
        {
          ...valid,
          id: "empty-expected",
          expected: task("convert", "  "),
        },
      ]),
    /expected must have a verb and object/u,
  );
});
