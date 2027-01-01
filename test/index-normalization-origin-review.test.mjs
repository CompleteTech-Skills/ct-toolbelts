import assert from "node:assert/strict";
import test from "node:test";
import { reviewIndexNormalizationOriginChange } from "../packages/core/src/index-normalization-origin-review.ts";

const listing = (overrides = {}) => ({
  name: "Synthetic skill",
  listingUrl: "https://catalog.test/synthetic",
  repo: "example-org/repo",
  path: "skills/synthetic",
  sources: ["catalog-a"],
  ...overrides,
});

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: `skill:${JSON.stringify(["repo", "example-org/repo", "skills/synthetic"])}`,
  name: "Synthetic skill",
  kind: marked("skill"),
  sources: marked(["catalog-a"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("finds changed source tails when long descriptions retain the same prefix", () => {
  const prefix = "d".repeat(2000);
  const before = listing({ description: `${prefix}old tail` });
  const after = listing({ description: `${prefix}new tail` });
  const report = reviewIndexNormalizationOriginChange(before, after);

  assert.equal(report.status, "compared");
  assert.deepEqual(report.sourceDataChangedFields, ["description"]);
  assert.deepEqual(report.newlyShortenedFields, []);
  assert.equal(
    report.before.fields.find((field) => field.field === "description").status,
    "shortened",
  );
  assert.deepEqual(report.provenanceDiff.values, {});
  assert.deepEqual(report.provenanceDiff.origins, {});
  assert.ok(!JSON.stringify(report).includes("old tail"));
  assert.ok(!JSON.stringify(report).includes("new tail"));
});

test("reports source list changes as represented value changes", () => {
  const report = reviewIndexNormalizationOriginChange(
    listing({ sources: ["catalog-a"] }),
    listing({ sources: ["catalog-b"] }),
  );

  assert.deepEqual(report.sourceDataChangedFields, ["sources"]);
  assert.deepEqual(report.provenanceDiff.values, {
    sources: { added: ["catalog-b"], removed: ["catalog-a"] },
  });
});

test("shows a previously omitted provider becoming representable", () => {
  const report = reviewIndexNormalizationOriginChange(
    listing({ provider: "   " }),
    listing({ provider: "Example Org" }),
  );

  assert.deepEqual(report.recoveredFields, ["provider"]);
  assert.deepEqual(report.statusChanges, [
    { field: "provider", from: "omitted", to: "preserved" },
  ]);
  assert.deepEqual(report.provenanceDiff.values, {
    provider: { added: "Example Org" },
  });
});

test("isolates a category attribution change when its represented value is stable", () => {
  const report = reviewIndexNormalizationOriginChange(
    listing({ categories: ["security"] }),
    listing({ categories: ["security"] }),
    {
      entries: {
        before: entry({ category: marked("security", "worked-out") }),
        after: entry({ category: marked("security", "stated") }),
      },
    },
  );

  assert.deepEqual(report.sourceDataChangedFields, []);
  assert.deepEqual(report.provenanceDiff.values, {});
  assert.deepEqual(report.provenanceDiff.origins, {
    category: { from: "worked-out", to: "stated" },
  });
});

test("does not call two rejected listings equivalent", () => {
  const report = reviewIndexNormalizationOriginChange(
    listing({ name: "" }),
    listing({ name: "" }),
  );

  assert.equal(report.status, "not-comparable");
  assert.equal(report.before.converted, false);
  assert.equal(report.after.converted, false);
  assert.equal(report.provenanceDiff, undefined);
});
