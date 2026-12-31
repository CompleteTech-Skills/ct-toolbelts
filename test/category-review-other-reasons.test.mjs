import assert from "node:assert/strict";
import test from "node:test";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { summarizeCategoryReviewOtherReasons } from "../packages/core/src/category-review-other-reasons.ts";

function entry(id, name = "Repeated synthetic name") {
  return {
    id,
    name,
    description: "Synthetic listing for offline review.",
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

function answer(sheet, id, category, reason = "") {
  const row = sheet.items.find((item) => item.id === id);
  assert.ok(row, `missing worksheet row ${id}`);
  row.category = category;
  row.reason = reason;
}

test("summarizes other choices once by ID, with reasons and reconciled population", () => {
  const worksheets = createCategoryReviewWorksheet([
    entry("syn:both"),
    entry("syn:one"),
    entry("syn:neither-agree"),
    entry("syn:neither-disagree"),
    entry("syn:partial"),
    entry("syn:blank"),
  ]);
  const { reviewer1, reviewer2 } = worksheets.reviewers;
  answer(reviewer1, "syn:both", "other", "No listed category fits.");
  answer(reviewer2, "syn:both", "other", "The main job is outside the list.");
  answer(reviewer1, "syn:one", "other", "No listed category fits.");
  answer(reviewer2, "syn:one", "security", "It reduces security risk.");
  answer(
    reviewer1,
    "syn:neither-agree",
    "writing-and-content",
    "Writes prose.",
  );
  answer(
    reviewer2,
    "syn:neither-agree",
    "writing-and-content",
    "Creates written content.",
  );
  answer(reviewer1, "syn:neither-disagree", "security", "Finds risk.");
  answer(
    reviewer2,
    "syn:neither-disagree",
    "testing-and-quality",
    "Checks outputs.",
  );
  answer(reviewer1, "syn:partial", "other", "Could be outside the list.");
  answer(reviewer1, "syn:blank", "", "");
  answer(reviewer2, "syn:blank", "", "");

  reviewer1.items.reverse();
  reviewer2.items.push(...reviewer2.items.splice(0, 2));

  const report = summarizeCategoryReviewOtherReasons(worksheets);

  assert.deepEqual(report.totals, {
    population: 6,
    bothOther: 1,
    oneOther: 1,
    neitherOther: 2,
    unanswered: 2,
  });
  assert.deepEqual(
    report.entries.map(({ id, outcome }) => [id, outcome]),
    [
      ["syn:both", "both-other"],
      ["syn:one", "one-other"],
    ],
  );
  assert.deepEqual(report.entries[0], {
    id: "syn:both",
    name: "Repeated synthetic name",
    description: "Synthetic listing for offline review.",
    outcome: "both-other",
    reviewer1: { category: "other", reason: "No listed category fits." },
    reviewer2: {
      category: "other",
      reason: "The main job is outside the list.",
    },
  });
  assert.equal(report.entries[1].alternativeCategory, "security");
  assert.deepEqual(
    report.unanswered.map(({ id }) => id),
    ["syn:blank", "syn:partial"],
  );
  assert.deepEqual(report.unanswered[0].reviewer1, {
    category: "",
    reason: "",
  });
  assert.deepEqual(report.unanswered[1].reviewer1, {
    category: "other",
    reason: "Could be outside the list.",
  });
  assert.equal(
    report.entries.some(({ id }) => id === "syn:partial"),
    false,
  );
});

test("rejects worksheets with different listing IDs or visible identities", () => {
  const byId = createCategoryReviewWorksheet([
    entry("syn:first"),
    entry("syn:second"),
  ]);
  byId.reviewers.reviewer2.items.pop();
  assert.throws(
    () => summarizeCategoryReviewOtherReasons(byId),
    /same listing IDs/,
  );

  const byName = createCategoryReviewWorksheet([entry("syn:name")]);
  byName.reviewers.reviewer2.items[0].name = "Different synthetic identity";
  assert.throws(
    () => summarizeCategoryReviewOtherReasons(byName),
    /inconsistent listing identity/,
  );
});
