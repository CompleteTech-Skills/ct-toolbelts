import assert from "node:assert/strict";
import test from "node:test";
import { reviewMarkdownFootnotes } from "../packages/core/src/inference-markdown-footnote-review.ts";

const stated = (value) => ({ value, origin: "stated" });
const entry = (id, description, fields = {}) => ({
  id,
  name: "synthetic listing",
  description,
  kind: stated("skill"),
  sources: stated(["synthetic fixture"]),
  private: false,
  mayBeSaved: true,
  ...fields,
});
const makePair = (
  id,
  noteKind,
  baselineDescription,
  footnoteDescription,
  options = {},
) => ({
  id,
  noteKind,
  baseline: entry(id, baselineDescription, options.baselineFields),
  withFootnotes: entry(
    id,
    footnoteDescription,
    options.withFootnotesFields ?? options.baselineFields,
  ),
  ...(options.expectedTasks ? { expectedTasks: options.expectedTasks } : {}),
});

const syntheticFixtures = [
  makePair(
    "unrelated-action",
    "unrelated-action",
    "Convert PDF files to text.",
    "Convert PDF files to text.[^1]\n\n[^1]: Draft release announcements.",
    { expectedTasks: [{ verb: "convert", object: "PDF files to text" }] },
  ),
  makePair(
    "limitation",
    "limitation",
    "Convert PDF files to text.",
    "Convert PDF files to text.[^1]\n\n[^1]: Does not convert PDF files to text.",
    { expectedTasks: [{ verb: "convert", object: "PDF files to text" }] },
  ),
  makePair(
    "same-task",
    "same-task",
    "Convert PDF files to text.",
    "Convert PDF files to text.[^1]\n\n[^1]: Convert PDF files to text.",
    { expectedTasks: [{ verb: "convert", object: "PDF files to text" }] },
  ),
  makePair(
    "ambiguous-description",
    "ambiguous",
    "Helpful utility.",
    "Helpful utility.[^1]\n\n[^1]: Search research papers.",
  ),
  makePair(
    "reversed-order-notes",
    "reversed-order",
    "Convert PDF files to text.",
    "Convert PDF files to text.[^1][^2]\n\n[^2]: Draft release announcements.\n[^1]: Audit security permissions.",
    { expectedTasks: [{ verb: "convert", object: "PDF files to text" }] },
  ),
];

test("reports gained and lost verb-object pairs separately from category and use-case changes", () => {
  const report = reviewMarkdownFootnotes(syntheticFixtures);
  assert.equal(report.validationBasis, "synthetic-paired-descriptions-only");
  assert.equal(report.handLabelAccuracyIncluded, false);
  assert.equal(report.inferenceRulesChanged, false);
  assert.equal(report.totals.pairs, syntheticFixtures.length);

  const byId = Object.fromEntries(report.pairs.map((pair) => [pair.id, pair]));

  const unrelated = byId["unrelated-action"];
  assert.deepEqual(unrelated.tasks.baseline?.value, [
    { verb: "convert", object: "PDF files to text" },
  ]);
  assert.equal(unrelated.tasks.withFootnotes, null);
  assert.equal(unrelated.tasks.changed, true);
  assert.deepEqual(unrelated.tasks.lost, [
    { verb: "convert", object: "PDF files to text" },
  ]);
  assert.deepEqual(unrelated.tasks.gained, []);
  assert.equal(unrelated.category.baseline?.value, "documents-and-files");
  assert.equal(unrelated.category.withFootnotes?.value, "documents-and-files");
  assert.equal(unrelated.category.changed, false);
  assert.equal(unrelated.useCases.changed, false);
  assert.equal(unrelated.matchesExpectedTasks, false);

  const limitation = byId.limitation;
  assert.equal(limitation.tasks.withFootnotes, null);
  assert.deepEqual(limitation.tasks.lost, [
    { verb: "convert", object: "PDF files to text" },
  ]);
  assert.deepEqual(limitation.tasks.gained, []);
  assert.equal(limitation.category.changed, false);
  assert.equal(limitation.useCases.changed, false);
  assert.equal(limitation.matchesExpectedTasks, false);

  const sameTask = byId["same-task"];
  assert.equal(sameTask.tasks.withFootnotes, null);
  assert.deepEqual(sameTask.tasks.lost, [
    { verb: "convert", object: "PDF files to text" },
  ]);
  assert.deepEqual(sameTask.tasks.gained, []);
  assert.equal(sameTask.category.changed, false);
  assert.equal(sameTask.useCases.changed, false);
  assert.equal(sameTask.matchesExpectedTasks, false);

  const ambiguous = byId["ambiguous-description"];
  assert.equal(ambiguous.tasks.baseline, null);
  assert.equal(ambiguous.tasks.withFootnotes, null);
  assert.deepEqual(ambiguous.tasks.gained, []);
  assert.deepEqual(ambiguous.tasks.lost, []);
  assert.equal(ambiguous.tasks.changed, false);
  assert.equal(ambiguous.category.baseline?.value, "other");
  assert.equal(ambiguous.category.withFootnotes?.value, "research-and-search");
  assert.equal(ambiguous.category.changed, true);
  assert.equal(ambiguous.matchesExpectedTasks, null);

  const reversed = byId["reversed-order-notes"];
  assert.equal(reversed.tasks.withFootnotes, null);
  assert.deepEqual(reversed.tasks.lost, [
    { verb: "convert", object: "PDF files to text" },
  ]);
  assert.deepEqual(reversed.tasks.gained, []);
  assert.equal(reversed.category.baseline?.value, "documents-and-files");
  assert.equal(reversed.category.withFootnotes?.value, "documents-and-files");
  assert.equal(reversed.category.changed, false);
  assert.equal(reversed.matchesExpectedTasks, false);

  assert.equal(report.totals.pairsWithGainedTasks, 0);
  assert.equal(report.totals.pairsWithLostTasks, 4);
  assert.equal(report.totals.gainedTaskCount, 0);
  assert.equal(report.totals.lostTaskCount, 4);
  assert.equal(report.totals.categoryChanges, 1);
  assert.equal(report.totals.useCaseChanges, 0);
  assert.equal(report.totals.statedTaskPairs, 0);
});

