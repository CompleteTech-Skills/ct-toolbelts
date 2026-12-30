import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";

function makeEntry(overrides = {}) {
  return {
    id: "skill:example/repo#skills/alpha",
    name: "alpha",
    description: "Synthetic alpha listing.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

test("creates two independent worksheets with common categories and blank answers", () => {
  const input = [
    makeEntry({
      id: "skill:example/repo#skills/pdf",
      name: "pdf-tool",
      description: "Convert a PDF file to plain text.",
    }),
    makeEntry({
      id: "tool:example/mcp#search",
      name: "search-tool",
      description: "Search synthetic records.",
      kind: { value: "tool", origin: "stated" },
    }),
  ];

  const sheet = createCategoryReviewWorksheet(input);

  assert.deepEqual(sheet.categories, [...CATEGORIES]);
  assert.ok(sheet.categories.includes("other"));

  for (const [key, reviewer] of [
    ["reviewer1", "reviewer-1"],
    ["reviewer2", "reviewer-2"],
  ]) {
    assert.equal(sheet.reviewers[key].reviewer, reviewer);
    assert.deepEqual(sheet.reviewers[key].categories, [...CATEGORIES]);
    assert.ok(sheet.reviewers[key].categories.includes("other"));
    assert.deepEqual(sheet.reviewers[key].items, [
      {
        id: "skill:example/repo#skills/pdf",
        name: "pdf-tool",
        description: "Convert a PDF file to plain text.",
        category: "",
        reason: "",
      },
      {
        id: "tool:example/mcp#search",
        name: "search-tool",
        description: "Search synthetic records.",
        category: "",
        reason: "",
      },
    ]);
  }
});

test("omits existing category choices, inferred labels, and source metadata", () => {
  const input = [
    makeEntry({
      id: "skill:example/repo#skills/labeled",
      name: "labeled",
      description: "Synthetic listing with existing labels.",
      version: "1.2.3",
      category: { value: "security", origin: "worked-out" },
      tasks: {
        value: [{ verb: "scan", object: "dependencies" }],
        origin: "worked-out",
      },
      useCases: { value: ["audit packages"], origin: "worked-out" },
      provider: { value: "Example Org", origin: "stated" },
      sourceTags: ["security", "audit"],
      sourceCategories: ["security"],
    }),
  ];

  const sheet = createCategoryReviewWorksheet(input);
  const item = sheet.reviewers.reviewer1.items[0];

  assert.deepEqual(Object.keys(item).sort(), [
    "category",
    "description",
    "id",
    "name",
    "reason",
  ]);
  assert.equal(item.category, "");
  assert.equal(item.reason, "");
  for (const omitted of [
    "kind",
    "tasks",
    "useCases",
    "provider",
    "sources",
    "sourceTags",
    "sourceCategories",
    "version",
    "private",
    "mayBeSaved",
  ]) {
    assert.equal(Object.hasOwn(item, omitted), false);
  }
});

test("omits description when the listing has no description", () => {
  const entry = makeEntry({
    id: "skill:example/repo#skills/no-desc",
    name: "no-desc",
  });
  delete entry.description;

  const sheet = createCategoryReviewWorksheet([entry]);
  const item = sheet.reviewers.reviewer1.items[0];

  assert.equal(Object.hasOwn(item, "description"), false);
  assert.deepEqual(item, {
    id: "skill:example/repo#skills/no-desc",
    name: "no-desc",
    category: "",
    reason: "",
  });
});

test("preserves homonymous listings under separate stable IDs", () => {
  const first = makeEntry({
    id: "skill:org-a/repo#skills/helper",
    name: "helper",
    description: "First synthetic helper.",
  });
  const second = makeEntry({
    id: "skill:org-b/repo#skills/helper",
    name: "helper",
    description: "Second synthetic helper.",
  });

  const sheet = createCategoryReviewWorksheet([second, first]);

  assert.deepEqual(
    sheet.reviewers.reviewer1.items.map((item) => ({
      id: item.id,
      name: item.name,
      description: item.description,
    })),
    [
      {
        id: "skill:org-a/repo#skills/helper",
        name: "helper",
        description: "First synthetic helper.",
      },
      {
        id: "skill:org-b/repo#skills/helper",
        name: "helper",
        description: "Second synthetic helper.",
      },
    ],
  );
  assert.deepEqual(
    sheet.reviewers.reviewer2.items,
    sheet.reviewers.reviewer1.items,
  );
});

test("produces reproducible ordering regardless of input order", () => {
  const a = makeEntry({ id: "belt:a", name: "zeta" });
  const b = makeEntry({ id: "skill:A", name: "alpha" });
  const c = makeEntry({ id: "skill:a", name: "middle" });
  const d = makeEntry({ id: "tool:z", name: "beta" });

  const forward = createCategoryReviewWorksheet([a, b, c, d]);
  const reversed = createCategoryReviewWorksheet([d, c, b, a]);
  const mixed = createCategoryReviewWorksheet([c, a, d, b]);

  const expectedIds = ["belt:a", "skill:A", "skill:a", "tool:z"];
  for (const sheet of [forward, reversed, mixed]) {
    assert.deepEqual(
      sheet.reviewers.reviewer1.items.map((item) => item.id),
      expectedIds,
    );
    assert.deepEqual(
      sheet.reviewers.reviewer2.items.map((item) => item.id),
      expectedIds,
    );
  }
});

test("reports duplicate IDs before returning a partial sheet", () => {
  const unique = makeEntry({ id: "skill:unique", name: "unique" });
  const dupA1 = makeEntry({ id: "skill:dup-a", name: "first a" });
  const dupA2 = makeEntry({ id: "skill:dup-a", name: "second a" });
  const dupB1 = makeEntry({ id: "skill:dup-b", name: "first b" });
  const dupB2 = makeEntry({ id: "skill:dup-b", name: "second b" });

  assert.throws(
    () => createCategoryReviewWorksheet([unique, dupA1, dupA2]),
    /duplicate.*skill:dup-a/i,
  );
  assert.throws(
    () => createCategoryReviewWorksheet([dupB1, unique, dupA1, dupB2, dupA2]),
    (error) => {
      assert.ok(error instanceof TypeError);
      assert.match(error.message, /duplicate/i);
      assert.match(error.message, /skill:dup-a/);
      assert.match(error.message, /skill:dup-b/);
      assert.ok(
        error.message.indexOf("skill:dup-a") <
          error.message.indexOf("skill:dup-b"),
      );
      return true;
    },
  );
});

test("rejects non-arrays, sparse arrays, invalid entries, and stray reviewer fields", () => {
  assert.throws(
    () => createCategoryReviewWorksheet(null),
    /listings must be an array/i,
  );
  assert.throws(
    () => createCategoryReviewWorksheet("not-a-list"),
    /listings must be an array/i,
  );

  const sparse = [makeEntry({ id: "skill:0" }), , makeEntry({ id: "skill:2" })];
  assert.throws(
    () => createCategoryReviewWorksheet(sparse),
    /listings\[1\] is missing/i,
  );

  assert.throws(
    () =>
      createCategoryReviewWorksheet([
        makeEntry({ category: { value: "not-a-category", origin: "stated" } }),
      ]),
    /category/i,
  );

  assert.throws(
    () =>
      createCategoryReviewWorksheet([
        makeEntry({ reviewer1Category: "documents-and-files" }),
      ]),
    /reviewer1Category/,
  );

  assert.throws(
    () =>
      createCategoryReviewWorksheet([makeEntry({ agreedCategory: "other" })]),
    /agreedCategory/,
  );
});

test("editing one reviewer's worksheet leaves the other, inputs, and CATEGORIES untouched", () => {
  const input = [
    makeEntry({
      id: "skill:example/repo#skills/one",
      name: "one",
      description: "First synthetic listing.",
      category: { value: "other", origin: "stated" },
    }),
  ];
  const snapshot = structuredClone(input);
  const categoriesSnapshot = [...CATEGORIES];

  const sheet = createCategoryReviewWorksheet(input);
  sheet.reviewers.reviewer1.items[0].category = "software-development";
  sheet.reviewers.reviewer1.items[0].reason = "Modifies source code.";
  sheet.reviewers.reviewer1.items.push({
    id: "skill:extra",
    name: "extra",
    category: "other",
    reason: "Manual edit.",
  });
  sheet.reviewers.reviewer1.categories.pop();
  sheet.categories.push("custom");

  assert.deepEqual(sheet.reviewers.reviewer2.items, [
    {
      id: "skill:example/repo#skills/one",
      name: "one",
      description: "First synthetic listing.",
      category: "",
      reason: "",
    },
  ]);
  assert.deepEqual(sheet.reviewers.reviewer2.categories, categoriesSnapshot);
  assert.deepEqual(CATEGORIES, categoriesSnapshot);
  assert.deepEqual(input, snapshot);
});

test("handles an empty listing array with blank independent worksheets", () => {
  const sheet = createCategoryReviewWorksheet([]);

  assert.deepEqual(sheet.categories, [...CATEGORIES]);
  assert.deepEqual(sheet.reviewers.reviewer1.items, []);
  assert.deepEqual(sheet.reviewers.reviewer2.items, []);
  assert.notEqual(
    sheet.reviewers.reviewer1.categories,
    sheet.reviewers.reviewer2.categories,
  );
  assert.notEqual(
    sheet.reviewers.reviewer1.items,
    sheet.reviewers.reviewer2.items,
  );
});
