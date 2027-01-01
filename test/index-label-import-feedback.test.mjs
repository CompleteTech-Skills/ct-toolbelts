import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseMergedIndexLabels } from "../packages/core/src/index-label-import-feedback.ts";
import { mergedSkillToListing } from "../packages/core/src/index-search-batches.ts";

function merged(listings) {
  return {
    id: "listing-example",
    name: "example",
    origin: { repo: "github.com/example/skills", path: "skill" },
    foundOn: [...new Set(listings.map((item) => item.source))],
    listings,
  };
}

function source(source, overrides = {}) {
  return {
    source,
    name: "example",
    listingUrl: `https://${source}.example/skill`,
    scores: [],
    ...overrides,
  };
}

test("accepts exact length and distinct count boundaries and preserves conversion", () => {
  const labels = Array.from({ length: 20 }, (_, index) =>
    index === 19 ? "x".repeat(120) : `label-${index}`,
  );
  const input = merged([source("alpha", { tags: labels })]);
  const snapshot = structuredClone(input);

  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, true);
  assert.deepEqual(
    feedback.fields.map((field) => field.distinctCount),
    [20, 0],
  );
  assert.deepEqual(feedback.listing, mergedSkillToListing(input));
  assert.deepEqual(input, snapshot);
});

test("reports overlong trimmed labels with source and original position", () => {
  const input = merged([
    source("alpha", { tags: ["ok", ` ${"x".repeat(121)} `] }),
  ]);
  const [tags] = diagnoseMergedIndexLabels(input).fields;

  assert.equal(tags.fits, false);
  assert.deepEqual(tags.reasons, ["label-too-long"]);
  assert.deepEqual(tags.overlong, [
    {
      source: "alpha",
      listingUrl: "https://alpha.example/skill",
      position: 1,
      original: ` ${"x".repeat(121)} `,
      label: "x".repeat(121),
    },
  ]);
});

test("counts combined labels across overlapping sites after trimming duplicates", () => {
  const labels = Array.from({ length: 20 }, (_, index) => `label-${index}`);
  const input = merged([
    source("alpha", { tags: [...labels.slice(0, 11), " shared "] }),
    source("beta", { tags: [...labels.slice(11), "shared", "extra"] }),
  ]);
  const [tags] = diagnoseMergedIndexLabels(input).fields;

  assert.equal(tags.fits, false);
  assert.deepEqual(tags.reasons, ["too-many-labels"]);
  assert.equal(tags.distinctCount, 22);
  assert.deepEqual(
    tags.repeated.map((item) => [item.source, item.position]),
    [
      ["alpha", 11],
      ["beta", 9],
    ],
  );
});

test("identifies every distinct label position causing the count limit", () => {
  const labels = Array.from({ length: 21 }, (_, index) => `tag-${index}`);
  const input = merged([source("alpha", { tags: labels })]);
  const [tags] = diagnoseMergedIndexLabels(input).fields;

  assert.equal(tags.fits, false);
  assert.equal(tags.distinctCount, 21);
  assert.deepEqual(tags.reasons, ["too-many-labels"]);
  assert.deepEqual(
    tags.distinctLabels.map(({ label, positions }) => [
      label,
      positions.map(({ source, listingUrl, position, original }) => [
        source,
        listingUrl,
        position,
        original,
      ]),
    ]),
    labels.map((label, position) => [
      label,
      [["alpha", "https://alpha.example/skill", position, label]],
    ]),
  );
});

test("reports both fields and recognizes repeated labels that fit after trimming", () => {
  const labels = Array.from({ length: 21 }, (_, index) => `tag-${index}`);
  const categories = Array.from(
    { length: 21 },
    (_, index) => `category-${index}`,
  );
  const input = merged([
    source("alpha", { tags: [...labels, " shared "] }),
    source("beta", { tags: ["shared"], categories }),
  ]);
  const feedback = diagnoseMergedIndexLabels(input);

  assert.equal(feedback.fits, false);
  assert.deepEqual(
    feedback.fields.map((field) => field.reasons),
    [["too-many-labels"], ["too-many-labels"]],
  );

  const repeatedOnly = merged([
    source("alpha", { tags: [" docs ", "docs"] }),
    source("beta", { tags: ["docs", "testing"] }),
  ]);
  const repeatedFeedback = diagnoseMergedIndexLabels(repeatedOnly);
  assert.equal(repeatedFeedback.fits, true);
  assert.equal(repeatedFeedback.fields[0].distinctCount, 2);
  assert.deepEqual(
    repeatedFeedback.fields[0].repeated.map((item) => item.source),
    ["alpha", "alpha", "beta"],
  );
  assert.deepEqual(
    repeatedFeedback.listing,
    mergedSkillToListing(repeatedOnly),
  );
});

test("a corrected replay fits and uses the unchanged batch conversion", () => {
  const input = merged([
    source("alpha", { tags: Array.from({ length: 21 }, (_, i) => `tag-${i}`) }),
    source("beta", { tags: ["shared"] }),
  ]);
  assert.equal(diagnoseMergedIndexLabels(input).fits, false);

  input.listings[0].tags = input.listings[0].tags.slice(0, 20);
  input.listings[1].tags = ["tag-0"];
  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, true);
  assert.deepEqual(feedback.listing, mergedSkillToListing(input));
  assert.deepEqual(feedback.listing?.sources, ["alpha", "beta"]);
});
