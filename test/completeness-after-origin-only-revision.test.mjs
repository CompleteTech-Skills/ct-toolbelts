import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";
import { reportIndexFieldCompleteness } from "../packages/core/src/index-field-completeness.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const PDF_TASK = { verb: "convert", object: "a PDF to text" };
const DOC_CATEGORY = "documents-and-files";

function baseListing(overrides = {}) {
  return {
    name: "PDF text helper",
    listingUrl: "https://catalog.test/pdf-text-helper",
    sources: ["catalog-a"],
    description:
      "Converts a PDF to text. Use this skill when preparing search indexes.",
    provider: "Example Org",
    version: "1.0.0",
    tags: ["pdf"],
    categories: [DOC_CATEGORY],
    ...overrides,
  };
}

function buildCheckedEntry(listing, { statedTasks } = {}) {
  const converted = entryFromListing(listing, { mayBeSaved: true });
  if (statedTasks !== undefined) {
    converted.tasks = { value: statedTasks, origin: "stated" };
  }
  const checkedInput = checkIndexEntry(converted);
  return checkIndexEntry(inferFields(checkedInput));
}

test("separates origin-only revisions from value changes across paired listings", () => {
  const listingInitial = baseListing();
  const listingCategoryRemoved = baseListing({ categories: undefined });
  const listingUseCaseChanged = baseListing({
    categories: undefined,
    description:
      "Converts a PDF to text. Use this skill when preparing library archives.",
  });

  const inferredBaseline = buildCheckedEntry(listingInitial);
  const taskPromoted = buildCheckedEntry(listingInitial, {
    statedTasks: [PDF_TASK],
  });
  const categoryDropped = buildCheckedEntry(listingCategoryRemoved, {
    statedTasks: [PDF_TASK],
  });
  const useCaseEdited = buildCheckedEntry(listingUseCaseChanged, {
    statedTasks: [PDF_TASK],
  });

  assert.deepEqual(inferredBaseline.tasks, {
    value: [PDF_TASK],
    origin: "worked-out",
  });
  assert.deepEqual(inferredBaseline.category, {
    value: DOC_CATEGORY,
    origin: "stated",
  });
  assert.deepEqual(inferredBaseline.useCases, {
    value: ["preparing search indexes"],
    origin: "worked-out",
  });

  // 1. Stated task replaces identical inferred wording: origin changes only.
  assert.deepEqual(diffIndexEntryProvenance(inferredBaseline, taskPromoted), {
    id: inferredBaseline.id,
    values: {},
    origins: { tasks: { from: "worked-out", to: "stated" } },
  });

  // 2. Stated category disappears, inference reproduces the same value: origin changes only.
  assert.deepEqual(categoryDropped.category, {
    value: DOC_CATEGORY,
    origin: "worked-out",
  });
  assert.deepEqual(diffIndexEntryProvenance(taskPromoted, categoryDropped), {
    id: taskPromoted.id,
    values: {},
    origins: { category: { from: "stated", to: "worked-out" } },
  });

  // 3. Unrelated use case changes text: value changes only, no origin change.
  assert.deepEqual(diffIndexEntryProvenance(categoryDropped, useCaseEdited), {
    id: categoryDropped.id,
    values: {
      useCases: {
        added: ["preparing library archives"],
        removed: ["preparing search indexes"],
      },
    },
    origins: {},
  });

  // Completeness reports supplied listing fields separately from inference.
  const completeness = reportIndexFieldCompleteness([
    listingInitial,
    listingCategoryRemoved,
    listingUseCaseChanged,
  ]);
  assert.equal(completeness.basis, "supplied-listings-only");
  assert.equal(completeness.reviewedListings, 3);

  const [rowInitial, rowCategoryRemoved, rowUseCaseChanged] =
    completeness.listings;

  assert.ok(rowInitial.preservedStated.includes("categories"));
  assert.ok(!rowInitial.absentAtSource.includes("categories"));
  assert.ok(!rowInitial.suppliedByInference.includes("category"));
  assert.ok(rowInitial.suppliedByInference.includes("tasks"));
  assert.ok(rowInitial.suppliedByInference.includes("useCases"));

  // Once categories disappears from the listing, it moves from preservedStated to absentAtSource
  // and category appears under suppliedByInference (never counted as supplied coverage).
  assert.ok(!rowCategoryRemoved.preservedStated.includes("categories"));
  assert.ok(rowCategoryRemoved.absentAtSource.includes("categories"));
  assert.ok(rowCategoryRemoved.suppliedByInference.includes("category"));
  assert.equal(rowCategoryRemoved.inferredValues.category, DOC_CATEGORY);

  assert.deepEqual(
    rowUseCaseChanged.preservedStated,
    rowCategoryRemoved.preservedStated,
  );
  assert.deepEqual(
    rowUseCaseChanged.absentAtSource,
    rowCategoryRemoved.absentAtSource,
  );
  assert.deepEqual(
    rowUseCaseChanged.suppliedByInference,
    rowCategoryRemoved.suppliedByInference,
  );

  for (const row of completeness.listings) {
    assert.ok(!row.preservedStated.includes("tasks"));
    assert.ok(!row.preservedStated.includes("useCases"));
    assert.ok(!row.preservedStated.includes("category"));
  }
  assert.equal(
    completeness.counts.preservedStated,
    completeness.listings.reduce((n, r) => n + r.preservedStated.length, 0),
  );
  assert.equal(
    completeness.counts.suppliedByInference,
    completeness.listings.reduce((n, r) => n + r.suppliedByInference.length, 0),
  );
});

