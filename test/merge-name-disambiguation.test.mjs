import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { disambiguateMergedListingNames } from "../packages/core/src/merge-name-disambiguation.ts";

const listing = (
  source,
  path,
  repo = "github.com/example/skills",
  extra = {},
) => ({
  source,
  name: "shared-skill",
  listingUrl: `https://${source}.example/skill`,
  repo,
  path,
  ...extra,
});

const labelsByPath = (results) =>
  Object.fromEntries(
    results.map((result) => [result.origin?.path ?? result.id, result.label]),
  );

test("uses the shortest distinguishing suffix for sibling folders and preserves merged data", () => {
  const merged = mergeListings([
    listing("one", "teams/alpha/shared-skill", undefined, {
      description: "full preserved detail",
    }),
    listing("two", "teams/beta/shared-skill"),
    listing("also-one", "teams/alpha/shared-skill"),
  ]);
  const explained = disambiguateMergedListingNames(merged);

  assert.deepEqual(labelsByPath(explained), {
    "teams/alpha/shared-skill": "shared-skill — alpha/shared-skill",
    "teams/beta/shared-skill": "shared-skill — beta/shared-skill",
  });
  const first = explained.find((item) => item.foundOn.includes("one"));
  assert.deepEqual(first, {
    ...merged.find((item) => item.foundOn.includes("one")),
    label: "shared-skill — alpha/shared-skill",
    disambiguation: "origin",
  });
  assert.equal(
    first.listings.find((item) => item.source === "one").description,
    "full preserved detail",
  );
});

test("keeps suffix-related paths distinct and includes repository when paths coincide", () => {
  const merged = mergeListings([
    listing("nested", "group/tool"),
    listing("rootish", "tool"),
    listing("other-repo", "tool", "github.com/other/skills"),
  ]);
  const explained = disambiguateMergedListingNames(merged);
  const labels = explained.map((item) => item.label);

  assert.equal(new Set(labels).size, 3);
  assert.ok(labels.includes("shared-skill — group/tool"));
  assert.ok(labels.includes("shared-skill — tool (github.com/example/skills)"));
  assert.ok(labels.includes("shared-skill — tool (github.com/other/skills)"));
});

test("renders repository root origins explicitly and keeps path case significant", () => {
  const merged = mergeListings([
    listing("root", "."),
    listing("upper", "Skills/shared-skill"),
    listing("lower", "skills/shared-skill"),
  ]);
  const explained = disambiguateMergedListingNames(merged);

  assert.deepEqual(labelsByPath(explained), {
    ".": "shared-skill — (repository root)",
    "Skills/shared-skill": "shared-skill — Skills/shared-skill",
    "skills/shared-skill": "shared-skill — skills/shared-skill",
  });
});

test("marks unresolved listings uncertain and retains their identifiers and source lists", () => {
  const merged = mergeListings([
    listing("known", "known/shared-skill"),
    {
      source: "site-a",
      name: "shared-skill",
      listingUrl: "https://site-a.example/a",
      contentHash: "unmatched-content",
    },
    {
      source: "site-b",
      name: "shared-skill",
      listingUrl: "https://site-b.example/b",
      contentHash: "unmatched-content",
    },
  ]);
  const explained = disambiguateMergedListingNames(merged);
  const unresolved = explained.find((item) => item.foundOn.includes("site-a"));

  assert.ok(unresolved);
  assert.equal(unresolved.disambiguation, "uncertain");
  assert.match(unresolved.label, /uncertain origin/);
  assert.match(unresolved.label, new RegExp(unresolved.id));
  assert.deepEqual(unresolved.foundOn, ["site-a", "site-b"]);
  assert.deepEqual(
    unresolved.listings.map((item) => item.source),
    ["site-a", "site-b"],
  );
});

test("labels and merged identities stay stable under input permutation", () => {
  const input = [
    listing("site-a", "group/alpha"),
    listing("site-b", "group/beta"),
    {
      source: "unknown",
      name: "shared-skill",
      listingUrl: "https://unknown.example/skill",
    },
  ];
  const first = mergeListings(input);
  const firstExplained = disambiguateMergedListingNames(first);
  const reversed = mergeListings([...input].reverse());
  const reversedExplained = disambiguateMergedListingNames(reversed);

  assert.deepEqual(reversed, first);
  assert.deepEqual(reversedExplained, firstExplained);
  assert.deepEqual(
    firstExplained.map(({ id }) => id),
    first.map(({ id }) => id),
  );
});
