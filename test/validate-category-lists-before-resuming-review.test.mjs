import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { resumeCategoryReviewWorksheet } from "../packages/core/src/category-review-resume.ts";
import {
  exportCategoryReviewWorksheetText,
  importCategoryReviewWorksheetText,
} from "../packages/core/src/category-worksheet-text-transfer.ts";

function makeEntry(id, name, description = `Description for ${id}`) {
  return {
    id,
    name,
    description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function makePreviousPair(entries) {
  const pair = createCategoryReviewWorksheet(entries);
  pair.reviewers.reviewer1.items.forEach((item, index) => {
    item.category = CATEGORIES[index % CATEGORIES.length];
    item.reason =
      item.category === "other"
        ? `Reviewer 1 reason for ${item.id}`
        : `R1 note ${item.id}`;
  });
  pair.reviewers.reviewer2.items.forEach((item, index) => {
    item.category = CATEGORIES[(index + 3) % CATEGORIES.length];
    item.reason =
      item.category === "other"
        ? `Reviewer 2 reason for ${item.id}`
        : `R2 note ${item.id}`;
  });
  return pair;
}

function snapshotPair(pair) {
  return {
    categories: Array.isArray(pair.categories)
      ? Array.from({ length: pair.categories.length }, (_, i) => ({
          own: Object.hasOwn(pair.categories, i),
          value: pair.categories[i],
        }))
      : pair.categories,
    hasCategories: Object.hasOwn(pair, "categories"),
    reviewer1Items: structuredClone(pair.reviewers.reviewer1.items),
    reviewer2Items: structuredClone(pair.reviewers.reviewer2.items),
    reviewer1HasCategories: Object.hasOwn(
      pair.reviewers.reviewer1,
      "categories",
    ),
    reviewer2HasCategories: Object.hasOwn(
      pair.reviewers.reviewer2,
      "categories",
    ),
  };
}

function makeSparseHole() {
  const cats = [...CATEGORIES];
  delete cats[2];
  return cats;
}

function makeExplicitUndefined() {
  const cats = [...CATEGORIES];
  cats[2] = undefined;
  return cats;
}

function makeReordered() {
  const cats = [...CATEGORIES];
  [cats[0], cats[1]] = [cats[1], cats[0]];
  return cats;
}

function makeReplaced() {
  const cats = [...CATEGORIES];
  cats[0] = "not-a-category";
  return cats;
}

test("rejects missing slot, explicit undefined, reordered, replaced, and missing categories on pair and both reviewers without mutation", async (t) => {
  const entries = [
    makeEntry("skill:01", "alpha"),
    makeEntry("skill:02", "beta"),
  ];

  const invalidCases = [
    { name: "missing slot (hole)", build: makeSparseHole },
    { name: "explicit undefined", build: makeExplicitUndefined },
    { name: "reordered values", build: makeReordered },
    { name: "replaced value", build: makeReplaced },
    { name: "missing list property", build: () => undefined },
  ];

  const targets = [
    {
      label: "pair",
      apply: (pair, value) => {
        if (value === undefined) delete pair.categories;
        else pair.categories = value;
      },
      pattern: /previous worksheet has invalid categories/i,
    },
    {
      label: "reviewer1",
      apply: (pair, value) => {
        if (value === undefined) delete pair.reviewers.reviewer1.categories;
        else pair.reviewers.reviewer1.categories = value;
      },
      pattern: /previous reviewer1 has invalid categories/i,
    },
    {
      label: "reviewer2",
      apply: (pair, value) => {
        if (value === undefined) delete pair.reviewers.reviewer2.categories;
        else pair.reviewers.reviewer2.categories = value;
      },
      pattern: /previous reviewer2 has invalid categories/i,
    },
  ];

  for (const target of targets) {
    for (const invalidCase of invalidCases) {
      await t.test(`${target.label}: ${invalidCase.name}`, () => {
        const previous = makePreviousPair(entries);
        target.apply(previous, invalidCase.build());
        const before = snapshotPair(previous);

        assert.throws(
          () => resumeCategoryReviewWorksheet(entries, previous),
          (error) => {
            assert.ok(error instanceof TypeError);
            assert.match(error.message, target.pattern);
            return true;
          },
        );

        assert.deepEqual(snapshotPair(previous), before);
      });
    }
  }
});

test("rejects stale category list for only the second reviewer without altering either review", () => {
  const entries = [makeEntry("skill:a", "alpha"), makeEntry("skill:b", "beta")];
  const previous = makePreviousPair(entries);
  previous.reviewers.reviewer2.categories = CATEGORIES.slice(0, -1);

  const r1Before = structuredClone(previous.reviewers.reviewer1);
  const r2Before = structuredClone(previous.reviewers.reviewer2);
  const pairCatsBefore = [...previous.categories];

  assert.throws(
    () => resumeCategoryReviewWorksheet(entries, previous),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /previous reviewer2 has invalid categories/i);
      return true;
    },
  );

  assert.deepEqual(previous.categories, pairCatsBefore);
  assert.deepEqual(previous.reviewers.reviewer1, r1Before);
  assert.deepEqual(previous.reviewers.reviewer2, r2Before);
});

