import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { measureCategoryReviewRetest } from "../packages/core/src/category-review-retest.ts";

function makeWorksheet(items, overrides = {}) {
  return {
    reviewer: "reviewer-1",
    categories: [...CATEGORIES],
    items,
    ...overrides,
  };
}

function makeItem(id, overrides = {}) {
  return {
    id,
    name: id,
    description: `Synthetic description for ${id}.`,
    category: "",
    reason: "",
    ...overrides,
  };
}

function assertClose(actual, expected, tolerance = 1e-12) {
  assert.equal(typeof actual, "number");
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

test("separates unchanged, changed, unanswered, changed-evidence, and missing rows with agreement on comparable pairs only", () => {
  const first = makeWorksheet([
    makeItem("skill:same-1", { category: "software-development" }),
    makeItem("skill:same-2", { category: "other" }),
    makeItem("skill:flip", { category: "documents-and-files" }),
    makeItem("skill:unans-first", { category: "" }),
    makeItem("skill:unans-second", { category: "security" }),
    makeItem("skill:unans-both", { category: "" }),
    makeItem("skill:changed-desc", {
      description: "Original synthetic description.",
      category: "testing-and-quality",
    }),
    makeItem("skill:only-first", { category: "infrastructure" }),
  ]);

  const second = makeWorksheet([
    makeItem("skill:same-1", { category: "software-development" }),
    makeItem("skill:same-2", { category: "other" }),
    makeItem("skill:flip", { category: "research-and-search" }),
    makeItem("skill:unans-first", { category: "communication" }),
    makeItem("skill:unans-second", { category: "" }),
    makeItem("skill:unans-both", { category: "" }),
    makeItem("skill:changed-desc", {
      description: "Updated synthetic description.",
      category: "testing-and-quality",
    }),
    makeItem("skill:only-second", { category: "data-and-analysis" }),
  ]);

  const report = measureCategoryReviewRetest(first, second);

  assert.equal(report.scope, "intra-reviewer-retest");
  assert.equal(report.reviewer, "reviewer-1");
  assert.deepEqual(report.categories, [...CATEGORIES]);

  // Comparable answered pairs: same-1 (match), same-2 (match), flip (changed) => 2 / 3
  assert.equal(report.agreement.comparableAnsweredPairs, 3);
  assert.equal(report.agreement.unchangedAnswers, 2);
  assert.equal(report.agreement.changedAnswers, 1);
  assertClose(report.agreement.rate, 2 / 3);

  assert.deepEqual(report.counts, {
    totalUniqueListings: 9,
    comparableAnsweredPairs: 3,
    unchangedAnswers: 2,
    changedAnswers: 1,
    unansweredRows: 3,
    firstUnanswered: 1,
    secondUnanswered: 1,
    bothUnanswered: 1,
    changedListings: 1,
    missingListings: 2,
    firstOnlyListings: 1,
    secondOnlyListings: 1,
    firstExplicitOther: 1,
    secondExplicitOther: 1,
    explicitOtherPairs: 1,
  });

  assert.deepEqual(report.unchanged, [
    { id: "skill:same-1", category: "software-development" },
    { id: "skill:same-2", category: "other" },
  ]);
  assert.deepEqual(report.changedAnswers, [
    {
      id: "skill:flip",
      fromCategory: "documents-and-files",
      toCategory: "research-and-search",
    },
  ]);
  assert.deepEqual(report.unanswered, [
    {
      id: "skill:unans-both",
      status: "both-unanswered",
      firstCategory: "",
      secondCategory: "",
    },
    {
      id: "skill:unans-first",
      status: "first-unanswered",
      firstCategory: "",
      secondCategory: "communication",
    },
    {
      id: "skill:unans-second",
      status: "second-unanswered",
      firstCategory: "security",
      secondCategory: "",
    },
  ]);
  assert.deepEqual(report.changedListings, [
    {
      id: "skill:changed-desc",
      changedFields: ["description"],
      firstName: "skill:changed-desc",
      secondName: "skill:changed-desc",
      firstDescription: "Original synthetic description.",
      secondDescription: "Updated synthetic description.",
      firstCategory: "testing-and-quality",
      secondCategory: "testing-and-quality",
    },
  ]);
  assert.deepEqual(report.missingListings, [
    {
      id: "skill:only-first",
      presentIn: "first-only",
      category: "infrastructure",
    },
    {
      id: "skill:only-second",
      presentIn: "second-only",
      category: "data-and-analysis",
    },
  ]);
});

test("reordered worksheets produce identical reports", () => {
  const baseFirst = [
    makeItem("skill:c", { category: "security" }),
    makeItem("skill:a", { category: "software-development" }),
    makeItem("skill:b", { category: "other" }),
    makeItem("skill:d", { category: "" }),
  ];
  const baseSecond = [
    makeItem("skill:d", { category: "other" }),
    makeItem("skill:b", { category: "data-and-analysis" }),
    makeItem("skill:a", { category: "software-development" }),
    makeItem("skill:c", { category: "security" }),
  ];

  const ordered = measureCategoryReviewRetest(
    makeWorksheet(baseFirst),
    makeWorksheet(baseSecond),
  );
  const shuffled = measureCategoryReviewRetest(
    makeWorksheet([baseFirst[2], baseFirst[0], baseFirst[3], baseFirst[1]]),
    makeWorksheet([baseSecond[3], baseSecond[1], baseSecond[0], baseSecond[2]]),
  );

  assert.deepEqual(shuffled, ordered);
  assert.deepEqual(ordered.agreement, {
    comparableAnsweredPairs: 3,
    unchangedAnswers: 2,
    changedAnswers: 1,
    rate: 2 / 3,
  });
});

test("matches identical display names by stable listing identity", () => {
  const first = makeWorksheet([
    makeItem("skill:org-a/repo#helper", {
      name: "helper",
      description: "First synthetic helper.",
      category: "software-development",
    }),
    makeItem("skill:org-b/repo#helper", {
      name: "helper",
      description: "Second synthetic helper.",
      category: "documents-and-files",
    }),
  ]);
  const second = makeWorksheet([
    makeItem("skill:org-b/repo#helper", {
      name: "helper",
      description: "Second synthetic helper.",
      category: "documents-and-files",
    }),
    makeItem("skill:org-a/repo#helper", {
      name: "helper",
      description: "First synthetic helper.",
      category: "testing-and-quality",
    }),
  ]);

  const report = measureCategoryReviewRetest(first, second);

  assert.equal(report.agreement.comparableAnsweredPairs, 2);
  assert.equal(report.agreement.unchangedAnswers, 1);
  assert.equal(report.agreement.changedAnswers, 1);
  assertClose(report.agreement.rate, 0.5);
  assert.deepEqual(report.unchanged, [
    { id: "skill:org-b/repo#helper", category: "documents-and-files" },
  ]);
  assert.deepEqual(report.changedAnswers, [
    {
      id: "skill:org-a/repo#helper",
      fromCategory: "software-development",
      toCategory: "testing-and-quality",
    },
  ]);
  assert.deepEqual(report.changedListings, []);
});

test("treats explicit other as answered and distinct from unanswered", () => {
  const first = makeWorksheet([
    makeItem("skill:other-same", { category: "other" }),
    makeItem("skill:other-to-blank", { category: "other" }),
    makeItem("skill:blank-to-other", { category: "" }),
    makeItem("skill:other-to-cat", { category: "other" }),
    makeItem("skill:blank-both", { category: "" }),
  ]);
  const second = makeWorksheet([
    makeItem("skill:other-same", { category: "other" }),
    makeItem("skill:other-to-blank", { category: "" }),
    makeItem("skill:blank-to-other", { category: "other" }),
    makeItem("skill:other-to-cat", { category: "communication" }),
    makeItem("skill:blank-both", { category: "" }),
  ]);

  const report = measureCategoryReviewRetest(first, second);

  assert.equal(report.agreement.comparableAnsweredPairs, 2);
  assert.equal(report.agreement.unchangedAnswers, 1);
  assert.equal(report.agreement.changedAnswers, 1);
  assertClose(report.agreement.rate, 0.5);

  assert.equal(report.counts.firstExplicitOther, 3);
  assert.equal(report.counts.secondExplicitOther, 2);
  assert.equal(report.counts.explicitOtherPairs, 1);
  assert.equal(report.counts.unansweredRows, 3);
  assert.deepEqual(report.unchanged, [
    { id: "skill:other-same", category: "other" },
  ]);
  assert.deepEqual(report.changedAnswers, [
    {
      id: "skill:other-to-cat",
      fromCategory: "other",
      toCategory: "communication",
    },
  ]);
  assert.deepEqual(report.unanswered, [
    {
      id: "skill:blank-both",
      status: "both-unanswered",
      firstCategory: "",
      secondCategory: "",
    },
    {
      id: "skill:blank-to-other",
      status: "first-unanswered",
      firstCategory: "",
      secondCategory: "other",
    },
    {
      id: "skill:other-to-blank",
      status: "second-unanswered",
      firstCategory: "other",
      secondCategory: "",
    },
  ]);
});

test("detects changed names, changed descriptions, and added or removed descriptions", () => {
  const noDescFirst = makeItem("skill:added-desc", {
    category: "security",
  });
  delete noDescFirst.description;

  const noDescSecond = makeItem("skill:removed-desc", {
    category: "security",
  });
  delete noDescSecond.description;

  const first = makeWorksheet([
    makeItem("skill:changed-name", {
      name: "old-name",
      category: "security",
    }),
    makeItem("skill:changed-both", {
      name: "old",
      description: "Old desc.",
      category: "security",
    }),
    noDescFirst,
    makeItem("skill:removed-desc", {
      description: "Had description.",
      category: "security",
    }),
  ]);
  const second = makeWorksheet([
    makeItem("skill:changed-name", {
      name: "new-name",
      category: "security",
    }),
    makeItem("skill:changed-both", {
      name: "new",
      description: "New desc.",
      category: "other",
    }),
    makeItem("skill:added-desc", {
      description: "Now has description.",
      category: "security",
    }),
    noDescSecond,
  ]);

  const report = measureCategoryReviewRetest(first, second);

  assert.equal(report.counts.comparableAnsweredPairs, 0);
  assert.equal(report.counts.changedListings, 4);
  assert.equal(report.agreement.rate, null);
  assert.deepEqual(
    report.changedListings.map((entry) => ({
      id: entry.id,
      changedFields: entry.changedFields,
    })),
    [
      { id: "skill:added-desc", changedFields: ["description"] },
      { id: "skill:changed-both", changedFields: ["name", "description"] },
      { id: "skill:changed-name", changedFields: ["name"] },
      { id: "skill:removed-desc", changedFields: ["description"] },
    ],
  );
  assert.equal(
    Object.hasOwn(report.changedListings[0], "firstDescription"),
    false,
  );
  assert.equal(
    report.changedListings[0].secondDescription,
    "Now has description.",
  );
  assert.equal(report.changedListings[3].firstDescription, "Had description.");
  assert.equal(
    Object.hasOwn(report.changedListings[3], "secondDescription"),
    false,
  );
});

test("returns null agreement rate when there are zero comparable answered pairs", () => {
  const empty = measureCategoryReviewRetest(
    makeWorksheet([]),
    makeWorksheet([]),
  );
  assert.deepEqual(empty.agreement, {
    comparableAnsweredPairs: 0,
    unchangedAnswers: 0,
    changedAnswers: 0,
    rate: null,
  });
  assert.equal(empty.counts.totalUniqueListings, 0);

  const onlyUnanswered = measureCategoryReviewRetest(
    makeWorksheet([makeItem("skill:a", { category: "" })]),
    makeWorksheet([makeItem("skill:a", { category: "" })]),
  );
  assert.equal(onlyUnanswered.agreement.rate, null);
  assert.equal(onlyUnanswered.counts.bothUnanswered, 1);

  const onlyMissing = measureCategoryReviewRetest(
    makeWorksheet([makeItem("skill:a", { category: "security" })]),
    makeWorksheet([makeItem("skill:b", { category: "security" })]),
  );
  assert.equal(onlyMissing.agreement.rate, null);
  assert.equal(onlyMissing.counts.missingListings, 2);
});

test("works directly with worksheets produced by createCategoryReviewWorksheet", () => {
  const entries = [
    {
      id: "skill:example/repo#skills/alpha",
      name: "alpha",
      description: "Convert a PDF file to text.",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-source"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
    {
      id: "skill:example/repo#skills/beta",
      name: "beta",
      kind: { value: "skill", origin: "stated" },
      sources: { value: ["synthetic-source"], origin: "stated" },
      private: false,
      mayBeSaved: true,
    },
  ];

  const pass1 = createCategoryReviewWorksheet(entries).reviewers.reviewer1;
  const pass2 = createCategoryReviewWorksheet(entries).reviewers.reviewer1;
  pass1.items[0].category = "documents-and-files";
  pass2.items[0].category = "documents-and-files";
  pass1.items[1].category = "other";
  pass2.items[1].category = "software-development";

  const report = measureCategoryReviewRetest(pass1, pass2);

  assert.equal(report.reviewer, "reviewer-1");
  assert.equal(report.agreement.comparableAnsweredPairs, 2);
  assert.equal(report.agreement.unchangedAnswers, 1);
  assert.equal(report.agreement.changedAnswers, 1);
  assertClose(report.agreement.rate, 0.5);
});

test("rejects different reviewers, duplicate IDs, invalid categories, and malformed worksheets", () => {
  assert.throws(
    () =>
      measureCategoryReviewRetest(
        makeWorksheet([], { reviewer: "reviewer-1" }),
        makeWorksheet([], { reviewer: "reviewer-2" }),
      ),
    /same reviewer/i,
  );

  assert.throws(
    () =>
      measureCategoryReviewRetest(
        makeWorksheet([
          makeItem("skill:dup-b"),
          makeItem("skill:dup-a"),
          makeItem("skill:dup-a"),
          makeItem("skill:dup-b"),
        ]),
        makeWorksheet([]),
      ),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /first.*duplicate/i);
      assert.match(error.message, /skill:dup-a/);
      assert.match(error.message, /skill:dup-b/);
      assert.ok(
        error.message.indexOf("skill:dup-a") <
          error.message.indexOf("skill:dup-b"),
      );
      return true;
    },
  );

  assert.throws(
    () =>
      measureCategoryReviewRetest(
        makeWorksheet([makeItem("skill:a", { category: "not-a-category" })]),
        makeWorksheet([]),
      ),
    /category/i,
  );

  assert.throws(
    () => measureCategoryReviewRetest(null, makeWorksheet([])),
    /first must be a plain object/i,
  );

  assert.throws(
    () =>
      measureCategoryReviewRetest(
        makeWorksheet([], { extra: true }),
        makeWorksheet([]),
      ),
    /unknown key extra/i,
  );

  const sparse = [makeItem("skill:a"), ,];
  assert.throws(
    () => measureCategoryReviewRetest(makeWorksheet(sparse), makeWorksheet([])),
    /first\.items\[1\] is missing/i,
  );

  assert.throws(
    () =>
      measureCategoryReviewRetest(
        makeWorksheet([makeItem("skill:a", { extra: 1 })]),
        makeWorksheet([]),
      ),
    /unknown key extra/i,
  );
});

test("mutating returned report does not affect inputs or CATEGORIES", () => {
  const first = makeWorksheet([
    makeItem("skill:a", { category: "software-development" }),
  ]);
  const second = makeWorksheet([
    makeItem("skill:a", { category: "software-development" }),
  ]);
  const firstSnapshot = structuredClone(first);
  const secondSnapshot = structuredClone(second);
  const categoriesSnapshot = [...CATEGORIES];

  const report = measureCategoryReviewRetest(first, second);
  report.categories.push("custom");
  report.unchanged[0].category = "other";

  assert.deepEqual(first, firstSnapshot);
  assert.deepEqual(second, secondSnapshot);
  assert.deepEqual(CATEGORIES, categoriesSnapshot);
});
