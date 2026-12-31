import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { measureInferenceTruncationStability } from "../packages/core/src/inference-truncation-stability.ts";

const entry = (id, description, overrides = {}) => ({
  id,
  name: "Document helper",
  kind: { value: "skill", origin: "stated" },
  description,
  sources: { value: ["synthetic"], origin: "stated" },
  sourceTags: ["documents", "conversion"],
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const task = (verb, object) => ({ verb, object });
const label = (overrides = {}) => overrides;

test("reports gained, lost, changed and unchanged abstaining fields separately", () => {
  const report = measureInferenceTruncationStability([
    {
      id: "gain",
      full: entry("gain", "A useful document helper.", { sourceTags: [] }),
      abbreviated: entry("gain", "Converts a PDF to text.", { sourceTags: [] }),
    },
    {
      id: "loss",
      full: entry(
        "loss",
        "Converts a PDF to text. Use this skill when extracting searchable text.",
      ),
      abbreviated: entry("loss", "A useful document helper."),
    },
    {
      id: "change",
      full: entry("change", "Converts a PDF to text.", { sourceTags: [] }),
      abbreviated: entry("change", "Audits vulnerabilities in packages.", {
        sourceTags: [],
      }),
    },
    {
      id: "abstain",
      full: entry("abstain", "A useful helper.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      abbreviated: entry("abstain", "A useful", {
        name: "Helper listing",
        sourceTags: [],
      }),
    },
  ]);

  assert.equal(report.pairs, 4);
  assert.deepEqual(report.fields.tasks.gained.ids, ["gain"]);
  assert.deepEqual(report.fields.tasks.lost.ids, ["loss"]);
  assert.deepEqual(report.fields.tasks.changed.ids, ["change"]);
  assert.deepEqual(report.fields.tasks.unchangedAbstentions.ids, ["abstain"]);
  assert.deepEqual(report.fields.useCases.lost.ids, ["loss"]);
  assert.equal(report.validationBasis, "supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
});

test("treats inferred other categories as abstentions in transitions", () => {
  const report = measureInferenceTruncationStability([
    {
      id: "category-lost",
      full: entry("category-lost", "Converts a PDF to text.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      abbreviated: entry("category-lost", "A useful", {
        name: "Helper listing",
        sourceTags: [],
      }),
    },
    {
      id: "category-abstention",
      full: entry("category-abstention", "A useful helper.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      abbreviated: entry("category-abstention", "A useful", {
        name: "Helper listing",
        sourceTags: [],
      }),
    },
  ]);

  assert.deepEqual(report.fields.category.lost.ids, ["category-lost"]);
  assert.deepEqual(report.fields.category.unchangedAbstentions.ids, [
    "category-abstention",
  ]);
  assert.deepEqual(
    report.pairDetails.map(({ fields }) => fields.category.transition),
    ["lost", "unchanged-abstention"],
  );
});

test("scores inferred other as empty unless the expected category is other", () => {
  const report = measureInferenceTruncationStability([
    {
      id: "other-to-correct",
      full: entry("other-to-correct", "A useful helper.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      abbreviated: entry("other-to-correct", "Converts a PDF to text.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      expected: { category: "documents-and-files" },
    },
    {
      id: "expected-other",
      full: entry("expected-other", "A useful helper.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      abbreviated: entry("expected-other", "A useful helper.", {
        name: "Helper listing",
        sourceTags: [],
      }),
      expected: { category: "other" },
    },
  ]);

  assert.deepEqual(report.pairDetails[0].fields.category.labelled, {
    full: "empty",
    abbreviated: "correct",
  });
  assert.deepEqual(report.fields.category.accuracy.mistakesCorrected, []);
  assert.deepEqual(report.pairDetails[1].fields.category.labelled, {
    full: "correct",
    abbreviated: "correct",
  });
});

