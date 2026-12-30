import assert from "node:assert/strict";
import test from "node:test";
import { entryFromListing } from "../packages/core/src/index-entry.ts";

const character = "🧵";
const fields = [
  ["name", 200],
  ["description", 2000],
  ["provider", 120],
  ["version", 120],
];

function listingWith(field, value) {
  return {
    name: "n",
    listingUrl: "https://catalog.test/item",
    sources: ["catalog"],
    [field]: value,
  };
}

function outputValue(entry, field) {
  return field === "provider" ? entry.provider?.value : entry[field];
}

test("shortens listing display fields without splitting supplementary characters", () => {
  for (const [field, max] of fields) {
    const cases = [
      [
        `${"a".repeat(max - 2)}${character}tail`,
        `${"a".repeat(max - 2)}${character}`,
      ],
      [`${"a".repeat(max - 1)}${character}tail`, "a".repeat(max - 1)],
      [`${"a".repeat(max)}${character}tail`, "a".repeat(max)],
    ];

    for (const [input, expected] of cases) {
      const entry = entryFromListing(listingWith(field, input), {
        mayBeSaved: false,
      });
      assert.equal(outputValue(entry, field), expected, `${field} cutoff`);
      assert.ok(!outputValue(entry, field)?.includes("\uFFFD"));

      const roundTripped = JSON.parse(JSON.stringify(entry));
      assert.equal(outputValue(roundTripped, field), expected, `${field} JSON`);
      if (field === "provider")
        assert.equal(roundTripped.provider.origin, "stated");
      assert.equal(roundTripped.private, false);
      assert.equal(roundTripped.mayBeSaved, false);
    }
  }
});

test("keeps listing identities and labels unchanged while shortening display text", () => {
  const listing = {
    name: `${"x".repeat(200)}${character}`,
    listingUrl: `https://catalog.test/${character}${"u".repeat(80)}`,
    repo: `org/${character}${"r".repeat(30)}`,
    path: `skills/${character}${"p".repeat(30)}`,
    sources: ["catalog"],
    tags: [character],
    categories: ["security"],
    description: "description",
  };
  const entry = entryFromListing(listing, { mayBeSaved: true, private: true });
  const roundTripped = JSON.parse(JSON.stringify(entry));

  assert.equal(
    roundTripped.id,
    `skill:${JSON.stringify(["repo", listing.repo, listing.path])}`,
  );
  assert.deepEqual(roundTripped.sourceTags, listing.tags);
  assert.deepEqual(roundTripped.sourceCategories, listing.categories);
  assert.deepEqual(roundTripped.category, {
    value: "security",
    origin: "stated",
  });
  assert.equal(roundTripped.name, "x".repeat(200));
  assert.equal(roundTripped.private, true);
  assert.equal(roundTripped.mayBeSaved, true);
});
