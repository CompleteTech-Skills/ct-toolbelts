import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { auditInferenceFilterLoss } from "../packages/core/src/inference-filter-loss-audit.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";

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

function oracleAllSearchIds(entries, text, limit) {
  const ids = new Set();
  let offset = 0;
  while (true) {
    const page = searchIndex(entries, { text, limit, offset });
    for (const hit of page.hits) ids.add(hit.id);
    if (page.nextOffset === undefined) break;
    offset = page.nextOffset;
  }
  return ids;
}

function oracleAudit(fixtures, queries, limit = 50) {
  const inferredEntries = fixtures.map(({ entry: item }) =>
    inferFields(structuredClone(item)),
  );
  const reviewedEntries = inferredEntries.map((item) => {
    const reviewedCategory = fixtures.find(
      (fixture) => fixture.entry.id === item.id,
    ).reviewedCategory;
    return {
      ...structuredClone(item),
      category: { value: reviewedCategory, origin: "stated" },
    };
  });

  const pairDenominator = fixtures.length * queries.length;
  let relevantPairs = 0;
  let unfilteredVisible = 0;
  let inferredFilterVisible = 0;
  let reviewedFilterVisible = 0;
  const inferredFilterVisibleIds = [];
  const missingIds = [];
  const abstentionIds = [];
  const misclassificationIds = [];

  for (const query of queries) {
    const relevant = fixtures.filter(
      ({ reviewedCategory }) => reviewedCategory === query.category,
    );
    relevantPairs += relevant.length;
    const baseline = oracleAllSearchIds(inferredEntries, query.text, limit);
    const inferredResult = oracleAllSearchIds(
      inferredEntries.filter((item) => item.category?.value === query.category),
      query.text,
      limit,
    );
    const reviewedResult = oracleAllSearchIds(
      reviewedEntries.filter((item) => item.category?.value === query.category),
      query.text,
      limit,
    );

    for (const fixture of relevant) {
      const id = fixture.entry.id;
      const inBaseline = baseline.has(id);
      if (inBaseline) unfilteredVisible += 1;
      if (inBaseline && inferredResult.has(id)) {
        inferredFilterVisible += 1;
        inferredFilterVisibleIds.push(id);
      }
      if (inBaseline && reviewedResult.has(id)) reviewedFilterVisible += 1;

      const pair = { queryId: query.id, entryId: id };
      if (!inBaseline) {
        missingIds.push(pair);
        continue;
      }
      const inferred = inferredEntries.find((item) => item.id === id)?.category
        ?.value;
      if (
        inferred === undefined ||
        (inferred === "other" && query.category !== "other")
      ) {
        abstentionIds.push(pair);
      } else if (inferred !== fixture.reviewedCategory) {
        misclassificationIds.push(pair);
      }
    }
  }

  return {
    evidence: "synthetic fixtures; not empirical listings",
    pairDenominator,
    relevantPairs,
    unfilteredVisible,
    inferredFilterVisible,
    reviewedFilterVisible,
    inferredFilterVisibleIds,
    missingBeforeFiltering: {
      count: missingIds.length,
      denominator: relevantPairs,
      ids: missingIds,
    },
    inferenceAbstentions: {
      count: abstentionIds.length,
      denominator: unfilteredVisible,
      ids: abstentionIds,
    },
    misclassifications: {
      count: misclassificationIds.length,
      denominator: unfilteredVisible,
      ids: misclassificationIds,
    },
  };
}

function buildSyntheticFixtures() {
  return [
    {
      entry: entry("miss", "Unrelated helper", "No matching terms."),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "abstain-tie",
        "Cloud test dashboard",
        "Shows cloud test results.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "abstain-vague",
        "Useful helper",
        "Cloud test helper workflow is intentionally unclear.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "wrong-infra",
        "Cloud security server monitor",
        "Audits vulnerabilities in cloud servers.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry("label-match", "General helper", "Supports teams.", {
        sourceCategories: ["security"],
        sourceTags: ["infrastructure"],
      }),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "worked-out-input",
        "Audit helper",
        "Audits vulnerabilities.",
        {
          category: { value: "infrastructure", origin: "worked-out" },
        },
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "reviewed-other",
        "General helper",
        "Supports everyday work.",
      ),
      reviewedCategory: "other",
    },
    {
      entry: entry(
        "infra-only",
        "Container deploy helper",
        "Deploys containers to cloud servers.",
      ),
      reviewedCategory: "infrastructure",
    },
    ...Array.from({ length: 6 }, (_, index) => ({
      entry: entry(
        `sec-rank-${index}`,
        `Security tool ${index}`,
        "Audits security vulnerabilities.",
      ),
      reviewedCategory: "security",
    })),
  ];
}

