import assert from "node:assert/strict";
import test from "node:test";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { measureCategoryAgreementRetestStability } from "../packages/core/src/category-agreement-retest-stability.ts";

function item(id, category, overrides = {}) {
  return {
    id,
    name: id,
    description: `Synthetic ${id}`,
    category,
    ...overrides,
  };
}

function worksheet(reviewer, items) {
  return { reviewer, categories: [...CATEGORIES], items };
}

function measure(rows) {
  const [a0, a1, b0, b1] = rows;
  return measureCategoryAgreementRetestStability(
    worksheet("reviewer-a", a0),
    worksheet("reviewer-a", a1),
    worksheet("reviewer-b", b0),
    worksheet("reviewer-b", b1),
  );
}

test("classifies every agreement transition by listing ID and keeps exclusions separate", () => {
  const first = [
    item("stable", "other"),
    item("different-category", "security"),
    item("new-disagreement", "security"),
    item("resolved", "documents-and-files"),
    item("persistent", "security"),
    item("unanswered", ""),
    item("changed", "testing-and-quality", { description: "old" }),
    item("same-name-id-1", "other"),
    item("same-name-id-2", "other"),
  ];
  const second = [
    item("stable", "other"),
    item("different-category", "data-and-analysis"),
    item("new-disagreement", "security"),
    item("resolved", "security"),
    item("persistent", "documents-and-files"),
    item("unanswered", "research-and-search"),
    item("changed", "testing-and-quality", { description: "new" }),
    item("same-name-id-1", "other"),
    item("same-name-id-2", "other"),
  ];
  const third = [
    item("stable", "other"),
    item("different-category", "security"),
    item("new-disagreement", "security"),
    item("resolved", "security"),
    item("persistent", "software-development"),
    item("unanswered", ""),
    item("changed", "testing-and-quality", { description: "old" }),
    item("same-name-id-1", "other"),
    item("same-name-id-2", "other"),
  ];
  const fourth = [
    item("stable", "other"),
    item("different-category", "data-and-analysis"),
    item("new-disagreement", "documents-and-files"),
    item("resolved", "security"),
    item("persistent", "software-development"),
    item("unanswered", "research-and-search"),
    item("changed", "testing-and-quality", { description: "old" }),
    item("same-name-id-1", "other"),
    item("same-name-id-2", "other"),
  ];
  // Shuffle worksheet order to prove alignment uses listing IDs.
  const shuffled = [first, second, third, fourth].map((xs) =>
    [...xs].reverse(),
  );
  const report = measure(shuffled);

  assert.deepEqual(report.counts, {
    totalUniqueListings: 9,
    comparableAnsweredPairs: 7,
    stableAgreement: 3,
    agreementOnDifferentCategory: 1,
    newDisagreement: 1,
    resolvedDisagreement: 1,
    persistentDisagreement: 1,
    unansweredRows: 1,
    changedListings: 1,
    missingListings: 0,
  });
  assert.deepEqual(
    report.transitions.map((row) => [row.id, row.status]),
    [
      ["changed", "changed-evidence"],
      ["different-category", "agreement-on-different-category"],
      ["new-disagreement", "new-disagreement"],
      ["persistent", "persistent-disagreement"],
      ["resolved", "resolved-disagreement"],
      ["same-name-id-1", "stable-agreement"],
      ["same-name-id-2", "stable-agreement"],
      ["stable", "stable-agreement"],
      ["unanswered", "unanswered"],
    ],
  );
  assert.deepEqual(
    report.changedListings.map((row) => row.id),
    ["changed"],
  );
  assert.equal(report.agreement.rate, 4 / 5);
});

test("reviewer argument order and worksheet row order do not affect the report", () => {
  const rows = [
    [item("x", "security"), item("y", "other")],
    [item("y", "other"), item("x", "security")],
    [item("y", "other"), item("x", "documents-and-files")],
    [item("x", "documents-and-files"), item("y", "other")],
  ];
  const normal = measure(rows);
  const swapped = measureCategoryAgreementRetestStability(
    worksheet("reviewer-b", rows[2]),
    worksheet("reviewer-b", rows[3]),
    worksheet("reviewer-a", rows[0]),
    worksheet("reviewer-a", rows[1]),
  );
  assert.deepEqual(swapped, normal);
});

test("reports no comparable answers with a null rate and treats other as an answer", () => {
  const report = measure([
    [item("x", "")],
    [item("x", "")],
    [item("x", "other")],
    [item("x", "other")],
  ]);
  assert.equal(report.counts.comparableAnsweredPairs, 0);
  assert.equal(report.agreement.rate, null);
  assert.equal(report.counts.unansweredRows, 1);
  const other = measure([
    [item("x", "other")],
    [item("x", "other")],
    [item("x", "other")],
    [item("x", "other")],
  ]);
  assert.equal(other.counts.comparableAnsweredPairs, 1);
  assert.equal(other.counts.stableAgreement, 1);
});

test("rejects reviewer mismatches and duplicate listing IDs", () => {
  const empty = worksheet("reviewer-a", []);
  assert.throws(
    () =>
      measureCategoryAgreementRetestStability(
        empty,
        empty,
        worksheet("reviewer-b", []),
        worksheet("reviewer-c", []),
      ),
    /same reviewer/i,
  );
  const duplicate = worksheet("reviewer-a", [
    item("x", "other"),
    item("x", "security"),
  ]);
  assert.throws(
    () =>
      measureCategoryAgreementRetestStability(
        duplicate,
        duplicate,
        worksheet("reviewer-b", []),
        worksheet("reviewer-b", []),
      ),
    /duplicate listing IDs/i,
  );
});