test("hand labels count correct answers lost and mistakes corrected, excluding unlabelled pairs", () => {
  const report = measureInferenceTruncationStability([
    {
      id: "correct-lost",
      full: entry("correct-lost", "Converts a PDF to text.", {
        sourceTags: [],
      }),
      abbreviated: entry("correct-lost", "A useful document helper.", {
        sourceTags: [],
      }),
      expected: label({
        category: "documents-and-files",
        tasks: [task("convert", "a PDF to text")],
      }),
    },
    {
      id: "mistake-corrected",
      full: entry("mistake-corrected", "Checks a server deployment.", {
        sourceTags: [],
      }),
      abbreviated: entry("mistake-corrected", "Converts a PDF to text.", {
        sourceTags: [],
      }),
      expected: label({
        category: "documents-and-files",
        tasks: [task("convert", "a PDF to text")],
      }),
    },
    {
      id: "unlabelled",
      full: entry("unlabelled", "Converts a PDF to text.", { sourceTags: [] }),
      abbreviated: entry("unlabelled", "A useful document helper.", {
        sourceTags: [],
      }),
    },
  ]);

  assert.equal(report.fields.tasks.accuracy.labelled, 2);
  assert.equal(report.fields.tasks.accuracy.fullCorrect, 1);
  assert.equal(report.fields.tasks.accuracy.abbreviatedCorrect, 1);
  assert.deepEqual(report.fields.tasks.accuracy.correctAnswersLost, [
    "correct-lost",
  ]);
  assert.deepEqual(report.fields.tasks.accuracy.mistakesCorrected, [
    "mistake-corrected",
  ]);
  assert.equal(report.fields.category.accuracy.labelled, 2);
  assert.deepEqual(report.fields.category.accuracy.correctAnswersLost, []);
  assert.equal(report.fields.useCases.accuracy.labelled, 0);
  assert.equal(report.fields.useCases.accuracy.fullCorrect, 0);
});

test("cuts before a task object and in partial sentences preserve tags and stated fields", () => {
  const stated = { value: "security", origin: "stated" };
  const full = entry(
    "stated",
    "Audits dependencies for vulnerabilities. Use this skill when reviewing package security.",
    { category: stated },
  );
  const abbreviated = entry("stated", "Audits dependencies for", {
    category: structuredClone(stated),
  });
  const taggedFull = entry("tagged", "A helper for repository work.");
  const taggedShort = entry("tagged", "A helper for", {
    sourceTags: [...taggedFull.sourceTags],
  });

  const report = measureInferenceTruncationStability([
    {
      id: "stated",
      full,
      abbreviated,
      expected: label({ category: "security" }),
    },
    { id: "tagged", full: taggedFull, abbreviated: taggedShort },
  ]);

  assert.deepEqual(report.pairDetails[0].fields.category.statedPreserved, true);
  assert.deepEqual(report.pairDetails[0].fields.category.fullValue, "security");
  assert.deepEqual(
    report.pairDetails[0].fields.category.abbreviatedValue,
    "security",
  );
  assert.deepEqual(
    report.pairDetails[1].fields.tasks.transition,
    "unchanged-abstention",
  );
  assert.deepEqual(report.pairDetails[1].sourceTagsPreserved, true);
});

test("reports when inference drops source tags from either paired output", () => {
  const full = entry("tags", "Full description.");
  const abbreviated = entry("tags", "Short description.", {
    sourceTags: [...full.sourceTags],
  });

  for (const changedDescription of [
    full.description,
    abbreviated.description,
  ]) {
    const report = measureInferenceTruncationStability(
      [{ id: "tags", full, abbreviated }],
      (input) => {
        const inferred = inferFields(input);
        if (input.description === changedDescription) {
          return { ...inferred, sourceTags: [] };
        }
        return inferred;
      },
    );

    assert.equal(report.pairDetails[0].sourceTagsPreserved, false);
  }
});

test("rejects pairs that change names or non-description fields and duplicate IDs", () => {
  const full = entry("same", "Converts a PDF to text.");
  assert.throws(
    () =>
      measureInferenceTruncationStability([
        {
          id: "same",
          full,
          abbreviated: entry("same", "Converts a PDF", { name: "Other" }),
        },
      ]),
    /name mismatch/,
  );
  assert.throws(
    () =>
      measureInferenceTruncationStability([
        {
          id: "same",
          full,
          abbreviated: entry("same", "Converts a PDF", {
            sourceTags: ["other"],
          }),
        },
      ]),
    /non-description fields/,
  );
  assert.throws(
    () =>
      measureInferenceTruncationStability([
        { id: "same", full, abbreviated: entry("same", "Converts a PDF") },
        { id: "same", full, abbreviated: entry("same", "Converts a PDF") },
      ]),
    /duplicate pair id/,
  );
});