test("matches direct paginated oracle across limits 1, 3, and 50", () => {
  const fixtures = buildSyntheticFixtures();
  const queries = [
    {
      id: "sec-repeat-1",
      text: "security audit vulnerabilities cloud test",
      category: "security",
    },
    {
      id: "sec-repeat-2",
      text: "security audit vulnerabilities cloud test",
      category: "security",
    },
    {
      id: "label-word-query",
      text: "security infrastructure",
      category: "security",
    },
    {
      id: "absent-category",
      text: "security audit",
      category: "communication",
    },
    {
      id: "absent-inferred-matches",
      text: "cloud container",
      category: "documents-and-files",
    },
    {
      id: "other-category",
      text: "helper",
      category: "other",
    },
  ];
  const beforeFixtures = structuredClone(fixtures);
  const beforeQueries = structuredClone(queries);

  for (const limit of [1, 3, 50]) {
    const actual = auditInferenceFilterLoss(fixtures, queries, { limit });
    const expected = oracleAudit(fixtures, queries, limit);
    assert.deepEqual(actual, expected, `limit=${limit} must match oracle`);
  }

  assert.deepEqual(fixtures, beforeFixtures);
  assert.deepEqual(queries, beforeQueries);
});

test("keeps separate unfiltered, inferred, and reviewed populations for label words", () => {
  const fixtures = [
    {
      entry: entry("only-via-reviewed", "Neutral helper", "Supports teams."),
      reviewedCategory: "security",
    },
    {
      entry: entry(
        "wrong-guess",
        "Cloud security server monitor",
        "Audits vulnerabilities in cloud servers.",
      ),
      reviewedCategory: "security",
    },
    {
      entry: entry("source-tag-match", "Neutral helper", "Supports teams.", {
        sourceTags: ["security"],
      }),
      reviewedCategory: "security",
    },
  ];
  const queries = [
    { id: "q-label", text: "security", category: "security" },
    { id: "q-absent", text: "security", category: "communication" },
  ];

  const report = auditInferenceFilterLoss(fixtures, queries, { limit: 1 });
  const expected = oracleAudit(fixtures, queries, 1);

  assert.deepEqual(report, expected);
  assert.equal(report.evidence, "synthetic fixtures; not empirical listings");
  assert.equal(report.pairDenominator, 6);
  assert.equal(report.relevantPairs, 3);
  assert.equal(report.unfilteredVisible, 2);
  assert.equal(report.inferredFilterVisible, 1);
  assert.equal(report.reviewedFilterVisible, 2);
  assert.deepEqual(report.inferredFilterVisibleIds, ["source-tag-match"]);
  assert.deepEqual(report.missingBeforeFiltering, {
    count: 1,
    denominator: 3,
    ids: [{ queryId: "q-label", entryId: "only-via-reviewed" }],
  });
  assert.deepEqual(report.inferenceAbstentions, {
    count: 0,
    denominator: 2,
    ids: [],
  });
  assert.deepEqual(report.misclassifications, {
    count: 1,
    denominator: 2,
    ids: [{ queryId: "q-label", entryId: "wrong-guess" }],
  });
});

test("produces identical reports across page limits for multi-page result sets", () => {
  const fixtures = Array.from({ length: 12 }, (_, index) => ({
    entry: entry(
      `item-${String(index).padStart(2, "0")}`,
      `Security helper ${index}`,
      "Audits security vulnerabilities.",
    ),
    reviewedCategory: "security",
  }));
  const queries = [
    { id: "paged-q1", text: "security audit", category: "security" },
    { id: "paged-q2", text: "security audit", category: "security" },
  ];

  const reportLimitOne = auditInferenceFilterLoss(fixtures, queries, {
    limit: 1,
  });
  const reportLimitThree = auditInferenceFilterLoss(fixtures, queries, {
    limit: 3,
  });
  const reportLimitFifty = auditInferenceFilterLoss(fixtures, queries, {
    limit: 50,
  });
  assert.deepEqual(reportLimitOne, reportLimitThree);
  assert.deepEqual(reportLimitOne, reportLimitFifty);
  assert.deepEqual(reportLimitOne, oracleAudit(fixtures, queries, 1));
});

test("rejects stated categories, duplicate IDs, and out-of-range limits", () => {
  const valid = entry("ok", "Security helper", "Audits security.");

  assert.throws(
    () =>
      auditInferenceFilterLoss(
        [
          {
            entry: entry("stated", "Security helper", "Audits security.", {
              category: { value: "security", origin: "stated" },
            }),
            reviewedCategory: "security",
          },
        ],
        [{ id: "q", text: "security", category: "security" }],
      ),
    /must not contain a stated category/,
  );

  assert.throws(
    () =>
      auditInferenceFilterLoss(
        [
          { entry: valid, reviewedCategory: "security" },
          { entry: valid, reviewedCategory: "security" },
        ],
        [{ id: "q", text: "security", category: "security" }],
      ),
    /duplicate fixture entry ID/,
  );

  assert.throws(
    () =>
      auditInferenceFilterLoss(
        [{ entry: valid, reviewedCategory: "security" }],
        [
          { id: "dup", text: "security", category: "security" },
          { id: "dup", text: "audit", category: "security" },
        ],
      ),
    /duplicate query ID/,
  );

  for (const limit of [0, -1, 51, 1.5]) {
    assert.throws(
      () =>
        auditInferenceFilterLoss(
          [{ entry: valid, reviewedCategory: "security" }],
          [{ id: "q", text: "security", category: "security" }],
          { limit },
        ),
      RangeError,
    );
  }
});