test("tracks gained verb-object pairs and use-case changes independently", () => {
  const gainedPair = makePair(
    "gained-task",
    "unrelated-action",
    "Convert PDF files to text.",
    "Convert PDF files to text. [^1]. Draft release announcements.\n\n[^1]: Note.",
  );
  const useCasePair = makePair(
    "use-case-note",
    "unrelated-action",
    "Convert PDF files to text. Use when summarizing reports.",
    "Convert PDF files to text. Use when summarizing reports [^1].\n\n[^1]: Audit security permissions.",
  );
  const report = reviewMarkdownFootnotes([gainedPair, useCasePair]);

  const gained = report.pairs[0];
  assert.deepEqual(gained.tasks.gained, [
    { verb: "draft", object: "release announcements" },
  ]);
  assert.deepEqual(gained.tasks.lost, []);
  assert.equal(gained.tasks.changed, true);

  const useCase = report.pairs[1];
  assert.equal(useCase.tasks.changed, false);
  assert.deepEqual(useCase.tasks.gained, []);
  assert.deepEqual(useCase.tasks.lost, []);
  assert.deepEqual(useCase.useCases.baseline?.value, ["summarizing reports"]);
  assert.deepEqual(useCase.useCases.withFootnotes?.value, [
    "summarizing reports [^1]",
  ]);
  assert.equal(useCase.useCases.changed, true);

  assert.equal(report.totals.pairsWithGainedTasks, 1);
  assert.equal(report.totals.gainedTaskCount, 1);
  assert.equal(report.totals.lostTaskCount, 0);
  assert.equal(report.totals.useCaseChanges, 1);
});

test("preserves stated tasks and keeps supplied entries unmutated", () => {
  const statedFields = {
    tasks: stated([{ verb: "convert", object: "PDF files to text" }]),
    category: stated("documents-and-files"),
    useCases: stated(["converting PDF files"]),
  };
  const pair = makePair(
    "stated-task",
    "unrelated-action",
    "Convert PDF files to text.",
    "Convert PDF files to text.[^1]\r\n\r\n[^1]: Draft release announcements.",
    {
      baselineFields: statedFields,
      expectedTasks: [{ verb: "convert", object: "PDF files to text" }],
    },
  );
  const snapshotBefore = structuredClone(pair);
  const report = reviewMarkdownFootnotes([pair]);
  const result = report.pairs[0];

  assert.deepEqual(result.tasks.baseline, statedFields.tasks);
  assert.deepEqual(result.tasks.withFootnotes, statedFields.tasks);
  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.tasks.lost, []);
  assert.equal(result.tasks.changed, false);
  assert.equal(result.category.changed, false);
  assert.equal(result.useCases.changed, false);
  assert.equal(result.statedTaskPreserved.baseline, true);
  assert.equal(result.statedTaskPreserved.withFootnotes, true);
  assert.equal(result.matchesExpectedTasks, true);
  assert.equal(report.totals.statedTaskPairs, 1);

  result.tasks.baseline.value[0].object = "mutated";
  assert.deepEqual(pair, snapshotBefore);
});

test("rejects invalid inputs without side effects", () => {
  assert.throws(() => reviewMarkdownFootnotes(null), TypeError);
  assert.throws(() => reviewMarkdownFootnotes([null]), TypeError);
  assert.throws(
    () => reviewMarkdownFootnotes([syntheticFixtures[0], syntheticFixtures[0]]),
    TypeError,
  );
  assert.throws(
    () =>
      reviewMarkdownFootnotes([
        {
          ...syntheticFixtures[0],
          id: "   ",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      reviewMarkdownFootnotes([
        {
          ...syntheticFixtures[0],
          id: "bad-kind",
          noteKind: "unknown",
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      reviewMarkdownFootnotes([
        {
          id: "mismatch",
          noteKind: "same-task",
          baseline: entry("one", "Convert PDF files."),
          withFootnotes: entry("two", "Convert PDF files.[^1]\n\n[^1]: Note."),
        },
      ]),
    TypeError,
  );
});
