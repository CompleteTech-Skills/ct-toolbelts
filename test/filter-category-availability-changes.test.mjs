import assert from "node:assert/strict";
import test from "node:test";
import { compareCategoryAvailabilityChanges } from "../packages/picker/src/category-availability-changes.ts";

function entry(id, category, options = {}) {
  return {
    id,
    name: id,
    kind: { value: options.kind ?? "skill", origin: "stated" },
    category: { value: category, origin: options.origin ?? "stated" },
    tasks: {
      value: options.tasks ?? [{ verb: "check", object: "site" }],
      origin: "stated",
    },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

const constraints = { task: "check site", kind: "skill" };

test("announces an inferred category replaced by a stated category", () => {
  const previous = [entry("x", "security", { origin: "worked-out" })];
  const current = [entry("x", "security", { origin: "stated" })];

  const result = compareCategoryAvailabilityChanges(previous, current, {
    filters: constraints,
    previousQuery: "check site",
    currentQuery: "check site",
  });

  assert.deepEqual(result.changes, [
    {
      category: "security",
      previousCount: 1,
      currentCount: 1,
      change: "evidence-became-stated",
      previousWorkedOutCount: 1,
      currentWorkedOutCount: 0,
    },
  ]);
  assert.match(result.announcement, /security.*stated/);
});

test("announces simultaneous category arrival and departure at the same total count", () => {
  const previous = [entry("a", "security")];
  const current = [entry("b", "documents-and-files")];

  const result = compareCategoryAvailabilityChanges(previous, current, {
    filters: constraints,
    previousQuery: "check site",
    currentQuery: "check site",
  });

  assert.deepEqual(result.changes, [
    {
      category: "security",
      previousCount: 1,
      currentCount: 0,
      change: "became-empty",
      previousWorkedOutCount: 0,
      currentWorkedOutCount: 0,
    },
    {
      category: "documents-and-files",
      previousCount: 0,
      currentCount: 1,
      change: "became-available",
      previousWorkedOutCount: 0,
      currentWorkedOutCount: 0,
    },
  ]);
  assert.equal(result.previousTotal, 1);
  assert.equal(result.currentTotal, 1);
});

test("keeps a selected empty category and exposes its keyboard recovery action", () => {
  const result = compareCategoryAvailabilityChanges(
    [entry("a", "security")],
    [entry("b", "documents-and-files")],
    {
      filters: { ...constraints, category: "security" },
      previousQuery: "check site",
      currentQuery: "check site",
      selectedCategory: "security",
    },
  );

  assert.equal(result.selectedCategory, "security");
  assert.equal(result.selectedCategoryCount, 0);
  assert.deepEqual(result.recoveryActions, [
    {
      filter: "category",
      found: 1,
      label: "Remove the category filter (1 result)",
    },
  ]);
});

test("starts a different query with a fresh baseline and ignores ordering changes", () => {
  const previous = [entry("a", "security"), entry("b", "other")];
  const reordered = [entry("b", "other"), entry("a", "security")];
  const result = compareCategoryAvailabilityChanges(previous, reordered, {
    filters: constraints,
    previousQuery: "first query",
    currentQuery: "different query",
  });
  const sameQuery = compareCategoryAvailabilityChanges(previous, reordered, {
    filters: constraints,
    previousQuery: "first query",
    currentQuery: "first query",
  });

  assert.equal(result.freshQuery, true);
  assert.deepEqual(result.changes, []);
  assert.equal(result.announcement, null);
  assert.equal(sameQuery.announcement, null);
});
