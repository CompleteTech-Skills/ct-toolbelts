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
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function buildListings() {
  const nameEvidence = entryFromListing(
    {
      name: "Security audit helper",
      listingUrl: "https://example.test/skills/security-audit-helper",
      sources: ["synthetic-catalog"],
    },
    { mayBeSaved: true },
  );

  const tagEvidence = entryFromListing(
    {
      name: "Plain helper",
      listingUrl: "https://example.test/skills/plain-tag-helper",
      sources: ["synthetic-catalog"],
      tags: ["dataset", "csv"],
    },
    { mayBeSaved: true },
  );

  const descriptionEvidence = entryFromListing(
    {
      name: "Plain doc worker",
      listingUrl: "https://example.test/skills/plain-doc-worker",
      sources: ["synthetic-catalog"],
      description:
        "Converting a PDF to text. Use this skill when preparing searchable archives.",
    },
    { mayBeSaved: true },
  );

  const tiedUncertain = entryFromListing(
    {
      name: "Security testing",
      listingUrl: "https://example.test/skills/security-testing",
      sources: ["synthetic-catalog"],
    },
    { mayBeSaved: true },
  );

  const vagueUncertain = entryFromListing(
    {
      name: "Ambient helper",
      listingUrl: "https://example.test/skills/ambient-helper",
      sources: ["synthetic-catalog"],
      description: "Keeps things tidy.",
    },
    { mayBeSaved: true },
  );

  return {
    nameEvidence,
    tagEvidence,
    descriptionEvidence,
    tiedUncertain,
    vagueUncertain,
  };
}

test("infers distinct evidence from name, tags and description and surfaces worked-out labels in local search", () => {
  const listings = buildListings();
  const raw = Object.values(listings);
  const rawSnapshot = structuredClone(raw);

  // Before inference, the lemmatized task verb "convert" is absent from name,
  // tags and description ("Converting" is not stemmed by searchIndex).
  const beforeText = searchIndex(raw, { text: "convert" });
  assert.equal(beforeText.total, 0);
  const beforeFilter = searchIndex(raw, { filters: { task: "convert pdf" } });
  assert.equal(beforeFilter.total, 0);

  const inferred = raw.map((entry) => checkIndexEntry(inferFields(entry)));
  // inferFields must not mutate the source entries.
  assert.deepEqual(raw, rawSnapshot);

  // Name evidence classifies the listing as security (worked out).
  const nameSearch = searchIndex(inferred, {
    filters: { category: "security" },
  });
  assert.deepEqual(
    nameSearch.hits.map((hit) => hit.id),
    [listings.nameEvidence.id],
  );
  assert.match(nameSearch.hits[0].line, /\[skill; security \(worked out\)\]/);
  const nameDetails = entryDetails(inferred, listings.nameEvidence.id);
  assert.deepEqual(nameDetails?.category, marked("security", "worked-out"));
  assert.equal(nameDetails?.tasks, undefined);
  assert.equal(nameDetails?.useCases, undefined);

  // Tag evidence classifies the listing as data-and-analysis (worked out).
  const tagSearch = searchIndex(inferred, {
    filters: { category: "data-and-analysis" },
  });
  assert.deepEqual(
    tagSearch.hits.map((hit) => hit.id),
    [listings.tagEvidence.id],
  );
  assert.match(
    tagSearch.hits[0].line,
    /\[skill; data-and-analysis \(worked out\)\]/,
  );
  const tagDetails = entryDetails(inferred, listings.tagEvidence.id);
  assert.deepEqual(
    tagDetails?.category,
    marked("data-and-analysis", "worked-out"),
  );
  assert.equal(tagDetails?.tasks, undefined);
  assert.equal(tagDetails?.useCases, undefined);

  // Description evidence yields a task matched solely through inference.
  const taskOnlyText = searchIndex(inferred, { text: "convert" });
  assert.equal(taskOnlyText.total, 1);
  assert.equal(taskOnlyText.hits[0].id, listings.descriptionEvidence.id);
  assert.deepEqual(taskOnlyText.hits[0].matched, [
    { field: "task", word: "convert" },
  ]);
  assert.match(
    taskOnlyText.hits[0].line,
    /\[skill; documents-and-files \(worked out\)\]/,
  );

  const taskFilter = searchIndex(inferred, {
    filters: { task: "convert pdf" },
  });
  assert.deepEqual(
    taskFilter.hits.map((hit) => hit.id),
    [listings.descriptionEvidence.id],
  );
  assert.deepEqual(taskFilter.hits[0].matched, [
    {
      field: "task",
      word: "convert",
      filterOnly: true,
      filterWords: ["convert", "pdf"],
    },
    {
      field: "task",
      word: "pdf",
      filterOnly: true,
      filterWords: ["convert", "pdf"],
    },
  ]);

  const docDetails = entryDetails(inferred, listings.descriptionEvidence.id);
  assert.deepEqual(
    docDetails?.category,
    marked("documents-and-files", "worked-out"),
  );
  assert.deepEqual(
    docDetails?.tasks,
    marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
  );
  assert.deepEqual(
    docDetails?.useCases,
    marked(["preparing searchable archives"], "worked-out"),
  );

  // Mutating returned details must not affect the searched entries.
  docDetails.tasks.value[0].verb = "mutated";
  assert.equal(
    entryDetails(inferred, listings.descriptionEvidence.id)?.tasks?.value[0]
      .verb,
    "convert",
  );
});

