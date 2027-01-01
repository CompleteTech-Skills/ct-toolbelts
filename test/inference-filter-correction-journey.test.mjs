import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function buildRawListing(overrides = {}) {
  return entryFromListing(
    {
      name: "Plain doc worker",
      listingUrl: "https://example.test/skills/plain-doc-worker",
      sources: ["synthetic-catalog"],
      description:
        "Converting a PDF to text. Use this skill when preparing searchable archives.",
      ...overrides,
    },
    { mayBeSaved: true },
  );
}

function buildAmbiguousListing() {
  return entryFromListing(
    {
      name: "Security testing",
      listingUrl: "https://example.test/skills/security-testing",
      sources: ["synthetic-catalog"],
    },
    { mayBeSaved: true },
  );
}

function buildTagHintedListing(tags) {
  return entryFromListing(
    {
      name: "Plain helper",
      listingUrl: "https://example.test/skills/plain-tag-helper",
      sources: ["synthetic-catalog"],
      ...(tags ? { tags } : {}),
    },
    { mayBeSaved: true },
  );
}

test("traces progressive stated-label corrections across searchIndex filters and provenance while keeping an ambiguous listing unclassified", () => {
  const ambiguousRaw = buildAmbiguousListing();
  const ambiguousSnapshot = structuredClone(ambiguousRaw);
  const ambiguous = checkIndexEntry(inferFields(ambiguousRaw));
  assert.deepEqual(ambiguousRaw, ambiguousSnapshot);

  // Ambiguous listing stays unclassified across competing category filters.
  for (const category of ["security", "testing-and-quality"]) {
    assert.equal(searchIndex([ambiguous], { filters: { category } }).total, 0);
  }
  const ambiguousByOther = searchIndex([ambiguous], {
    filters: { category: "other" },
  });
  assert.deepEqual(
    ambiguousByOther.hits.map((hit) => hit.id),
    [ambiguous.id],
  );
  assert.match(
    ambiguousByOther.hits[0].line,
    /\[skill; other \(worked out\)\]/,
  );
  const ambiguousDetails = entryDetails([ambiguous], ambiguous.id);
  assert.deepEqual(ambiguousDetails?.category, marked("other", "worked-out"));
  assert.equal(ambiguousDetails?.tasks, undefined);
  assert.equal(ambiguousDetails?.useCases, undefined);

  // Step 0: start from raw listing and record all worked-out fields exposed by searchIndex.
  const raw0 = buildRawListing();
  const raw0Snapshot = structuredClone(raw0);
  const step0 = checkIndexEntry(inferFields(raw0));
  assert.deepEqual(raw0, raw0Snapshot);

  const stage0Entries = [step0, ambiguous];
  const initialCategoryHit = searchIndex(stage0Entries, {
    filters: { category: "documents-and-files" },
  });
  assert.deepEqual(
    initialCategoryHit.hits.map((hit) => hit.id),
    [step0.id],
  );
  assert.match(
    initialCategoryHit.hits[0].line,
    /\[skill; documents-and-files \(worked out\)\]/,
  );

  const initialTaskHit = searchIndex(stage0Entries, {
    filters: { task: "convert pdf" },
  });
  assert.deepEqual(
    initialTaskHit.hits.map((hit) => hit.id),
    [step0.id],
  );
  assert.deepEqual(initialTaskHit.hits[0].matched, [
    { field: "task", word: "convert" },
    { field: "task", word: "pdf" },
  ]);

  const initialUseCaseHit = searchIndex(stage0Entries, {
    filters: { useCase: "preparing searchable archives" },
  });
  assert.deepEqual(
    initialUseCaseHit.hits.map((hit) => hit.id),
    [step0.id],
  );

  const initialDetails = entryDetails(stage0Entries, step0.id);
  assert.deepEqual(
    initialDetails?.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    initialDetails?.tasks,
    marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
  );
  assert.deepEqual(
    initialDetails?.useCases,
    marked(["preparing searchable archives"], "worked-out"),
  );

  // Step 1: enrich a fresh input with a conflicting stated category only.
  const raw1 = buildRawListing();
  const step1 = checkIndexEntry(
    inferFields({
      ...raw1,
      category: marked("research-and-search", "stated"),
    }),
  );
  const stage1Entries = [step1, ambiguous];

  assert.equal(
    searchIndex(stage1Entries, { filters: { category: "documents-and-files" } })
      .total,
    0,
  );
  const statedCategoryHit = searchIndex(stage1Entries, {
    filters: { category: "research-and-search" },
  });
  assert.deepEqual(
    statedCategoryHit.hits.map((hit) => hit.id),
    [step1.id],
  );
  assert.match(
    statedCategoryHit.hits[0].line,
    /\[skill; research-and-search\]/,
  );
  assert.doesNotMatch(statedCategoryHit.hits[0].line, /worked out/);

  // Unrelated inferred tasks and use cases survive and stay searchable.
  assert.deepEqual(
    searchIndex(stage1Entries, { filters: { task: "convert pdf" } }).hits.map(
      (hit) => hit.id,
    ),
    [step1.id],
  );
  assert.deepEqual(
    searchIndex(stage1Entries, {
      filters: { useCase: "preparing searchable archives" },
    }).hits.map((hit) => hit.id),
    [step1.id],
  );

  const step1Details = entryDetails(stage1Entries, step1.id);
  assert.equal(step1Details?.category?.origin, "stated");
  assert.equal(step1Details?.tasks?.origin, "worked-out");
  assert.equal(step1Details?.useCases?.origin, "worked-out");

  // Step 2: enrich a fresh input with stated category and stated tasks.
  const raw2 = buildRawListing();
  const step2 = checkIndexEntry(
    inferFields({
      ...raw2,
      category: marked("research-and-search", "stated"),
      tasks: marked([{ verb: "extract", object: "citations from reports" }]),
    }),
  );
  const stage2Entries = [step2, ambiguous];

  assert.equal(
    searchIndex(stage2Entries, { filters: { category: "documents-and-files" } })
      .total,
    0,
  );
  assert.equal(
    searchIndex(stage2Entries, { filters: { task: "convert pdf" } }).total,
    0,
  );
  assert.equal(searchIndex(stage2Entries, { text: "convert" }).total, 0);

  const statedTaskHit = searchIndex(stage2Entries, {
    filters: { task: "extract citations" },
  });
  assert.deepEqual(
    statedTaskHit.hits.map((hit) => hit.id),
    [step2.id],
  );
  assert.deepEqual(statedTaskHit.hits[0].matched, [
    { field: "task", word: "extract" },
    { field: "task", word: "citations" },
  ]);

  // Unrelated inferred use case survives and stays searchable.
  assert.deepEqual(
    searchIndex(stage2Entries, {
      filters: { useCase: "preparing searchable archives" },
    }).hits.map((hit) => hit.id),
    [step2.id],
  );

  const step2Details = entryDetails(stage2Entries, step2.id);
  assert.equal(step2Details?.category?.origin, "stated");
  assert.equal(step2Details?.tasks?.origin, "stated");
  assert.equal(step2Details?.useCases?.origin, "worked-out");

  // Step 3: enrich a fresh input with stated category, tasks, and use cases.
  const raw3 = buildRawListing();
  const step3 = checkIndexEntry(
    inferFields({
      ...raw3,
      category: marked("research-and-search", "stated"),
      tasks: marked([{ verb: "extract", object: "citations from reports" }]),
      useCases: marked(["building a bibliography"]),
    }),
  );
  const stage3Entries = [step3, ambiguous];

  assert.equal(
    searchIndex(stage3Entries, { filters: { category: "documents-and-files" } })
      .total,
    0,
  );
  assert.equal(
    searchIndex(stage3Entries, { filters: { task: "convert pdf" } }).total,
    0,
  );
  assert.equal(
    searchIndex(stage3Entries, {
      filters: { useCase: "preparing searchable archives" },
    }).total,
    0,
  );

  const statedUseCaseHit = searchIndex(stage3Entries, {
    filters: { useCase: "building bibliography" },
  });
  assert.deepEqual(
    statedUseCaseHit.hits.map((hit) => hit.id),
    [step3.id],
  );
  assert.match(statedUseCaseHit.hits[0].line, /\[skill; research-and-search\]/);
  assert.doesNotMatch(statedUseCaseHit.hits[0].line, /worked out/);

  // The old inferred use-case wording only matches the raw description now.
  const descriptionOnlyHit = searchIndex(stage3Entries, { text: "preparing" });
  assert.deepEqual(descriptionOnlyHit.hits[0].matched, [
    { field: "description", word: "preparing" },
  ]);

  const step3Details = entryDetails(stage3Entries, step3.id);
  assert.equal(step3Details?.category?.origin, "stated");
  assert.equal(step3Details?.tasks?.origin, "stated");
  assert.equal(step3Details?.useCases?.origin, "stated");

  // Ambiguous listing remains unclassified through every stage.
  assert.equal(
    searchIndex(stage3Entries, { filters: { category: "security" } }).total,
    0,
  );
  assert.equal(
    searchIndex(stage3Entries, {
      filters: { category: "testing-and-quality" },
    }).total,
    0,
  );
  assert.deepEqual(entryDetails(stage3Entries, ambiguous.id), ambiguousDetails);
});

