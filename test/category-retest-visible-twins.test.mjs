import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { measureCategoryReviewRetest } from "../packages/core/src/category-review-retest.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";
import { checkCategoryWorksheetRevision } from "../packages/core/src/category-worksheet-revision-check.ts";
import { auditWorksheetIndistinguishableListings } from "../packages/core/src/worksheet-indistinguishable-listings.ts";

function listing(id, name, description) {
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

function worksheet() {
  return createCategoryReviewWorksheet([
    listing("skill:synthetic/twin-a", "helper", "Synthetic helper listing."),
    listing("skill:synthetic/twin-b", "helper", "Synthetic helper listing."),
    listing(
      "skill:synthetic/control",
      "archiver",
      "Synthetic archive listing.",
    ),
  ]);
}

function setAnswer(item, category, reason = "Synthetic reviewer judgment.") {
  item.category = category;
  item.reason = reason;
}

function byId(items) {
  return new Map(items.map((item) => [item.id, item]));
}

test("separates an edited twin from changed judgment on unchanged evidence", async (t) => {
  const original = worksheet();
  const returned = structuredClone(original);
  for (const sheet of [
    original.reviewers.reviewer1,
    original.reviewers.reviewer2,
    returned.reviewers.reviewer1,
    returned.reviewers.reviewer2,
  ]) {
    setAnswer(byId(sheet.items).get("skill:synthetic/twin-a"), "security");
    setAnswer(
      byId(sheet.items).get("skill:synthetic/twin-b"),
      "documents-and-files",
    );
    setAnswer(
      byId(sheet.items).get("skill:synthetic/control"),
      "software-development",
    );
  }
  for (const sheet of [
    returned.reviewers.reviewer1,
    returned.reviewers.reviewer2,
  ]) {
    byId(sheet.items).get("skill:synthetic/twin-a").description =
      "Edited synthetic helper listing.";
  }
  setAnswer(
    byId(returned.reviewers.reviewer1.items).get("skill:synthetic/twin-a"),
    "documents-and-files",
  );
  setAnswer(
    byId(returned.reviewers.reviewer1.items).get("skill:synthetic/twin-b"),
    "research-and-search",
  );

  const audit = auditWorksheetIndistinguishableListings(original);
  assert.deepEqual(audit.indistinguishableRows, [
    {
      name: "helper",
      description: "Synthetic helper listing.",
      ids: ["skill:synthetic/twin-a", "skill:synthetic/twin-b"],
    },
  ]);
  assert.deepEqual(
    audit.withinReviewerDisagreements.map(({ reviewer, ids }) => ({
      reviewer,
      ids,
    })),
    [
      {
        reviewer: "reviewer-1",
        ids: ["skill:synthetic/twin-a", "skill:synthetic/twin-b"],
      },
      {
        reviewer: "reviewer-2",
        ids: ["skill:synthetic/twin-a", "skill:synthetic/twin-b"],
      },
    ],
  );

  const revision = checkCategoryWorksheetRevision(original, returned);
  assert.deepEqual(
    revision.needsFreshReview.map(({ id, reasons }) => ({ id, reasons })),
    [
      {
        id: "skill:synthetic/twin-a",
        reasons: ["edited-description"],
      },
    ],
  );
  assert.deepEqual(
    revision.unchangedPairs.map(({ id }) => id),
    ["skill:synthetic/control", "skill:synthetic/twin-b"],
  );

  const first = original.reviewers.reviewer1;
  const second = returned.reviewers.reviewer1;
  const retest = measureCategoryReviewRetest(first, second);
  assert.deepEqual(
    retest.changedListings.map(({ id, changedFields }) => ({
      id,
      changedFields,
    })),
    [
      {
        id: "skill:synthetic/twin-a",
        changedFields: ["description"],
      },
    ],
  );
  assert.deepEqual(retest.changedAnswers, [
    {
      id: "skill:synthetic/twin-b",
      fromCategory: "documents-and-files",
      toCategory: "research-and-search",
    },
  ]);
  assert.deepEqual(retest.unchanged, [
    { id: "skill:synthetic/control", category: "software-development" },
  ]);
  assert.deepEqual(retest.agreement, {
    comparableAnsweredPairs: 2,
    unchangedAnswers: 1,
    changedAnswers: 1,
    rate: 0.5,
  });

  // Moving every row leaves all reports keyed by identity and equivalent.
  await t.test("is invariant to worksheet order", () => {
    const shuffledOriginal = structuredClone(original);
    const shuffledReturned = structuredClone(returned);
    for (const sheet of [
      shuffledOriginal.reviewers.reviewer1,
      shuffledOriginal.reviewers.reviewer2,
      shuffledReturned.reviewers.reviewer1,
      shuffledReturned.reviewers.reviewer2,
    ]) {
      sheet.items.reverse();
    }
    assert.deepEqual(
      checkCategoryWorksheetRevision(shuffledOriginal, shuffledReturned),
      revision,
    );
    assert.deepEqual(
      measureCategoryReviewRetest(
        shuffledOriginal.reviewers.reviewer1,
        shuffledReturned.reviewers.reviewer1,
      ),
      retest,
    );
    assert.deepEqual(
      auditWorksheetIndistinguishableListings(shuffledOriginal),
      auditWorksheetIndistinguishableListings(original),
    );
  });
});

test("keeps missing answers separate when edited descriptions become identical again", () => {
  const earlier = worksheet();
  const later = structuredClone(earlier);
  for (const sheet of [
    earlier.reviewers.reviewer1,
    earlier.reviewers.reviewer2,
  ]) {
    const rows = byId(sheet.items);
    setAnswer(rows.get("skill:synthetic/twin-a"), "security");
    setAnswer(rows.get("skill:synthetic/twin-b"), "documents-and-files");
    setAnswer(rows.get("skill:synthetic/control"), "software-development");
  }
  for (const sheet of [later.reviewers.reviewer1, later.reviewers.reviewer2]) {
    const rows = byId(sheet.items);
    rows.get("skill:synthetic/twin-a").description =
      "Edited synthetic helper listing.";
    setAnswer(rows.get("skill:synthetic/twin-a"), "security");
    setAnswer(rows.get("skill:synthetic/twin-b"), "");
    setAnswer(rows.get("skill:synthetic/control"), "software-development");
  }

  const restored = structuredClone(later);
  byId(restored.reviewers.reviewer1.items).get(
    "skill:synthetic/twin-a",
  ).description = "Synthetic helper listing.";
  byId(restored.reviewers.reviewer2.items).get(
    "skill:synthetic/twin-a",
  ).description = "Synthetic helper listing.";

  const retest = measureCategoryReviewRetest(
    later.reviewers.reviewer1,
    restored.reviewers.reviewer1,
  );
  assert.deepEqual(
    retest.changedListings.map(({ id, changedFields }) => ({
      id,
      changedFields,
    })),
    [
      {
        id: "skill:synthetic/twin-a",
        changedFields: ["description"],
      },
    ],
  );
  assert.deepEqual(retest.unanswered, [
    {
      id: "skill:synthetic/twin-b",
      status: "both-unanswered",
      firstCategory: "",
      secondCategory: "",
    },
  ]);
  assert.deepEqual(retest.unchanged, [
    { id: "skill:synthetic/control", category: "software-development" },
  ]);

  const audit = auditWorksheetIndistinguishableListings(restored);
  assert.deepEqual(audit.indistinguishableRows, [
    {
      name: "helper",
      description: "Synthetic helper listing.",
      ids: ["skill:synthetic/twin-a", "skill:synthetic/twin-b"],
    },
  ]);
  assert.deepEqual(
    audit.withinReviewerDisagreements.map(({ reviewer, choices }) => ({
      reviewer,
      choices,
    })),
    [
      {
        reviewer: "reviewer-1",
        choices: [
          { category: "", ids: ["skill:synthetic/twin-b"] },
          { category: "security", ids: ["skill:synthetic/twin-a"] },
        ],
      },
      {
        reviewer: "reviewer-2",
        choices: [
          { category: "", ids: ["skill:synthetic/twin-b"] },
          { category: "security", ids: ["skill:synthetic/twin-a"] },
        ],
      },
    ],
  );

  const revision = checkCategoryWorksheetRevision(later, restored);
  assert.deepEqual(
    revision.needsFreshReview.map(({ id, reasons }) => ({ id, reasons })),
    [
      {
        id: "skill:synthetic/twin-a",
        reasons: ["edited-description"],
      },
      {
        id: "skill:synthetic/twin-b",
        reasons: ["incomplete-answer"],
      },
    ],
  );
  assert.deepEqual(revision.agreement, { eligible: 1, agreed: 1, rate: 1 });
  assert.deepEqual(CATEGORIES, [...earlier.categories]);
});
