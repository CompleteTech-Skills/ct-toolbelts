import assert from "node:assert/strict";
import test from "node:test";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { reviewRetiredCapabilities } from "../packages/core/src/inference-retired-capability-review.ts";
import { reviewInferenceTagConflicts } from "../packages/core/src/inference-tag-conflict-review.ts";

const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });
const task = (verb, object) => ({ verb, object });

function makeEntry(id, name, description, sourceTags, extra = {}) {
  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: stated("skill"),
    sources: stated(["synthetic-retired-tags"]),
    ...(sourceTags === undefined ? {} : { sourceTags }),
    private: false,
    mayBeSaved: true,
    ...extra,
  };
}

function snapshot(entry) {
  return {
    category: entry.category ?? null,
    tasks: entry.tasks ?? null,
    useCases: entry.useCases ?? null,
  };
}

test("surviving tags keep a retired capability text-searchable and bias category conflict review", () => {
  const before = makeEntry(
    "audit-retired-same-object",
    "Data helper",
    "Audit CSV reports. Analyze CSV reports.",
    ["security", "audit", "vulnerability"],
  );
  const after = makeEntry(
    "audit-retired-same-object",
    "Data helper",
    "Analyze CSV reports. Old checks were removed.",
    ["security", "audit", "vulnerability"],
  );

  const beforeInferred = inferFields(structuredClone(before));
  const afterInferred = inferFields(structuredClone(after));

  assert.deepEqual(snapshot(beforeInferred), {
    category: workedOut("security"),
    tasks: workedOut([
      task("audit", "CSV reports"),
      task("analyze", "CSV reports"),
    ]),
    useCases: null,
  });
  assert.deepEqual(snapshot(afterInferred), {
    category: workedOut("security"),
    tasks: workedOut([task("analyze", "CSV reports")]),
    useCases: null,
  });

  // Surviving old tag makes the listing remain text-searchable for the retired verb
  // even after the retired task is dropped from inferred tasks and description.
  const tagSearchAfter = searchIndex([afterInferred], { text: "audit" });
  assert.equal(tagSearchAfter.total, 1);
  assert.deepEqual(tagSearchAfter.hits[0].matched, [
    { field: "tag", word: "audit" },
  ]);

  const retiredTaskBefore = searchIndex([beforeInferred], {
    filters: { task: "audit CSV reports" },
  });
  const retiredTaskAfter = searchIndex([afterInferred], {
    text: "audit",
    filters: { task: "audit CSV reports" },
  });
  assert.equal(retiredTaskBefore.total, 1);
  assert.equal(retiredTaskAfter.total, 0);
  assert.equal(retiredTaskAfter.hidden.total, 1);
  assert.deepEqual(retiredTaskAfter.hidden.best[0].hiddenBy, ["task"]);

  const activeTaskAfter = searchIndex([afterInferred], {
    filters: { task: "analyze CSV reports" },
  });
  assert.equal(activeTaskAfter.total, 1);

  const biasedCategoryAfter = searchIndex([afterInferred], {
    filters: { category: "security" },
  });
  assert.equal(biasedCategoryAfter.total, 1);

  // Pair with retired capability review before and after the wording change.
  const activeTasks = [task("analyze", "CSV reports")];
  const retiredTasks = [task("audit", "CSV reports")];
  const retiredBefore = reviewRetiredCapabilities([
    { entry: before, activeTasks, retiredTasks },
  ]);
  const retiredAfter = reviewRetiredCapabilities([
    { entry: after, activeTasks, retiredTasks },
  ]);

  assert.equal(retiredBefore.counts.activeMatches, 1);
  assert.equal(retiredBefore.counts.retiredInferred, 1);
  assert.equal(retiredAfter.counts.activeMatches, 1);
  assert.equal(retiredAfter.counts.retiredInferred, 0);
  assert.equal(retiredAfter.counts.otherGuesses, 0);
  assert.equal(retiredAfter.counts.abstentions, 0);

  // Pair with tag conflict review against the active category fixture label.
  const conflictAfter = reviewInferenceTagConflicts([
    { entry: after, label: "data-and-analysis" },
  ]);
  assert.deepEqual(conflictAfter.partitions["different-categories"], {
    correct: 0,
    mistakes: 1,
    abstentions: 0,
    unlabelled: 0,
    mistakeListingIds: ["audit-retired-same-object"],
  });

  // Score inferred fields against explicit fixture labels before and after.
  const accuracyAfter = measureInference([
    {
      entry: after,
      category: "data-and-analysis",
      tasks: activeTasks,
    },
  ]);
  assert.deepEqual(accuracyAfter.category, {
    correct: 0,
    wrong: 1,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(accuracyAfter.tasks, {
    correct: 1,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
});

test("counts retained unsupported guesses from parenthetical retirement and name fallback as review errors", () => {
  const parentheticalBefore = makeEntry(
    "csv-deprecated-parenthetical",
    "Report helper",
    "Analyze CSV reports. Audit CSV reports.",
    ["security", "audit"],
  );
  const parentheticalAfter = makeEntry(
    "csv-deprecated-parenthetical",
    "Report helper",
    "Analyze CSV reports. Audit CSV reports (deprecated).",
    ["security", "audit"],
  );
  const nameFallbackBefore = makeEntry(
    "convert-csv-files-name-fallback",
    "convert-csv-files",
    "Convert CSV files.",
    ["convert", "documents"],
  );
  const nameFallbackAfter = makeEntry(
    "convert-csv-files-name-fallback",
    "convert-csv-files",
    "This tool no longer converts CSV files.",
    ["convert", "documents"],
  );

  const parentheticalInferred = inferFields(
    structuredClone(parentheticalAfter),
  );
  const nameFallbackInferred = inferFields(structuredClone(nameFallbackAfter));

  // Parenthetical "(deprecated)" is stripped during sentence splitting, so the retired
  // task remains a worked-out guess alongside the active capability on the same object.
  assert.deepEqual(
    parentheticalInferred.tasks,
    workedOut([task("analyze", "CSV reports"), task("audit", "CSV reports")]),
  );
  // "no longer" is not matched by task negation, so name fallback keeps the retired task.
  assert.deepEqual(
    nameFallbackInferred.tasks,
    workedOut([task("convert", "csv files")]),
  );

  const retiredReview = reviewRetiredCapabilities([
    {
      entry: parentheticalAfter,
      activeTasks: [task("analyze", "CSV reports")],
      retiredTasks: [task("audit", "CSV reports")],
    },
    {
      entry: nameFallbackAfter,
      activeTasks: [],
      retiredTasks: [task("convert", "csv files")],
    },
  ]);

  assert.equal(retiredReview.counts.listings, 2);
  assert.equal(retiredReview.counts.activeMatches, 1);
  assert.equal(retiredReview.counts.retiredInferred, 2);
  assert.equal(retiredReview.counts.otherGuesses, 0);
  assert.equal(retiredReview.counts.abstentions, 0);
  assert.deepEqual(
    retiredReview.retiredInferred.map((item) => [item.entryId, item.task]),
    [
      ["csv-deprecated-parenthetical", task("audit", "CSV reports")],
      ["convert-csv-files-name-fallback", task("convert", "csv files")],
    ],
  );

  // Confirm the before/after comparison shows no improvement on task inference for either case.
  const beforeScore = measureInference([
    { entry: parentheticalBefore, tasks: [task("analyze", "CSV reports")] },
    { entry: nameFallbackBefore, tasks: [] },
  ]);
  const afterScore = measureInference([
    { entry: parentheticalAfter, tasks: [task("analyze", "CSV reports")] },
    { entry: nameFallbackAfter, tasks: [] },
  ]);
  assert.equal(beforeScore.tasks.wrong, 2);
  assert.equal(afterScore.tasks.wrong, 2);

  // Retained unsupported task remains searchable via the task filter.
  const searchRetained = searchIndex(
    [parentheticalInferred, nameFallbackInferred],
    {
      filters: { task: "audit CSV reports" },
    },
  );
  assert.deepEqual(
    searchRetained.hits.map((hit) => hit.id),
    ["csv-deprecated-parenthetical"],
  );
  const searchFallback = searchIndex([nameFallbackInferred], {
    filters: { task: "convert csv files" },
  });
  assert.deepEqual(
    searchFallback.hits.map((hit) => hit.id),
    ["convert-csv-files-name-fallback"],
  );

  const conflictReview = reviewInferenceTagConflicts([
    { entry: parentheticalAfter, label: "data-and-analysis" },
    { entry: nameFallbackAfter, label: "other" },
  ]);
  assert.equal(conflictReview.partitions["no-answer"].mistakes, 1);
  assert.deepEqual(conflictReview.partitions["no-answer"].mistakeListingIds, [
    "csv-deprecated-parenthetical",
  ]);
  assert.equal(conflictReview.partitions["no-answer"].abstentions, 0);
  assert.equal(conflictReview.partitions["same-category"].mistakes, 1);
  assert.deepEqual(
    conflictReview.partitions["same-category"].mistakeListingIds,
    ["convert-csv-files-name-fallback"],
  );
});

test("preserves an explicitly stated task before and after wording changes", () => {
  const statedTask = task("analyze", "CSV reports");
  const before = makeEntry(
    "stated-active-task",
    "Data helper",
    "Audit CSV reports. Analyze CSV reports.",
    ["security", "audit"],
    { tasks: stated([statedTask]) },
  );
  const after = makeEntry(
    "stated-active-task",
    "Data helper",
    "Analyze CSV reports. Old checks moved elsewhere.",
    ["security", "audit"],
    { tasks: stated([statedTask]) },
  );

  const originalAfter = structuredClone(after);
  const beforeInferred = inferFields(structuredClone(before));
  const afterInferred = inferFields(after);

  assert.deepEqual(after, originalAfter);
  assert.deepEqual(beforeInferred.tasks, stated([statedTask]));
  assert.deepEqual(afterInferred.tasks, stated([statedTask]));
  assert.equal(beforeInferred.tasks.origin, "stated");
  assert.equal(afterInferred.tasks.origin, "stated");

  const retiredReview = reviewRetiredCapabilities([
    {
      entry: before,
      activeTasks: [statedTask],
      retiredTasks: [task("audit", "CSV reports")],
    },
    {
      entry: after,
      activeTasks: [statedTask],
      retiredTasks: [task("audit", "CSV reports")],
    },
  ]);
  assert.equal(retiredReview.counts.statedTasks, 2);
  assert.equal(retiredReview.counts.activeMatches, 0);
  assert.equal(retiredReview.counts.retiredInferred, 0);
  assert.equal(retiredReview.counts.otherGuesses, 0);
  assert.equal(retiredReview.counts.abstentions, 0);

  // Task filter follows the stated task; free-text search still finds the surviving tag.
  assert.equal(
    searchIndex([afterInferred], { filters: { task: "analyze CSV reports" } })
      .total,
    1,
  );
  assert.equal(
    searchIndex([afterInferred], { filters: { task: "audit CSV reports" } })
      .total,
    0,
  );
  const tagSearch = searchIndex([afterInferred], { text: "audit" });
  assert.equal(tagSearch.total, 1);
  assert.deepEqual(tagSearch.hits[0].matched, [
    { field: "tag", word: "audit" },
  ]);
});

test("abstains when evidence is insufficient after wording changes while keeping surviving tags searchable", () => {
  const before = makeEntry(
    "insufficient-evidence",
    "Plain helper",
    "Audit CSV reports.",
    ["legacy-mode"],
  );
  const after = makeEntry(
    "insufficient-evidence",
    "Plain helper",
    "Updated helper listing.",
    ["legacy-mode"],
  );

  const beforeInferred = inferFields(structuredClone(before));
  const afterInferred = inferFields(structuredClone(after));

  assert.deepEqual(snapshot(beforeInferred), {
    category: workedOut("other"),
    tasks: workedOut([task("audit", "CSV reports")]),
    useCases: null,
  });
  assert.deepEqual(snapshot(afterInferred), {
    category: workedOut("other"),
    tasks: null,
    useCases: null,
  });

  const retiredReview = reviewRetiredCapabilities([
    {
      entry: after,
      activeTasks: [],
      retiredTasks: [task("audit", "CSV reports")],
    },
  ]);
  assert.equal(retiredReview.counts.activeMatches, 0);
  assert.equal(retiredReview.counts.retiredInferred, 0);
  assert.equal(retiredReview.counts.otherGuesses, 0);
  assert.equal(retiredReview.counts.abstentions, 1);
  assert.deepEqual(retiredReview.abstentions[0].task, null);

  const conflictReview = reviewInferenceTagConflicts([
    { entry: after, label: "other" },
  ]);
  assert.deepEqual(conflictReview.partitions["no-answer"], {
    correct: 0,
    mistakes: 0,
    abstentions: 1,
    unlabelled: 0,
    mistakeListingIds: [],
  });

  const scoreAfter = measureInference([
    {
      entry: after,
      category: "other",
      tasks: [task("analyze", "CSV reports")],
    },
  ]);
  assert.deepEqual(scoreAfter.tasks, {
    correct: 0,
    wrong: 0,
    leftEmpty: 1,
    unlabelled: 0,
  });

  // Surviving tag remains searchable even with no inferred task and category "other".
  const tagHit = searchIndex([afterInferred], { text: "legacy" });
  assert.equal(tagHit.total, 1);
  assert.deepEqual(tagHit.hits[0].matched, [{ field: "tag", word: "legacy" }]);
  assert.equal(
    searchIndex([afterInferred], { filters: { task: "audit CSV reports" } })
      .total,
    0,
  );
});