test("re-infers cleanly from fresh raw data when supplied stated labels or source tags are removed", () => {
  const baseline = checkIndexEntry(inferFields(buildRawListing()));

  // Removing stated category from fresh raw data restores the worked-out category
  // while keeping remaining stated tasks and use cases intact.
  const withoutStatedCategory = checkIndexEntry(
    inferFields({
      ...buildRawListing(),
      tasks: marked([{ verb: "extract", object: "citations from reports" }]),
      useCases: marked(["building a bibliography"]),
    }),
  );

  assert.equal(
    searchIndex([withoutStatedCategory], {
      filters: { category: "research-and-search" },
    }).total,
    0,
  );
  const restoredCategoryHit = searchIndex([withoutStatedCategory], {
    filters: { category: "documents-and-files" },
  });
  assert.deepEqual(
    restoredCategoryHit.hits.map((hit) => hit.id),
    [withoutStatedCategory.id],
  );
  assert.match(
    restoredCategoryHit.hits[0].line,
    /\[skill; documents-and-files \(worked out\)\]/,
  );

  const restoredDetails = entryDetails(
    [withoutStatedCategory],
    withoutStatedCategory.id,
  );
  assert.deepEqual(
    restoredDetails?.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.equal(restoredDetails?.tasks?.origin, "stated");
  assert.equal(restoredDetails?.useCases?.origin, "stated");

  // Removing all stated hints on fresh raw data reproduces the initial inference.
  const allRemoved = checkIndexEntry(inferFields(buildRawListing()));
  assert.deepEqual(allRemoved, baseline);

  // Removing supplied source tags on fresh raw data drops the tag-inferred category.
  const withTags = checkIndexEntry(
    inferFields(buildTagHintedListing(["dataset", "csv"])),
  );
  assert.equal(
    searchIndex([withTags], { filters: { category: "data-and-analysis" } })
      .total,
    1,
  );
  assert.deepEqual(
    entryDetails([withTags], withTags.id)?.category,
    marked("data-and-analysis", "worked-out"),
  );

  const withoutTags = checkIndexEntry(inferFields(buildTagHintedListing()));
  assert.equal(
    searchIndex([withoutTags], { filters: { category: "data-and-analysis" } })
      .total,
    0,
  );
  const fallbackHit = searchIndex([withoutTags], {
    filters: { category: "other" },
  });
  assert.deepEqual(
    fallbackHit.hits.map((hit) => hit.id),
    [withoutTags.id],
  );
  assert.match(fallbackHit.hits[0].line, /\[skill; other \(worked out\)\]/);
  assert.deepEqual(
    entryDetails([withoutTags], withoutTags.id)?.category,
    marked("other", "worked-out"),
  );
});
