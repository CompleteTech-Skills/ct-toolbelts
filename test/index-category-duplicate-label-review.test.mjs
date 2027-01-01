import assert from "node:assert/strict";
import test from "node:test";
import { reviewRepeatedCategoryLabels } from "../packages/core/src/index-repeated-category-review.ts";

const listing = (categories) => ({
  name: "Synthetic listing",
  listingUrl: "https://catalog.test/synthetic",
  sources: ["synthetic-catalog"],
  categories,
});

const review = (categories) =>
  reviewRepeatedCategoryLabels(listing(categories), { mayBeSaved: true });

test("reports repeated labels separately from distinct recognized categories", () => {
  const repeated = review(["security", "security"]);
  assert.equal(repeated.reason, "repeated-identical-labels");
  assert.deepEqual(repeated.labels, [
    { position: 0, label: "security", kind: "recognized-category" },
    { position: 1, label: "security", kind: "recognized-category" },
  ]);
  assert.equal(repeated.storedCategory, null);
  assert.equal(repeated.storedCategoryOrigin, null);

  const distinct = review(["security", "testing-and-quality"]);
  assert.equal(distinct.reason, "several-recognized-categories");
  assert.deepEqual(
    distinct.labels.map(({ position, label }) => [position, label]),
    [
      [0, "security"],
      [1, "testing-and-quality"],
    ],
  );
  assert.equal(distinct.storedCategory, null);
});

test("preserves case variation and identifies unfamiliar and mixed labels", () => {
  const caseVariation = review(["security", "Security"]);
  assert.equal(caseVariation.reason, "mixed-labels");
  assert.deepEqual(caseVariation.labels, [
    { position: 0, label: "security", kind: "recognized-category" },
    { position: 1, label: "Security", kind: "unfamiliar" },
  ]);

  assert.equal(
    review(["custom-one", "custom-two"]).reason,
    "unfamiliar-labels",
  );
  const mixed = review([
    "custom-site-category",
    "security",
    "custom-site-category",
  ]);
  assert.equal(mixed.reason, "mixed-labels");
  assert.deepEqual(
    mixed.labels.map((item) => item.position),
    [0, 1, 2],
  );
  assert.equal(mixed.storedCategory, null);
  assert.equal(mixed.storedCategoryOrigin, null);
});

test("reports other and a single stated category as stored by entryFromListing", () => {
  const other = review(["other"]);
  assert.equal(other.reason, "only-other");
  assert.equal(other.storedCategory, null);

  const single = review(["security"]);
  assert.equal(single.reason, "single-recognized-label");
  assert.equal(single.storedCategory, "security");
  assert.equal(single.storedCategoryOrigin, "stated");
});

test("shows source correction down to one label without selecting it", () => {
  const before = review(["security", "security"]);
  const after = review(["security"]);
  assert.equal(before.storedCategory, null);
  assert.equal(after.storedCategory, "security");
  assert.equal(after.storedCategoryOrigin, "stated");
  assert.deepEqual(after.labels, [
    { position: 0, label: "security", kind: "recognized-category" },
  ]);
});
