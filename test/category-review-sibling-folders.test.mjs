import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { reportCategoryReviewSiblingFolders } from "../packages/core/src/category-review-sibling-folders.ts";

function item(id, name, category = "") {
  return {
    id,
    name,
    category,
    reason: category ? `Reason for ${category}` : "",
  };
}

function worksheets(left, right = left) {
  return {
    categories: [...CATEGORIES],
    reviewers: {
      reviewer1: {
        reviewer: "reviewer-1",
        categories: [...CATEGORIES],
        items: left,
      },
      reviewer2: {
        reviewer: "reviewer-2",
        categories: [...CATEGORIES],
        items: right,
      },
    },
  };
}

test("separates multi-folder repositories, single-folder cases, and pathless rows", () => {
  const rows = [
    item("skill:one/repo#one", "same", "security"),
    item("skill:one/repo#two", "same", "security"),
    item("skill:one/repo#three", "other", "infrastructure"),
    item("skill:two/repo#root", "same", "security"),
    item("skill:two/repo#sibling", "same", "security"),
    item("skill:three/repo#only", "single", "security"),
    item("skill:four/repo#unknown", "pathless", "security"),
  ];
  const right = rows.map((row) => ({ ...row }));
  right[1].category = "testing-and-quality";
  right[2].category = "";
  right[5].category = "testing-and-quality";
  right[6].category = "";
  const map = {
    "skill:one/repo#one": "skills/one",
    "skill:one/repo#two": "skills/two",
    "skill:one/repo#three": "skills/one",
    "skill:two/repo#root": ".",
    "skill:two/repo#sibling": "skills/next",
    "skill:three/repo#only": "skills/only",
  };
  const report = reportCategoryReviewSiblingFolders(
    worksheets(rows, right),
    map,
  );
  assert.deepEqual(report.multiFolder, {
    repositoryCount: 2,
    rowCount: 5,
    pairedCount: 4,
    exactAgreementCount: 3,
    categoryDisagreementCount: 1,
    incompletePairCount: 1,
  });
  assert.deepEqual(report.singleFolder, {
    repositoryCount: 1,
    rowCount: 1,
    pairedCount: 1,
    exactAgreementCount: 0,
    categoryDisagreementCount: 1,
    incompletePairCount: 0,
  });
  assert.deepEqual(report.pathless, {
    rowCount: 1,
    pairedCount: 0,
    exactAgreementCount: 0,
    categoryDisagreementCount: 0,
    incompletePairCount: 1,
  });
});

test("keeps same names in different repositories distinct and deduplicates folder labels", () => {
  const rows = [
    item("skill:a/repo#x", "duplicate", "security"),
    item("skill:b/repo#x", "duplicate", "security"),
    item("skill:a/repo#y", "different", "security"),
    item("skill:a/repo#z", "another", "security"),
  ];
  const map = {
    "skill:a/repo#x": "skills/./shared",
    "skill:a/repo#y": "skills/shared",
    "skill:a/repo#z": "skills/another",
    "skill:b/repo#x": "skills/shared",
  };
  const report = reportCategoryReviewSiblingFolders(worksheets(rows), map);
  assert.equal(report.multiFolder.repositoryCount, 1);
  assert.equal(report.singleFolder.repositoryCount, 1);
  assert.equal(report.multiFolder.rowCount, 3);
  assert.equal(report.singleFolder.rowCount, 1);
});

test("is independent of worksheet and folder map insertion order", () => {
  const rows = [
    item("skill:a/repo#one", "alpha", "security"),
    item("skill:a/repo#two", "beta", "infrastructure"),
  ];
  const first = reportCategoryReviewSiblingFolders(worksheets(rows), {
    "skill:a/repo#one": "one",
    "skill:a/repo#two": "two",
  });
  const shuffled = reportCategoryReviewSiblingFolders(
    worksheets([...rows].reverse()),
    {
      "skill:a/repo#two": "two",
      "skill:a/repo#one": "one",
    },
  );
  assert.deepEqual(shuffled, first);
});

test("rejects conflicting duplicate labels and invalid folder mappings", () => {
  const rows = [item("skill:a/repo#one", "alpha", "security")];
  const duplicate = worksheets([
    ...rows,
    item(rows[0].id, "alpha", "infrastructure"),
  ]);
  assert.throws(
    () =>
      reportCategoryReviewSiblingFolders(duplicate, { [rows[0].id]: "one" }),
    /duplicate IDs/,
  );
  assert.throws(
    () =>
      reportCategoryReviewSiblingFolders(worksheets(rows), {
        [rows[0].id]: "../outside",
      }),
    /relative folder/,
  );
});
