import assert from "node:assert/strict";
import test from "node:test";
import { checkListing } from "../packages/connectors/src/connector-contract.ts";
import {
  checkIndexEntry,
  entryFromListing,
  tryEntryFromListing,
} from "../packages/core/src/index-entry.ts";

const URL_ID_OVERHEAD = `skill:${JSON.stringify(["url", ""])}`.length;
const MAX_URL_LENGTH = 500 - URL_ID_OVERHEAD;

function toListingForIndex(raw) {
  const checked = checkListing(raw);
  assert.notEqual(checked, null, "expected checkListing to accept fixture");
  return {
    name: checked.name,
    listingUrl: checked.listingUrl,
    sources: [checked.source],
    ...(checked.description === undefined
      ? {}
      : { description: checked.description }),
    ...(checked.provider === undefined ? {} : { provider: checked.provider }),
    ...(checked.repo === undefined ? {} : { repo: checked.repo }),
    ...(checked.path === undefined ? {} : { path: checked.path }),
    ...(checked.sourceVersion === undefined
      ? {}
      : { version: checked.sourceVersion }),
    ...(checked.tags === undefined ? {} : { tags: checked.tags }),
    ...(checked.categories === undefined
      ? {}
      : { categories: checked.categories }),
  };
}

function rawListing(overrides = {}) {
  return {
    source: "catalog.test",
    name: "Sample Skill",
    listingUrl: "https://catalog.test/skills/sample",
    scores: [],
    ...overrides,
  };
}

test("accepts checkListing URL identities at exact 500-char limit and rejects 501-char identities", () => {
  const prefix = "https://catalog.test/skills/";
  const exactUrlA =
    prefix + "a".repeat(MAX_URL_LENGTH - prefix.length - 1) + "1";
  const exactUrlB =
    prefix + "a".repeat(MAX_URL_LENGTH - prefix.length - 1) + "2";
  const exactA = toListingForIndex(rawListing({ listingUrl: exactUrlA }));
  const exactB = toListingForIndex(rawListing({ listingUrl: exactUrlB }));

  const resA = tryEntryFromListing(exactA, { mayBeSaved: true });
  const resB = tryEntryFromListing(exactB, { mayBeSaved: true });
  assert.equal(resA.ok, true);
  assert.equal(resB.ok, true);
  assert.equal(resA.entry.id.length, 500);
  assert.equal(resB.entry.id.length, 500);
  assert.notEqual(resA.entry.id, resB.entry.id);
  assert.equal(resA.entry.id, `skill:${JSON.stringify(["url", exactUrlA])}`);
  assert.equal(resB.entry.id, `skill:${JSON.stringify(["url", exactUrlB])}`);
  assert.deepEqual(entryFromListing(exactA, { mayBeSaved: true }), resA.entry);

  const longPrefix = prefix + "p".repeat(MAX_URL_LENGTH - prefix.length);
  const overUrlA = longPrefix + "a";
  const overUrlB = longPrefix + "b";
  for (const listingUrl of [overUrlA, overUrlB]) {
    const listing = toListingForIndex(rawListing({ listingUrl }));
    const result = tryEntryFromListing(listing, { mayBeSaved: true });
    assert.equal(result.ok, false);
    assert.equal(result.rejection.kind, "identity");
    assert.equal(result.rejection.field, "id");
    assert.equal(result.rejection.limit, 500);
    assert.equal(result.rejection.actual, 501);
    assert.match(result.rejection.message, /id/);
    assert.throws(
      () => entryFromListing(listing, { mayBeSaved: true }),
      (error) => error instanceof TypeError && /\bid\b/.test(error.message),
    );
  }
});

test("keeps exact folder identities intact even when listingUrl exceeds the URL ID limit", () => {
  const longUrl = "https://catalog.test/" + "u".repeat(MAX_URL_LENGTH + 40);
  const withFolder = toListingForIndex(
    rawListing({
      listingUrl: longUrl,
      repo: "github.com/example-org/example-repo",
      path: "Skills/PDF-Tools",
    }),
  );
  const withRootFolder = toListingForIndex(
    rawListing({
      listingUrl: longUrl,
      repo: "github.com/example-org/example-repo",
      path: ".",
    }),
  );

  const folderResult = tryEntryFromListing(withFolder, { mayBeSaved: true });
  assert.equal(folderResult.ok, true);
  assert.equal(
    folderResult.entry.id,
    `skill:${JSON.stringify(["repo", "github.com/example-org/example-repo", "Skills/PDF-Tools"])}`,
  );
  assert.deepEqual(checkIndexEntry(folderResult.entry), folderResult.entry);

  const rootResult = tryEntryFromListing(withRootFolder, { mayBeSaved: true });
  assert.equal(rootResult.ok, true);
  assert.equal(
    rootResult.entry.id,
    `skill:${JSON.stringify(["repo", "github.com/example-org/example-repo", "."])}`,
  );
  assert.deepEqual(checkIndexEntry(rootResult.entry), rootResult.entry);
});

