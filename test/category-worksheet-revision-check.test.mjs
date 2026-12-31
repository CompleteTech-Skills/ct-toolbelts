import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { checkCategoryWorksheetRevision } from "../packages/core/src/category-worksheet-revision-check.ts";

function makeEntry(id, name, description) {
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

function answer(item, category, reason = "") {
  item.category = category;
  item.reason = reason;
}

test("checks reordered worksheets by stable ID, preserving same-name identities", () => {
  const original = createCategoryReviewWorksheet([
    makeEntry("skill:synthetic/a", "helper", "First synthetic helper."),
    makeEntry("skill:synthetic/b", "helper", "Second synthetic helper."),
  ]);
  const returned = structuredClone(original);
  for (const sheet of [
    returned.reviewers.reviewer1,
    returned.reviewers.reviewer2,
  ]) {
    sheet.items.reverse();
  }
  answer(returned.reviewers.reviewer1.items[0], "security", "Checks packages.");
  answer(
    returned.reviewers.reviewer2.items[0],
    "other",
    "No fixed category fits.",
  );
  answer(returned.reviewers.reviewer1.items[1], "other", "Outside the list.");
  answer(returned.reviewers.reviewer2.items[1], "other", "Outside the list.");

  const report = checkCategoryWorksheetRevision(original, returned);

  assert.deepEqual(report.needsFreshReview, []);
  assert.deepEqual(
    report.unchangedPairs.map(({ id }) => id),
    ["skill:synthetic/a", "skill:synthetic/b"],
  );
  assert.deepEqual(report.disagreements, [
    {
      id: "skill:synthetic/b",
      reviewer1: { category: "security", reason: "Checks packages." },
      reviewer2: { category: "other", reason: "No fixed category fits." },
    },
  ]);
  assert.deepEqual(report.agreement, { eligible: 2, agreed: 1, rate: 0.5 });
});

test("requires fresh review for changed, added, missing, duplicate, and incomplete rows", () => {
  const original = createCategoryReviewWorksheet([
    makeEntry("skill:synthetic/changed", "changed", "Original description."),
    makeEntry("skill:synthetic/missing", "missing", "Still in sample."),
    makeEntry("skill:synthetic/duplicate", "duplicate", "Duplicate answers."),
    makeEntry("skill:synthetic/incomplete", "incomplete", "Blank answer."),
  ]);
  const returned = structuredClone(original);
  for (const sheet of [
    returned.reviewers.reviewer1,
    returned.reviewers.reviewer2,
  ]) {
    sheet.items = sheet.items.filter(
      (item) => item.id !== "skill:synthetic/missing",
    );
    sheet.items.find(
      (item) => item.id === "skill:synthetic/changed",
    ).description = "Edited under the same stable ID.";
    sheet.items.push(
      ...createCategoryReviewWorksheet([
        makeEntry("skill:synthetic/added", "added", "New synthetic listing."),
      ]).reviewers.reviewer1.items,
    );
  }
  returned.reviewers.reviewer1.items.find(
    (item) => item.id === "skill:synthetic/changed",
  ).name = "renamed";
  for (const sheet of [
    returned.reviewers.reviewer1,
    returned.reviewers.reviewer2,
  ]) {
    for (const item of sheet.items) {
      if (item.id !== "skill:synthetic/incomplete") answer(item, "security");
    }
  }
  returned.reviewers.reviewer1.items.push(
    structuredClone(
      returned.reviewers.reviewer1.items.find(
        (item) => item.id === "skill:synthetic/duplicate",
      ),
    ),
  );

  const report = checkCategoryWorksheetRevision(original, returned);
  const byId = new Map(
    report.needsFreshReview.map((row) => [row.id, row.reasons]),
  );

  assert.deepEqual(byId.get("skill:synthetic/changed"), [
    "edited-name",
    "edited-description",
  ]);
  assert.deepEqual(byId.get("skill:synthetic/missing"), ["missing-listing"]);
  assert.deepEqual(byId.get("skill:synthetic/added"), ["added-listing"]);
  assert.deepEqual(byId.get("skill:synthetic/duplicate"), ["duplicate-answer"]);
  assert.deepEqual(byId.get("skill:synthetic/incomplete"), [
    "incomplete-answer",
  ]);
  assert.deepEqual(report.agreement, { eligible: 0, agreed: 0, rate: null });
});

test("treats blank and explicit other as different answers and retains both reasons", () => {
  const original = createCategoryReviewWorksheet([
    makeEntry(
      "skill:synthetic/blank-other",
      "blank-other",
      "Synthetic example.",
    ),
  ]);
  const returned = structuredClone(original);
  answer(returned.reviewers.reviewer1.items[0], "");
  answer(
    returned.reviewers.reviewer2.items[0],
    "other",
    "Does not fit a fixed category.",
  );

  const report = checkCategoryWorksheetRevision(original, returned);

  assert.deepEqual(
    report.needsFreshReview.map(({ reasons }) => reasons),
    [["incomplete-answer"]],
  );
  assert.deepEqual(report.disagreements, []);
  assert.deepEqual(report.agreement, { eligible: 0, agreed: 0, rate: null });
});
