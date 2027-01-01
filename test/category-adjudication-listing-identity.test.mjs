import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCategoryReviewAdjudication,
  computeCategoryWorksheetId,
  parseCategoryReviewAdjudication,
} from "../packages/core/src/category-review-adjudication.ts";
import { handoffCategoryReviewLabels } from "../packages/core/src/category-review-label-handoff.ts";
import { createCategoryReviewWorksheet } from "../packages/core/src/category-review-worksheet.ts";

function entry(id, name, description = "Synthetic listing.") {
  const value = {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  if (description !== null) {
    value.description = description;
  }
  return value;
}

function answer(sheet, id, category, reason = "") {
  const item = sheet.items.find((row) => row.id === id);
  assert.ok(item, `missing worksheet row ${id}`);
  item.category = category;
  item.reason = reason;
}

function reverseKeys(value) {
  if (Array.isArray(value)) {
    return value.map(reverseKeys);
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).reverse()) {
      out[key] = reverseKeys(value[key]);
    }
    return out;
  }
  return value;
}

function buildSyntheticFixture() {
  const snapshot = [
    entry("skill:a-agreed", "Alpha", "Synthetic alpha."),
    entry("skill:b-absent", "Beta", null),
    entry("skill:c-resolved", "Gamma", "Synthetic gamma."),
    entry("skill:d-missing", "Delta", "Synthetic delta."),
  ];
  const worksheets = createCategoryReviewWorksheet(snapshot);
  const { reviewer1, reviewer2 } = worksheets.reviewers;

  answer(reviewer1, "skill:a-agreed", "security", "Checks input safety.");
  answer(reviewer2, "skill:a-agreed", "security", "Reviews permissions.");

  answer(reviewer1, "skill:b-absent", "documents-and-files", "Reads files.");
  answer(reviewer2, "skill:b-absent", "testing-and-quality", "Checks output.");

  answer(
    reviewer1,
    "skill:c-resolved",
    "data-and-analysis",
    "Summarizes rows.",
  );
  answer(reviewer2, "skill:c-resolved", "other", "Fits no other label.");

  answer(reviewer1, "skill:d-missing", "infrastructure", "Deploys service.");
  answer(reviewer2, "skill:d-missing", "", "Skipped for now.");

  const worksheetId = computeCategoryWorksheetId(worksheets);
  const adjudication = buildCategoryReviewAdjudication(worksheets, [
    {
      id: "skill:c-resolved",
      category: "data-and-analysis",
      reason: "Primary task is summarizing rows.",
      worksheetId,
    },
  ]);

  return { snapshot, worksheets, worksheetId, adjudication };
}

test("round-trips mixed adjudication and hands off accepted labels", () => {
  const { snapshot, worksheetId, adjudication } = buildSyntheticFixture();

  assert.match(worksheetId, /^worksheet:sha256:[0-9a-f]{64}$/);
  assert.deepEqual(adjudication.counts, {
    total: 4,
    agreed: 1,
    unresolved: 1,
    resolved: 1,
    missing: 1,
  });

  const roundTripped = parseCategoryReviewAdjudication(
    JSON.parse(JSON.stringify(adjudication)),
  );
  assert.deepEqual(roundTripped, adjudication);

  const absentRow = roundTripped.items.find(
    (item) => item.id === "skill:b-absent",
  );
  const describedRow = roundTripped.items.find(
    (item) => item.id === "skill:c-resolved",
  );
  assert.equal(Object.hasOwn(absentRow.listing, "description"), false);
  assert.equal(Object.hasOwn(describedRow.listing, "description"), true);
  assert.equal(describedRow.listing.description, "Synthetic gamma.");

  const handoff = handoffCategoryReviewLabels(roundTripped, snapshot);
  assert.equal(handoff.counts.accepted, 2);
  assert.equal(handoff.counts.excluded, 2);
});