test("keeps uncertain listings unclassified in search filters and details", () => {
  const { tiedUncertain, vagueUncertain } = buildListings();
  const inferred = [tiedUncertain, vagueUncertain].map((entry) =>
    checkIndexEntry(inferFields(entry)),
  );

  for (const category of ["security", "testing-and-quality"]) {
    const filtered = searchIndex(inferred, { filters: { category } });
    assert.equal(filtered.total, 0);
  }

  const tiedHit = searchIndex(inferred, { text: "security" });
  assert.equal(tiedHit.total, 1);
  assert.equal(tiedHit.hits[0].id, tiedUncertain.id);
  assert.match(tiedHit.hits[0].line, /\[skill; other \(worked out\)\]/);

  const vagueHit = searchIndex(inferred, { text: "ambient" });
  assert.equal(vagueHit.total, 1);
  assert.equal(vagueHit.hits[0].id, vagueUncertain.id);
  assert.match(vagueHit.hits[0].line, /\[skill; other \(worked out\)\]/);

  for (const item of [tiedUncertain, vagueUncertain]) {
    const details = entryDetails(inferred, item.id);
    assert.deepEqual(details?.category, marked("other", "worked-out"));
    assert.equal(details?.tasks, undefined);
    assert.equal(details?.useCases, undefined);
  }
});

test("replaces inferred fields with explicit source values so explanation changes and obsolete task stops matching", () => {
  const { descriptionEvidence } = buildListings();

  const before = checkIndexEntry(inferFields(descriptionEvidence));
  assert.equal(searchIndex([before], { text: "convert" }).total, 1);
  assert.match(
    searchIndex([before], { text: "convert" }).hits[0].line,
    /documents-and-files \(worked out\)/,
  );
  assert.equal(
    entryDetails([before], descriptionEvidence.id)?.tasks?.origin,
    "worked-out",
  );

  const explicit = checkIndexEntry({
    ...descriptionEvidence,
    category: marked("research-and-search", "stated"),
    tasks: marked([{ verb: "extract", object: "citations from reports" }]),
    useCases: marked(["building a bibliography"]),
  });

  const after = checkIndexEntry(inferFields(explicit));
  assert.deepEqual(after.category, marked("research-and-search", "stated"));
  assert.deepEqual(
    after.tasks,
    marked([{ verb: "extract", object: "citations from reports" }], "stated"),
  );
  assert.deepEqual(
    after.useCases,
    marked(["building a bibliography"], "stated"),
  );

  // Obsolete inferred task no longer matches by text or filter.
  assert.equal(searchIndex([after], { text: "convert" }).total, 0);
  assert.equal(
    searchIndex([after], { filters: { task: "convert pdf" } }).total,
    0,
  );
  assert.equal(
    searchIndex([after], { filters: { category: "documents-and-files" } })
      .total,
    0,
  );

  // Explicit task matches and the line no longer says "(worked out)".
  const explicitSearch = searchIndex([after], { text: "extract" });
  assert.equal(explicitSearch.total, 1);
  assert.deepEqual(explicitSearch.hits[0].matched, [
    { field: "task", word: "extract" },
  ]);
  assert.match(explicitSearch.hits[0].line, /\[skill; research-and-search\]/);
  assert.doesNotMatch(explicitSearch.hits[0].line, /worked out/);

  // Former inferred use case phrase now matches only the raw description.
  const staleUseCase = searchIndex([after], { text: "preparing" });
  assert.deepEqual(staleUseCase.hits[0].matched, [
    { field: "description", word: "preparing" },
  ]);

  const details = entryDetails([after], descriptionEvidence.id);
  assert.equal(details?.category?.origin, "stated");
  assert.equal(details?.tasks?.origin, "stated");
  assert.equal(details?.useCases?.origin, "stated");
});

test("startLocalQuery traces inference in memory without mutating stored records", async () => {
  const { descriptionEvidence, tiedUncertain } = buildListings();
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", [descriptionEvidence, tiedUncertain]);

  const inferredSession = startLocalQuery(index, { text: "convert" });
  assert.equal(inferredSession.result.total, 1);
  assert.equal(inferredSession.result.hits[0].id, descriptionEvidence.id);
  assert.deepEqual(inferredSession.result.hits[0].matched, [
    { field: "task", word: "convert" },
  ]);
  assert.match(
    inferredSession.result.hits[0].line,
    /\[skill; documents-and-files \(worked out\)\]/,
  );
  assert.equal(
    inferredSession.details(descriptionEvidence.id)?.tasks?.origin,
    "worked-out",
  );

  // Stored records remain untouched after querying.
  const stored = index.get(descriptionEvidence.id);
  assert.equal(stored?.category, undefined);
  assert.equal(stored?.tasks, undefined);
  assert.equal(stored?.useCases, undefined);

  // Refreshing with explicit source values updates subsequent queries.
  await index.refresh("synthetic", [
    {
      ...descriptionEvidence,
      category: marked("research-and-search", "stated"),
      tasks: marked([{ verb: "extract", object: "citations from reports" }]),
    },
    tiedUncertain,
  ]);

  const afterObsolete = startLocalQuery(index, { text: "convert" });
  assert.equal(afterObsolete.result.total, 0);

  const afterExplicit = startLocalQuery(index, { text: "extract" });
  assert.equal(afterExplicit.result.total, 1);
  assert.match(
    afterExplicit.result.hits[0].line,
    /\[skill; research-and-search\]/,
  );
  assert.doesNotMatch(afterExplicit.result.hits[0].line, /worked out/);
  assert.equal(
    afterExplicit.details(descriptionEvidence.id)?.tasks?.origin,
    "stated",
  );
});
