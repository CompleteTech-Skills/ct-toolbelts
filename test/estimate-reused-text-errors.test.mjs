import test from "node:test";
import assert from "node:assert/strict";
import { reportEstimateReusedTextErrors } from "../packages/core/src/estimate-reused-text-errors.ts";

test("empty observations return no sources", () => {
  assert.deepEqual(reportEstimateReusedTextErrors([]), {
    items: [],
    sources: [],
  });
});

test("separates repeated identity from shared exact text and weights distinct texts equally", () => {
  // Labelled synthetic fixture: repeated same identity, shared text across IDs,
  // mixed known/missing readings, a measured zero, and equal-length distinct text.
  const result = reportEstimateReusedTextErrors([
    {
      id: "item-a",
      context: "abcd",
      measuredTokens: 3,
      source: "synthetic:alpha",
    },
    {
      id: "item-a",
      context: "abcd",
      measuredTokens: null,
      source: "synthetic:alpha",
    },
    {
      id: "item-a",
      context: "abcd",
      measuredTokens: 0,
      source: "synthetic:alpha",
    },
    {
      id: "item-b",
      context: "abcd",
      measuredTokens: 5,
      source: "synthetic:alpha",
    },
    {
      id: "item-c",
      context: "wxyz",
      measuredTokens: 1,
      source: "synthetic:alpha",
    },
    {
      id: "item-unicode",
      context: "😀é",
      measuredTokens: 0,
      source: "synthetic:alpha",
    },
  ]);

  const source = result.sources[0];
  assert.equal(result.items.length, 6);
  assert.equal(source.observationCount, 6);
  assert.equal(source.measuredCount, 5);
  assert.equal(source.missingCount, 1);
  assert.equal(source.observationCoverage, 5 / 6);
  assert.equal(source.observationMeanAbsoluteError, 8 / 5);
  assert.equal(source.distinctTextCount, 3);
  assert.equal(source.singleItemTextCount, 2);
  assert.equal(source.sharedItemTextCount, 1);
  assert.equal(source.textEqualCoverage, 11 / 12);
  assert.equal(source.textEqualMeanAbsoluteError, 10 / 9);

  assert.deepEqual(source.textGroups, [
    {
      itemCount: 2,
      observationCount: 4,
      measuredCount: 3,
      missingCount: 1,
      coverage: 3 / 4,
      meanAbsoluteError: 7 / 3,
    },
    {
      itemCount: 1,
      observationCount: 1,
      measuredCount: 1,
      missingCount: 0,
      coverage: 1,
      meanAbsoluteError: 0,
    },
    {
      itemCount: 1,
      observationCount: 1,
      measuredCount: 1,
      missingCount: 0,
      coverage: 1,
      meanAbsoluteError: 1,
    },
  ]);
  assert.equal(JSON.stringify(result).includes("abcd"), false);
  assert.equal(JSON.stringify(result).includes("wxyz"), false);
  assert.equal(JSON.stringify(result).includes("😀é"), false);
});

test("groups exact text only within a source and keeps missing-only text in coverage", () => {
  const result = reportEstimateReusedTextErrors([
    {
      id: "same-id",
      context: "same",
      measuredTokens: 1,
      source: "synthetic:a",
    },
    {
      id: "same-id",
      context: "same",
      measuredTokens: undefined,
      source: "synthetic:a",
    },
    {
      id: "same-id",
      context: "same",
      measuredTokens: 2,
      source: "synthetic:b",
    },
    {
      id: "unknown",
      context: "lost",
      measuredTokens: null,
      source: "synthetic:b",
    },
  ]);

  assert.equal(result.sources.length, 2);
  assert.equal(result.sources[0].distinctTextCount, 1);
  assert.equal(result.sources[0].textGroups[0].itemCount, 1);
  assert.equal(result.sources[0].textGroups[0].observationCount, 2);
  assert.equal(result.sources[1].distinctTextCount, 2);
  assert.equal(result.sources[1].textEqualCoverage, 0.5);
  assert.equal(result.sources[1].textEqualMeanAbsoluteError, 1);
  assert.equal(result.sources[1].observationCount, 2);
  assert.equal(result.sources[1].missingCount, 1);
});