test("distinguishes absent and empty descriptions during build and read", () => {
  const absentPair = createCategoryReviewWorksheet([
    entry("skill:item", "Item", null),
  ]);
  answer(absentPair.reviewers.reviewer1, "skill:item", "other", "One.");
  answer(absentPair.reviewers.reviewer2, "skill:item", "other", "Two.");

  const emptyPair = structuredClone(absentPair);
  emptyPair.reviewers.reviewer1.items[0].description = "";
  emptyPair.reviewers.reviewer2.items[0].description = "";

  const absentAdjudication = buildCategoryReviewAdjudication(absentPair);
  const emptyAdjudication = buildCategoryReviewAdjudication(emptyPair);

  assert.notEqual(
    absentAdjudication.worksheetId,
    emptyAdjudication.worksheetId,
  );
  assert.equal(
    Object.hasOwn(absentAdjudication.items[0].listing, "description"),
    false,
  );
  assert.equal(
    Object.hasOwn(emptyAdjudication.items[0].listing, "description"),
    true,
  );
  assert.equal(emptyAdjudication.items[0].listing.description, "");

  assert.deepEqual(
    parseCategoryReviewAdjudication(
      JSON.parse(JSON.stringify(emptyAdjudication)),
    ),
    emptyAdjudication,
  );

  const addedEmpty = structuredClone(absentAdjudication);
  addedEmpty.items[0].listing.description = "";
  assert.throws(
    () => parseCategoryReviewAdjudication(addedEmpty),
    /worksheetId mismatch/i,
  );

  const deletedEmpty = structuredClone(emptyAdjudication);
  delete deletedEmpty.items[0].listing.description;
  assert.throws(
    () => parseCategoryReviewAdjudication(deletedEmpty),
    /worksheetId mismatch/i,
  );
});

test("rejects changed name, description, ID, or worksheetId with consistent counts", () => {
  const { snapshot, adjudication } = buildSyntheticFixture();

  const cases = [
    {
      label: "changed name",
      mutate(doc) {
        doc.items[0].listing.name = "Alpha Renamed";
      },
    },
    {
      label: "changed description text",
      mutate(doc) {
        doc.items[0].listing.description = "Different alpha.";
      },
    },
    {
      label: "absent description replaced with empty string",
      mutate(doc) {
        doc.items[1].listing.description = "";
      },
    },
    {
      label: "description deleted",
      mutate(doc) {
        delete doc.items[2].listing.description;
      },
    },
    {
      label: "changed ID preserving sort order",
      mutate(doc) {
        doc.items[0].id = "skill:a-agreed-edited";
      },
    },
    {
      label: "changed worksheetId to nonblank string",
      mutate(doc) {
        doc.worksheetId = "worksheet:sha256:" + "0".repeat(64);
      },
    },
  ];

  for (const { label, mutate } of cases) {
    const tampered = structuredClone(adjudication);
    mutate(tampered);
    const before = structuredClone(tampered);

    assert.throws(
      () => parseCategoryReviewAdjudication(tampered),
      /worksheetId mismatch/i,
      `expected parser to reject ${label}`,
    );
    assert.throws(
      () => handoffCategoryReviewLabels(tampered, snapshot),
      /worksheetId mismatch/i,
      `expected handoff to reject ${label}`,
    );
    assert.deepEqual(tampered, before, `input mutated for ${label}`);
  }
});

test("changed reviewer reasons and valid resolutions keep worksheetId stable", () => {
  const { worksheets, worksheetId, adjudication } = buildSyntheticFixture();

  worksheets.reviewers.reviewer1.items.forEach((item) => {
    item.reason = `Updated reviewer 1 reason for ${item.id}.`;
  });
  worksheets.reviewers.reviewer2.items.forEach((item) => {
    item.reason = `Updated reviewer 2 reason for ${item.id}.`;
  });

  const withChangedReasons = buildCategoryReviewAdjudication(worksheets, [
    {
      id: "skill:b-absent",
      category: "testing-and-quality",
      reason: "Resolved after review.",
      worksheetId,
    },
    {
      id: "skill:c-resolved",
      category: "other",
      reason: "Updated resolution choice.",
      worksheetId,
    },
  ]);

  assert.equal(withChangedReasons.worksheetId, worksheetId);
  assert.notEqual(
    withChangedReasons.counts.resolved,
    adjudication.counts.resolved,
  );
  assert.deepEqual(
    parseCategoryReviewAdjudication(
      JSON.parse(JSON.stringify(withChangedReasons)),
    ),
    withChangedReasons,
  );
});

test("object key order does not affect worksheet identity or validation", () => {
  const { adjudication } = buildSyntheticFixture();
  const reordered = reverseKeys(adjudication);

  assert.deepEqual(Object.keys(reordered), [
    "counts",
    "items",
    "categories",
    "worksheetId",
  ]);
  assert.deepEqual(Object.keys(reordered.items[0].listing), [
    "description",
    "name",
  ]);

  const parsed = parseCategoryReviewAdjudication(reordered);
  assert.equal(parsed.worksheetId, adjudication.worksheetId);
  assert.deepEqual(parsed, adjudication);
});