test("rejects missing pair list even when both reviewers have valid category lists", () => {
  const entries = [makeEntry("skill:a", "alpha")];
  const previous = makePreviousPair(entries);
  delete previous.categories;

  const r1Before = structuredClone(previous.reviewers.reviewer1);
  const r2Before = structuredClone(previous.reviewers.reviewer2);

  assert.throws(
    () => resumeCategoryReviewWorksheet(entries, previous),
    /previous worksheet has invalid categories/i,
  );

  assert.equal(Object.hasOwn(previous, "categories"), false);
  assert.deepEqual(previous.reviewers.reviewer1, r1Before);
  assert.deepEqual(previous.reviewers.reviewer2, r2Before);
});

test("correcting an invalid copy permits a clean retry", () => {
  const entries = [makeEntry("skill:a", "alpha"), makeEntry("skill:b", "beta")];
  const previous = makePreviousPair(entries);
  previous.categories = makeSparseHole();
  previous.reviewers.reviewer2.categories = makeReordered();

  assert.throws(
    () => resumeCategoryReviewWorksheet(entries, previous),
    /previous worksheet has invalid categories/i,
  );

  previous.categories = [...CATEGORIES];
  assert.throws(
    () => resumeCategoryReviewWorksheet(entries, previous),
    /previous reviewer2 has invalid categories/i,
  );

  previous.reviewers.reviewer2.categories = [...CATEGORIES];
  const resumed = resumeCategoryReviewWorksheet(entries, previous);

  assert.deepEqual(resumed.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer1.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer2.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.retiredIdentifiers, []);
  assert.deepEqual(
    resumed.reviewers.reviewer1.items,
    previous.reviewers.reviewer1.items,
  );
  assert.deepEqual(
    resumed.reviewers.reviewer2.items,
    previous.reviewers.reviewer2.items,
  );
});

test("round-trips a synthetic 50-listing worksheet through text transfer and resumes after one visible listing changes", () => {
  const entries = Array.from({ length: 50 }, (_, index) => {
    const num = String(index + 1).padStart(2, "0");
    return makeEntry(
      `skill:item-${num}`,
      `synthetic-listing-${num}`,
      `Synthetic description ${num}`,
    );
  });

  const blank = createCategoryReviewWorksheet(entries);
  const completed1 = structuredClone(blank.reviewers.reviewer1);
  const completed2 = structuredClone(blank.reviewers.reviewer2);

  completed1.items.forEach((item, index) => {
    item.category = CATEGORIES[index % CATEGORIES.length];
    item.reason = `R1 choice ${index + 1}`;
  });
  completed2.items.forEach((item, index) => {
    item.category = CATEGORIES[(index + 5) % CATEGORIES.length];
    item.reason = `R2 choice ${index + 1}`;
  });

  const exported1 = exportCategoryReviewWorksheetText(completed1);
  const exported2 = exportCategoryReviewWorksheetText(completed2);

  const imported1 = importCategoryReviewWorksheetText(
    blank.reviewers.reviewer1,
    exported1,
  );
  const imported2 = importCategoryReviewWorksheetText(
    blank.reviewers.reviewer2,
    exported2,
  );

  assert.equal(imported1.accepted, true);
  assert.equal(imported1.complete, true);
  assert.equal(imported2.accepted, true);
  assert.equal(imported2.complete, true);

  const roundTrippedPair = {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: imported1.worksheet,
      reviewer2: imported2.worksheet,
    },
  };

  const changedId = "skill:item-25";
  const revisedEntries = entries.map((entry) =>
    entry.id === changedId
      ? makeEntry(entry.id, entry.name, "Revised visible description 25")
      : entry,
  );

  const resumed = resumeCategoryReviewWorksheet(
    revisedEntries,
    roundTrippedPair,
  );

  assert.deepEqual(resumed.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer1.categories, [...CATEGORIES]);
  assert.deepEqual(resumed.reviewers.reviewer2.categories, [...CATEGORIES]);
  assert.notEqual(resumed.categories, resumed.reviewers.reviewer1.categories);
  assert.notEqual(
    resumed.reviewers.reviewer1.categories,
    resumed.reviewers.reviewer2.categories,
  );
  assert.deepEqual(resumed.retiredIdentifiers, []);
  assert.equal(resumed.reviewers.reviewer1.items.length, 50);
  assert.equal(resumed.reviewers.reviewer2.items.length, 50);

  for (let index = 0; index < 50; index++) {
    const r1 = resumed.reviewers.reviewer1.items[index];
    const r2 = resumed.reviewers.reviewer2.items[index];
    const orig1 = imported1.worksheet.items[index];
    const orig2 = imported2.worksheet.items[index];

    assert.equal(r1.id, orig1.id);
    assert.equal(r2.id, orig2.id);

    if (r1.id === changedId) {
      assert.equal(r1.category, "");
      assert.equal(r1.reason, "");
      assert.equal(r2.category, "");
      assert.equal(r2.reason, "");
    } else {
      assert.equal(r1.category, orig1.category);
      assert.equal(r1.reason, orig1.reason);
      assert.equal(r2.category, orig2.category);
      assert.equal(r2.reason, orig2.reason);
    }
  }
});