test("distinguishes tag count overflow from identity rejection on checkListing output", () => {
  const twentyTags = Array.from({ length: 20 }, (_, i) => `tag-${i + 1}`);
  const twentyOneTags = [...twentyTags, "tag-21"];

  const atLimit = toListingForIndex(rawListing({ tags: twentyTags }));
  const accepted = tryEntryFromListing(atLimit, { mayBeSaved: true });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.entry.sourceTags, twentyTags);

  const overLimit = toListingForIndex(rawListing({ tags: twentyOneTags }));
  const rejected = tryEntryFromListing(overLimit, { mayBeSaved: true });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.rejection.kind, "metadata");
  assert.equal(rejected.rejection.field, "sourceTags");
  assert.equal(rejected.rejection.limit, 20);
  assert.equal(rejected.rejection.actual, 21);
  assert.equal(rejected.rejection.index, undefined);
  assert.match(rejected.rejection.message, /sourceTags/);
  assert.throws(
    () => entryFromListing(overLimit, { mayBeSaved: true }),
    (error) => error instanceof TypeError && /sourceTags/.test(error.message),
  );
});

test("distinguishes category length overflow from identity rejection on checkListing output", () => {
  const maxCategory = "c".repeat(120);
  const overCategory = "c".repeat(121);

  const atLimit = toListingForIndex(rawListing({ categories: [maxCategory] }));
  const accepted = tryEntryFromListing(atLimit, { mayBeSaved: true });
  assert.equal(accepted.ok, true);
  assert.deepEqual(accepted.entry.sourceCategories, [maxCategory]);
  assert.equal(accepted.entry.category, undefined);

  const overLimit = toListingForIndex(
    rawListing({ categories: ["documents-and-files", overCategory] }),
  );
  const rejected = tryEntryFromListing(overLimit, { mayBeSaved: true });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.rejection.kind, "metadata");
  assert.equal(rejected.rejection.field, "sourceCategories");
  assert.equal(rejected.rejection.limit, 120);
  assert.equal(rejected.rejection.actual, 121);
  assert.equal(rejected.rejection.index, 1);
  assert.match(rejected.rejection.message, /sourceCategories\[1\]/);
  assert.throws(
    () => entryFromListing(overLimit, { mayBeSaved: true }),
    (error) =>
      error instanceof TypeError && /sourceCategories\[1\]/.test(error.message),
  );
});

test("reports identity before optional metadata overflow and lets a batch continue", () => {
  const overUrl = "https://catalog.test/" + "z".repeat(MAX_URL_LENGTH + 10);
  const batch = [
    toListingForIndex(
      rawListing({
        name: "Both Bad",
        listingUrl: overUrl,
        tags: Array.from({ length: 21 }, (_, i) => `t${i}`),
      }),
    ),
    toListingForIndex(
      rawListing({
        name: "Good One",
        listingUrl: "https://catalog.test/skills/good-one",
        repo: "github.com/example-org/good-repo",
        path: "skills/GoodOne",
      }),
    ),
    toListingForIndex(
      rawListing({
        name: "Too Many Tags",
        listingUrl: "https://catalog.test/skills/too-many-tags",
        tags: Array.from({ length: 22 }, (_, i) => `t${i}`),
      }),
    ),
    toListingForIndex(
      rawListing({
        name: "Good Two",
        listingUrl: "https://catalog.test/skills/good-two",
        categories: ["testing-and-quality"],
      }),
    ),
  ];

  const entries = [];
  const identityRejections = [];
  const metadataRejections = [];
  for (const listing of batch) {
    const result = tryEntryFromListing(listing, { mayBeSaved: false });
    if (result.ok) {
      entries.push(result.entry);
    } else if (result.rejection.kind === "identity") {
      identityRejections.push(result.rejection);
    } else {
      metadataRejections.push(result.rejection);
    }
  }

  assert.equal(entries.length, 2);
  assert.equal(
    entries[0].id,
    `skill:${JSON.stringify(["repo", "github.com/example-org/good-repo", "skills/GoodOne"])}`,
  );
  assert.equal(
    entries[1].id,
    `skill:${JSON.stringify(["url", "https://catalog.test/skills/good-two"])}`,
  );
  assert.equal(identityRejections.length, 1);
  assert.equal(identityRejections[0].field, "id");
  assert.equal(identityRejections[0].limit, 500);
  assert.equal(metadataRejections.length, 1);
  assert.equal(metadataRejections[0].kind, "metadata");
  assert.equal(metadataRejections[0].field, "sourceTags");
  assert.equal(metadataRejections[0].limit, 20);
  assert.equal(metadataRejections[0].actual, 22);
});

test("reports sources overflow as metadata and invalid shapes as invalid", () => {
  const manySources = tryEntryFromListing(
    {
      name: "Many sources",
      listingUrl: "https://catalog.test/skills/many",
      sources: Array.from({ length: 21 }, (_, i) => `source-${i}`),
    },
    { mayBeSaved: true },
  );
  assert.equal(manySources.ok, false);
  assert.equal(manySources.rejection.kind, "metadata");
  assert.equal(manySources.rejection.field, "sources");
  assert.equal(manySources.rejection.limit, 20);
  assert.equal(manySources.rejection.actual, 21);

  const blankName = tryEntryFromListing(
    {
      name: "   ",
      listingUrl: "https://catalog.test/skills/blank",
      sources: ["catalog.test"],
    },
    { mayBeSaved: true },
  );
  assert.equal(blankName.ok, false);
  assert.equal(blankName.rejection.kind, "invalid");
  assert.equal(blankName.rejection.field, "name");

  const sparseTags = tryEntryFromListing(
    {
      name: "Sparse tags",
      listingUrl: "https://catalog.test/skills/sparse",
      sources: ["catalog.test"],
      tags: ["ok", , "x".repeat(121)],
    },
    { mayBeSaved: true },
  );
  assert.equal(sparseTags.ok, false);
  assert.equal(sparseTags.rejection.kind, "invalid");
  assert.equal(sparseTags.rejection.field, "sourceTags");
});
