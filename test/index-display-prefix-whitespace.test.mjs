import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import {
  auditIndexEntryRepresentationLoss,
  auditListingRepresentation,
} from "../packages/core/src/index-entry-representation-loss.ts";

const listing = {
  name: "File sorter",
  listingUrl: "https://catalog.test/Sort%20Files?edition=2",
  sources: ["catalog-B", "catalog-A"],
  tags: ["Files", "sort 🗂"],
  categories: ["documents-and-files"],
};
const options = { private: true, mayBeSaved: false };

for (const [field, limit] of [
  ["name", 200],
  ["provider", 120],
  ["description", 2000],
  ["version", 120],
]) {
  test(`${field} keeps useful text when the bounded prefix is blank`, () => {
    const padding = "\u2003".repeat(limit);
    const fits = "x".repeat(limit - 2) + "🧵";
    const beforePair = "y".repeat(limit - 1);
    const cases = [
      [padding + "\t  text", "text"],
      [" ".repeat(limit - 1) + "🧵tail", "🧵tail"],
      [padding + fits + "tail", fits],
      [padding + beforePair + "🧵tail", beforePair],
    ];
    for (const [input, expected] of cases) {
      const entry = entryFromListing({ ...listing, [field]: input }, options);
      const actual = field === "provider" ? entry.provider.value : entry[field];
      assert.equal(actual, expected);
      if (field === "provider") assert.equal(entry.provider.origin, "stated");
      assert.deepEqual(checkIndexEntry(entry), entry);
    }
  });

  test(`${field} audits only the surrogate adjustment of the retained prefix`, () => {
    const padding = " ".repeat(limit - 1);
    const beforePair = "y".repeat(limit - 1);
    for (const [input, adjusted] of [
      [padding + " " + beforePair + "🧵tail", true],
      [padding + "🧵" + "y".repeat(limit - 3), false],
    ]) {
      const item = { ...listing, [field]: input };
      const audit = auditListingRepresentation(item);
      const report = auditIndexEntryRepresentationLoss([item]);
      for (const record of [
        audit.fields.find((row) => row.field === field),
        report.shortenedFields.find((row) => row.field === field),
      ]) {
        assert.equal(record.originalCount, input.length);
        assert.equal(record.retainedCount, limit - 1);
        assert.equal(record.droppedCount, input.length - (limit - 1));
        assert.equal(record.surrogateBoundaryAdjusted, adjusted);
      }
    }
  });

  test(`${field} preserves whitespace when the usual prefix contains text`, () => {
    const atLimit = " ".repeat(limit - 2) + "🧵";
    for (const [input, expected] of [
      ["  short text\t", "  short text\t"],
      [atLimit + "tail", atLimit],
    ]) {
      const entry = entryFromListing({ ...listing, [field]: input }, options);
      assert.equal(
        field === "provider" ? entry.provider.value : entry[field],
        expected,
      );
    }
  });
}

test("recovering display text preserves exact identities, labels and origins", () => {
  const padded = {
    ...listing,
    name: " ".repeat(200) + "File sorter",
    provider: "\t".repeat(120) + "Studio",
    description: "\n".repeat(2000) + "Sort files",
    version: " ".repeat(120) + "1.0",
  };
  const entry = entryFromListing(padded, options);
  assert.deepEqual(entry, {
    id: `skill:${JSON.stringify(["url", listing.listingUrl])}`,
    name: "File sorter",
    provider: { value: "Studio", origin: "stated" },
    description: "Sort files",
    version: "1.0",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["catalog-B", "catalog-A"], origin: "stated" },
    sourceTags: ["Files", "sort 🗂"],
    sourceCategories: ["documents-and-files"],
    category: { value: "documents-and-files", origin: "stated" },
    private: true,
    mayBeSaved: false,
  });

  const byRepo = entryFromListing(
    {
      ...padded,
      repo: "org/tools",
      path: "skills/Sort#Files",
      categories: ["documents-and-files", "other"],
    },
    options,
  );
  assert.equal(byRepo.id, 'skill:["repo","org/tools","skills/Sort#Files"]');
  assert.deepEqual(byRepo.sourceCategories, ["documents-and-files", "other"]);
  assert.equal(byRepo.category, undefined);
});

test("blank optional fields are omitted and blank names and stored values are rejected", () => {
  const blank = " ".repeat(2100);
  const entry = entryFromListing(
    { ...listing, provider: blank, description: blank, version: blank },
    options,
  );
  assert.deepEqual(entry, entryFromListing(listing, options));
  assert.throws(
    () => entryFromListing({ ...listing, name: blank }, options),
    /name/,
  );
  for (const field of ["name", "description", "version", "provider"]) {
    const value = field === "provider" ? { value: " ", origin: "stated" } : " ";
    assert.throws(
      () => checkIndexEntry({ ...entry, [field]: value }),
      new RegExp(field),
    );
  }
});
