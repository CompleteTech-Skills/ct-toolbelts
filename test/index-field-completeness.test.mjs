import assert from "node:assert/strict";
import test from "node:test";
import { reportIndexFieldCompleteness } from "../packages/core/src/index-field-completeness.ts";

const listing = (overrides = {}) => ({
  name: "alpha",
  listingUrl: "https://example.test/alpha",
  sources: ["catalog-a"],
  description: "Converts a PDF to text for document search.",
  provider: "Example",
  repo: "example/alpha",
  path: "skills/alpha",
  version: "1.2.3",
  tags: ["pdf"],
  categories: ["documents-and-files"],
  ...overrides,
});

test("reports absent, preserved, inferred, and unrepresented fields separately", () => {
  const report = reportIndexFieldCompleteness([
    listing({
      name: "beta",
      listingUrl: "https://example.test/beta",
      sources: ["catalog-b"],
      description: `Converts a PDF to text. ${"x".repeat(2000)}`,
      provider: undefined,
      version: undefined,
      categories: ["other"],
      tags: undefined,
      repo: undefined,
      path: undefined,
    }),
  ]);

  assert.equal(report.reviewedListings, 1);
  assert.equal(
    report.listings[0].reference,
    'skill:["url","https://example.test/beta"]',
  );
  assert.deepEqual(report.listings[0].absentAtSource, [
    "provider",
    "repo",
    "path",
    "version",
    "tags",
  ]);
  assert.ok(report.listings[0].preservedStated.includes("categories"));
  assert.ok(report.listings[0].suppliedByInference.includes("tasks"));
  assert.ok(report.listings[0].unrepresentedStated.includes("description"));
  assert.equal(report.counts.absentAtSource, 5);
  assert.ok(report.counts.suppliedByInference >= 2);
  assert.equal(report.counts.unrepresentedStated, 1);
});

test("retains explicit other as a source category and distinguishes missing category", () => {
  const [explicit, missing] = reportIndexFieldCompleteness([
    listing({
      name: "thermostat",
      description: "Controls a room thermostat.",
      categories: ["other"],
    }),
    listing({
      name: "thermostat",
      listingUrl: "https://example.test/no-category",
      description: "Controls a room thermostat.",
      categories: undefined,
    }),
  ]).listings;

  assert.ok(explicit.preservedStated.includes("categories"));
  assert.ok(!explicit.absentAtSource.includes("categories"));
  assert.ok(missing.absentAtSource.includes("categories"));
});

test("handles several tasks per entry and optional fields", () => {
  const result = reportIndexFieldCompleteness([
    listing({
      description:
        "Converts a PDF to text. Extracts tables from a PDF for analysis.",
      categories: undefined,
      tags: undefined,
      provider: undefined,
      repo: undefined,
      path: undefined,
      version: undefined,
    }),
  ]).listings[0];

  assert.ok(result.suppliedByInference.includes("tasks"));
  assert.deepEqual(result.inferredValues.tasks, [
    { verb: "convert", object: "a PDF to text" },
    { verb: "extract", object: "tables from a PDF for analysis" },
  ]);
  assert.ok(result.absentAtSource.includes("categories"));
  assert.ok(!result.unrepresentedStated.includes("categories"));
});

test("batch order does not change per-reference completeness or totals", () => {
  const listings = [
    listing(),
    listing({
      name: "vague",
      listingUrl: "https://example.test/vague",
      description: undefined,
      categories: undefined,
      tags: undefined,
      provider: undefined,
      repo: undefined,
      path: undefined,
      version: undefined,
    }),
  ];
  const summarize = (items) => {
    const report = reportIndexFieldCompleteness(items);
    return {
      counts: report.counts,
      rows: report.listings
        .map(({ reference, ...fields }) => [reference, fields])
        .sort(([a], [b]) => a.localeCompare(b)),
    };
  };
  assert.deepEqual(summarize(listings), summarize([...listings].reverse()));
});