test("reports a repeated stated task as a value change separate from its origin change", () => {
  const listing = baseListing({
    description: "Converts a PDF to text. Converts a PDF to text.",
  });

  const inferredSingle = buildCheckedEntry(listing);
  const statedSingle = buildCheckedEntry(listing, {
    statedTasks: [PDF_TASK],
  });
  const statedRepeated = buildCheckedEntry(listing, {
    statedTasks: [PDF_TASK, { ...PDF_TASK }],
  });

  assert.deepEqual(inferredSingle.tasks, {
    value: [PDF_TASK],
    origin: "worked-out",
  });
  assert.equal(statedRepeated.tasks?.value.length, 2);

  // Promoting identical wording changes only origin.
  assert.deepEqual(diffIndexEntryProvenance(inferredSingle, statedSingle), {
    id: inferredSingle.id,
    values: {},
    origins: { tasks: { from: "worked-out", to: "stated" } },
  });

  // Repeating the same task adds a duplicate value AND promotes origin.
  assert.deepEqual(diffIndexEntryProvenance(inferredSingle, statedRepeated), {
    id: inferredSingle.id,
    values: { tasks: { added: [PDF_TASK] } },
    origins: { tasks: { from: "worked-out", to: "stated" } },
  });

  // Comparing two stated entries isolates the repeated task as a value-only change.
  assert.deepEqual(diffIndexEntryProvenance(statedSingle, statedRepeated), {
    id: statedSingle.id,
    values: { tasks: { added: [PDF_TASK] } },
    origins: {},
  });
  assert.deepEqual(diffIndexEntryProvenance(statedRepeated, statedSingle), {
    id: statedRepeated.id,
    values: { tasks: { removed: [PDF_TASK] } },
    origins: {},
  });
});

test("handles empty and omitted fields without conflating absence with inference", () => {
  const sparseListing = baseListing({
    name: "misc helper",
    description: undefined,
    provider: undefined,
    version: undefined,
    tags: undefined,
    categories: undefined,
  });
  const emptyArraysListing = baseListing({
    name: "misc helper",
    description: undefined,
    provider: undefined,
    version: undefined,
    tags: [],
    categories: [],
  });
  const populatedListing = baseListing({
    name: "misc helper",
    categories: [DOC_CATEGORY],
  });

  const sparseEntry = buildCheckedEntry(sparseListing);
  const emptyArraysEntry = buildCheckedEntry(emptyArraysListing);
  const populatedEntry = buildCheckedEntry(populatedListing);

  assert.equal(sparseEntry.tasks, undefined);
  assert.equal(sparseEntry.useCases, undefined);
  assert.deepEqual(sparseEntry.category, {
    value: "other",
    origin: "worked-out",
  });

  assert.deepEqual(emptyArraysEntry.sourceTags, []);
  assert.deepEqual(emptyArraysEntry.sourceCategories, []);
  assert.deepEqual(emptyArraysEntry.category, {
    value: "other",
    origin: "worked-out",
  });

  // Empty source arrays do not change any indexed field value or origin.
  assert.deepEqual(diffIndexEntryProvenance(sparseEntry, emptyArraysEntry), {
    id: sparseEntry.id,
    values: {},
    origins: {},
  });

  // Gaining inferred tasks/useCases from absent reports added values without origin transitions.
  assert.deepEqual(diffIndexEntryProvenance(sparseEntry, populatedEntry), {
    id: sparseEntry.id,
    values: {
      tasks: { added: [PDF_TASK] },
      category: { changed: { before: "other", after: DOC_CATEGORY } },
      useCases: { added: ["preparing search indexes"] },
      provider: { added: "Example Org" },
    },
    origins: { category: { from: "worked-out", to: "stated" } },
  });

  const [sparseRow, emptyArraysRow] = reportIndexFieldCompleteness([
    sparseListing,
    emptyArraysListing,
  ]).listings;

  assert.deepEqual(sparseRow.preservedStated, [
    "name",
    "listingUrl",
    "sources",
  ]);
  assert.deepEqual(sparseRow.absentAtSource, [
    "description",
    "provider",
    "repo",
    "path",
    "version",
    "tags",
    "categories",
  ]);
  assert.deepEqual(sparseRow.suppliedByInference, ["category"]);
  assert.equal(sparseRow.inferredValues.category, "other");
  assert.equal(sparseRow.inferredValues.useCaseCount, 0);

  // Explicit empty arrays survive conversion as stated fields, while category stays inferred.
  assert.ok(emptyArraysRow.preservedStated.includes("tags"));
  assert.ok(emptyArraysRow.preservedStated.includes("categories"));
  assert.deepEqual(emptyArraysRow.suppliedByInference, ["category"]);
  assert.equal(emptyArraysRow.unrepresentedStated.length, 0);
});

test("rejects mismatched entry ids and does not mutate checked entries", () => {
  const first = buildCheckedEntry(baseListing());
  const second = buildCheckedEntry(
    baseListing({ listingUrl: "https://catalog.test/other-helper" }),
  );
  const snapshot = structuredClone(first);

  assert.throws(() => diffIndexEntryProvenance(first, second), /same id/);
  assert.deepEqual(first, snapshot);
});
