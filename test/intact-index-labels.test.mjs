import assert from "node:assert/strict";
import test from "node:test";
import {
  checkIndexEntry,
  entryFromListing,
} from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

const FIELD_SPECS = [
  { field: "name", max: 200, read: (entry) => entry.name },
  { field: "description", max: 2000, read: (entry) => entry.description },
  { field: "provider", max: 120, read: (entry) => entry.provider?.value },
  { field: "version", max: 120, read: (entry) => entry.version },
];

const ASTRAL = "𝄞";
const ASTRAL_EMOJI = "🧰";

function hasLoneSurrogate(text) {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function freezeDeep(value) {
  if (value === null || typeof value !== "object") return value;
  for (const key of Object.keys(value)) {
    freezeDeep(value[key]);
  }
  return Object.freeze(value);
}

function makeListing(overrides = {}) {
  return freezeDeep({
    name: "Synthetic Tool",
    listingUrl: "https://catalog.test/synthetic-tool",
    repo: "example-org/synthetic-tools",
    path: "skills/synthetic-tool",
    sources: ["synthetic-catalog"],
    categories: ["documents-and-files"],
    tags: ["synthetic", "unicode"],
    description: "Short synthetic description.",
    provider: "Synthetic Org",
    version: "1.0.0",
    ...overrides,
  });
}

function assertRoundTripWellFormed(entry) {
  const checked = checkIndexEntry(entry);
  assert.deepEqual(checked, entry);
  const serialized = JSON.stringify(checked);
  const parsed = JSON.parse(serialized);
  assert.deepEqual(checkIndexEntry(parsed), checked);
  for (const value of [
    checked.id,
    checked.name,
    checked.description,
    checked.version,
    checked.provider?.value,
  ]) {
    if (value !== undefined) {
      assert.equal(value.isWellFormed(), true);
      assert.equal(hasLoneSurrogate(value), false);
    }
  }
  return checked;
}

for (const { field, max, read } of FIELD_SPECS) {
  test(`${field}: keeps astral character just before cutoff (${max})`, () => {
    const prefix = "a".repeat(max - 2) + ASTRAL;
    assert.equal(prefix.length, max);
    const listing = makeListing({ [field]: `${prefix}tail` });
    const options = Object.freeze({ mayBeSaved: true, private: false });
    const entry = assertRoundTripWellFormed(entryFromListing(listing, options));
    const actual = read(entry);
    assert.equal(actual, prefix);
    assert.equal(actual.length, max);
    assert.equal(actual.endsWith(ASTRAL), true);
  });

  test(`${field}: drops astral character straddling cutoff (${max})`, () => {
    const prefix = "b".repeat(max - 1);
    const input = `${prefix}${ASTRAL_EMOJI}tail`;
    assert.equal(input.length, max + 5);
    const listing = makeListing({ [field]: input });
    const options = Object.freeze({ mayBeSaved: false, private: true });
    const entry = assertRoundTripWellFormed(entryFromListing(listing, options));
    const actual = read(entry);
    assert.equal(actual, prefix);
    assert.equal(actual.length, max - 1);
    assert.equal(entry.mayBeSaved, false);
    assert.equal(entry.private, true);
  });

  test(`${field}: omits astral character just after cutoff (${max})`, () => {
    const prefix = "c".repeat(max);
    const input = `${prefix}${ASTRAL}tail`;
    const listing = makeListing({ [field]: input });
    const options = Object.freeze({ mayBeSaved: true, private: true });
    const entry = assertRoundTripWellFormed(entryFromListing(listing, options));
    const actual = read(entry);
    assert.equal(actual, prefix);
    assert.equal(actual.length, max);
    assert.equal(entry.mayBeSaved, true);
    assert.equal(entry.private, true);
  });
}

test("leaves short unchanged listing with astral characters intact", () => {
  const listing = makeListing({
    name: `Binder ${ASTRAL_EMOJI} Helper`,
    description: `Processes synthetic files marked with ${ASTRAL} cleanly.`,
    provider: `Studio ${ASTRAL_EMOJI}`,
    version: `2.1.0-${ASTRAL}`,
    categories: ["documents-and-files"],
  });
  const options = Object.freeze({ mayBeSaved: true, private: false });
  const entry = assertRoundTripWellFormed(entryFromListing(listing, options));

  assert.equal(entry.name, listing.name);
  assert.equal(entry.description, listing.description);
  assert.equal(entry.provider.value, listing.provider);
  assert.equal(entry.provider.origin, "stated");
  assert.equal(entry.version, listing.version);
  assert.equal(
    entry.id,
    `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`,
  );
  assert.deepEqual(entry.category, {
    value: "documents-and-files",
    origin: "stated",
  });
  assert.deepEqual(entry.sourceCategories, ["documents-and-files"]);
  assert.deepEqual(entry.sourceTags, ["synthetic", "unicode"]);
  assert.deepEqual(entry.sources, {
    value: ["synthetic-catalog"],
    origin: "stated",
  });
  assert.equal(entry.mayBeSaved, true);
  assert.equal(entry.private, false);
});

test("preserves identifier, category provenance, and flags across all shortened fields", () => {
  const listing = makeListing({
    name: `Alpha ${"n".repeat(193)}${ASTRAL_EMOJI}overflow`,
    description: `Beta ${"d".repeat(1994)}${ASTRAL}overflow`,
    provider: `Gamma ${"p".repeat(113)}${ASTRAL_EMOJI}overflow`,
    version: `Delta ${"v".repeat(113)}${ASTRAL}overflow`,
    repo: "example-org/archive",
    path: "skills/gamma-tool",
    categories: ["testing-and-quality"],
    tags: ["check", "labels"],
  });
  const options = Object.freeze({ mayBeSaved: false, private: true });
  const entry = assertRoundTripWellFormed(entryFromListing(listing, options));

  assert.equal(
    entry.id,
    `skill:${JSON.stringify(["repo", "example-org/archive", "skills/gamma-tool"])}`,
  );
  assert.deepEqual(entry.category, {
    value: "testing-and-quality",
    origin: "stated",
  });
  assert.equal(entry.provider.origin, "stated");
  assert.equal(entry.sources.origin, "stated");
  assert.equal(entry.kind.origin, "stated");
  assert.equal(entry.mayBeSaved, false);
  assert.equal(entry.private, true);
  assert.equal(entry.name.length, 199);
  assert.equal(entry.description.length, 1999);
  assert.equal(entry.provider.value.length, 119);
  assert.equal(entry.version.length, 119);
});

test("shortened entries remain readable in local search results", () => {
  const shortListing = makeListing({
    name: `Atlas ${ASTRAL_EMOJI} Index`,
    description: `Quick synthetic lookup ${ASTRAL}.`,
    repo: "example-org/atlas",
    path: "skills/atlas",
  });
  const boundaryListing = makeListing({
    name: `Ledger ${"x".repeat(192)}${ASTRAL_EMOJI}tail`,
    description: `Summary ${"y".repeat(1991)}${ASTRAL}tail`,
    provider: `Maker ${"z".repeat(113)}${ASTRAL_EMOJI}tail`,
    version: `1.0-${"w".repeat(115)}${ASTRAL}tail`,
    repo: "example-org/ledger",
    path: "skills/ledger",
    categories: ["data-and-analysis"],
  });
  const shortEntry = assertRoundTripWellFormed(
    entryFromListing(shortListing, Object.freeze({ mayBeSaved: true })),
  );
  const boundaryEntry = assertRoundTripWellFormed(
    entryFromListing(
      boundaryListing,
      Object.freeze({ mayBeSaved: false, private: true }),
    ),
  );

  const shortSearch = searchIndex([shortEntry, boundaryEntry], {
    text: "atlas",
  });
  assert.equal(shortSearch.total, 1);
  assert.equal(shortSearch.hits[0].id, shortEntry.id);
  assert.equal(shortSearch.hits[0].line.isWellFormed(), true);
  assert.equal(hasLoneSurrogate(shortSearch.hits[0].line), false);
  assert.ok(shortSearch.hits[0].line.includes(ASTRAL_EMOJI));

  const boundarySearch = searchIndex([shortEntry, boundaryEntry], {
    text: "ledger",
  });
  assert.equal(boundarySearch.total, 1);
  assert.equal(boundarySearch.hits[0].id, boundaryEntry.id);
  assert.equal(boundarySearch.hits[0].line.isWellFormed(), true);
  assert.equal(hasLoneSurrogate(boundarySearch.hits[0].line), false);
  assert.ok(boundarySearch.hits[0].line.includes("Ledger"));
  assert.ok(boundarySearch.hits[0].line.includes("data-and-analysis"));
});

test("omits category provenance when categories are ambiguous or other", () => {
  for (const categories of [["other"], ["security", "other"], []]) {
    const listing = makeListing({
      name: `${"m".repeat(199)}${ASTRAL}end`,
      categories,
    });
    const entry = assertRoundTripWellFormed(
      entryFromListing(listing, Object.freeze({ mayBeSaved: true })),
    );
    assert.equal(entry.category, undefined);
    assert.deepEqual(entry.sourceCategories, categories);
    assert.equal(entry.name.length, 199);
  }
});
