import assert from "node:assert/strict";
import test from "node:test";
import { auditInferenceFilterLoss } from "../packages/core/src/inference-filter-loss-audit.ts";

const entry = (id, name, description, extra = {}) => ({
  id,
  name,
  description,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...extra,
});

test("measures category filter loss by query-entry pair across every result page", () => {
  const fixtures = [
    {
      entry: entry("miss", "Unrelated helper", "No matching terms."),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "ambiguous",
        "Cloud test dashboard",
        "Shows cloud test results.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "abstain",
        "Useful helper",
        "Cloud test helper workflow is intentionally unclear.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry("source-label", "Labelled helper", "Supports teams.", {
        sourceCategories: ["security"],
      }),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "multi-job",
        "Security audit helper",
        "Audits vulnerabilities.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "wrong-category",
        "Cloud security server monitor",
        "Audits vulnerabilities in cloud servers.",
      ),
      reviewedCategory: "security",
    },
    ...Array.from({ length: 6 }, (_, index) => ({
      entry: entry(
        `rank-${index}`,
        `Security tool ${index}`,
        "Audits security vulnerabilities.",
      ),
      reviewedCategory: "security",
    })),
  ];
  const queries = [
    {
      id: "job-a",
      text: "security audit vulnerabilities cloud test",
      category: "security",
    },
    {
      id: "job-b",
      text: "security audit vulnerabilities cloud test",
      category: "security",
    },
  ];
  const before = structuredClone(fixtures);

  const report = auditInferenceFilterLoss(fixtures, queries, { limit: 2 });

  assert.deepEqual(fixtures, before);
  assert.equal(report.evidence, "synthetic fixtures; not empirical listings");
  assert.equal(report.pairDenominator, 24);
  assert.equal(report.relevantPairs, 24);
  assert.equal(report.unfilteredVisible, 22);
  assert.equal(report.missingBeforeFiltering.count, 2);
  assert.deepEqual(report.missingBeforeFiltering.ids, [
    { queryId: "job-a", entryId: "miss" },
    { queryId: "job-b", entryId: "miss" },
  ]);
  assert.equal(report.inferenceAbstentions.count, 4);
  assert.deepEqual(report.inferenceAbstentions.ids, [
    { queryId: "job-a", entryId: "ambiguous" },
    { queryId: "job-a", entryId: "abstain" },
    { queryId: "job-b", entryId: "ambiguous" },
    { queryId: "job-b", entryId: "abstain" },
  ]);
  assert.equal(report.misclassifications.count, 2);
  assert.deepEqual(report.misclassifications.ids, [
    { queryId: "job-a", entryId: "wrong-category" },
    { queryId: "job-b", entryId: "wrong-category" },
  ]);
  assert.equal(report.inferredFilterVisible, 16);
  assert.equal(report.reviewedFilterVisible, 22);
  assert.equal(report.misclassifications.denominator, 22);
  assert.equal(report.inferenceAbstentions.denominator, 22);
  assert.equal(report.missingBeforeFiltering.denominator, 24);
  assert.ok(report.inferredFilterVisibleIds.includes("rank-5"));
  assert.ok(report.inferredFilterVisibleIds.includes("source-label"));
});

test("rejects duplicate IDs and inconsistent source labels without changing inputs", () => {
  const duplicate = entry("same", "Security tool", "Audits security.");
  assert.throws(
    () =>
      auditInferenceFilterLoss(
        [
          { entry: duplicate, reviewedCategory: "security" },
          { entry: duplicate, reviewedCategory: "security" },
        ],
        [{ id: "job", text: "security", category: "security" }],
      ),
    /duplicate fixture entry ID/,
  );
  assert.throws(
    () =>
      auditInferenceFilterLoss(
        [
          {
            entry: entry("bad", "Security tool", "Audits security.", {
              category: { value: "other", origin: "stated" },
            }),
            reviewedCategory: "security",
          },
        ],
        [{ id: "job", text: "security", category: "security" }],
      ),
    /must not contain a stated category/,
  );
});

test("keeps inferred searchable fields in the baseline and reviewed variant", () => {
  const fixtures = [
    {
      entry: entry("audit-helper", "Audit helper", "Audits vulnerabilities."),
      reviewedCategory: "security",
    },
  ];
  const queries = [
    { id: "security-query", text: "security", category: "security" },
  ];

  const report = auditInferenceFilterLoss(fixtures, queries);

  assert.equal(report.unfilteredVisible, 1);
  assert.equal(report.inferredFilterVisible, 1);
  assert.equal(report.reviewedFilterVisible, 1);
  assert.deepEqual(report.inferredFilterVisibleIds, ["audit-helper"]);
  assert.deepEqual(report.missingBeforeFiltering, {
    count: 0,
    denominator: 1,
    ids: [],
  });
});
