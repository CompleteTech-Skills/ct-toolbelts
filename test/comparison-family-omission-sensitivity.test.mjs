import assert from "node:assert/strict";
import test from "node:test";
import { compareFamilyOmissionSensitivity } from "../experiments/comparison-family-omission-sensitivity.ts";

function fixture() {
  const jobs = [
    {
      id: "a-literal",
      wording: "same",
      index: { hit: true, tokens: 3 },
      plain: { hit: true, tokens: 4 },
      worse: false,
    },
    {
      id: "a-para-1",
      wording: "different",
      index: { hit: true, tokens: 5 },
      plain: { hit: false, tokens: 6 },
      worse: false,
    },
    {
      id: "a-para-2",
      wording: "different",
      index: { hit: true, tokens: 7 },
      plain: { hit: true, tokens: 8 },
      worse: false,
    },
    {
      id: "b-literal",
      wording: "same",
      index: { hit: false, tokens: 7 },
      plain: { hit: true, tokens: 4 },
      worse: true,
    },
    {
      id: "c-literal",
      wording: "same",
      index: { hit: true, tokens: 12 },
      plain: { hit: true, tokens: 2 },
      worse: true,
    },
  ];
  const totals = jobs.reduce(
    (sum, job) => ({
      jobs: sum.jobs + 1,
      indexHits: sum.indexHits + Number(job.index.hit),
      plainHits: sum.plainHits + Number(job.plain.hit),
      indexTokens: sum.indexTokens + job.index.tokens,
      plainTokens: sum.plainTokens + job.plain.tokens,
    }),
    { jobs: 0, indexHits: 0, plainHits: 0, indexTokens: 0, plainTokens: 0 },
  );
  return {
    comparison: { jobs, totals },
    families: new Map([
      ["a-literal", "a"],
      ["a-para-1", "a"],
      ["a-para-2", "a"],
      ["b-literal", "b"],
      ["c-literal", "c"],
    ]),
  };
}

test("omits each family and recomputes both query and equal-family weighting", () => {
  const { comparison, families } = fixture();
  const report = compareFamilyOmissionSensitivity(comparison, families);
  const omittedA = report.omissions.find((row) => row.omittedFamily === "a");
  assert.deepEqual(omittedA.query.metrics, {
    indexHitRate: 0.5,
    plainHitRate: 1,
    indexMeanTokens: 9.5,
    plainMeanTokens: 3,
  });
  assert.equal(omittedA.query.winner, "plain");
  assert.equal(omittedA.query.change, "unchanged");
  assert.deepEqual(omittedA.equalFamily.metrics, {
    indexHitRate: 0.5,
    plainHitRate: 1,
    indexMeanTokens: 9.5,
    plainMeanTokens: 3,
  });
  assert.deepEqual(omittedA.query.worseIds, ["b-literal", "c-literal"]);
  assert.deepEqual(omittedA.equalFamily.worseIds, ["b-literal", "c-literal"]);

  const omittedB = report.omissions.find((row) => row.omittedFamily === "b");
  assert.equal(omittedB.query.winner, "index");
  assert.equal(omittedB.query.change, "reversed");
  assert.equal(omittedB.equalFamily.winner, "index");
  assert.equal(omittedB.equalFamily.change, "reversed");
  assert.deepEqual(omittedB.query.worseIds, ["c-literal"]);

  const omittedC = report.omissions.find((row) => row.omittedFamily === "c");
  assert.equal(omittedC.query.winner, "tied");
  assert.equal(omittedC.query.change, "became tied");
  assert.equal(omittedC.equalFamily.change, "unchanged");
  assert.deepEqual(omittedC.equalFamily.worseIds, ["b-literal"]);

  for (const omitted of report.omissions) {
    const remaining = comparison.jobs.filter(
      (job) => families.get(job.id) !== omitted.omittedFamily,
    );
    const direct = (rows) => ({
      indexHitRate:
        rows.reduce((n, job) => n + Number(job.index.hit), 0) / rows.length,
      plainHitRate:
        rows.reduce((n, job) => n + Number(job.plain.hit), 0) / rows.length,
      indexMeanTokens:
        rows.reduce((n, job) => n + job.index.tokens, 0) / rows.length,
      plainMeanTokens:
        rows.reduce((n, job) => n + job.plain.tokens, 0) / rows.length,
    });
    assert.deepEqual(omitted.query.metrics, direct(remaining));
    const leftFamilies = [
      ...new Set(remaining.map((job) => families.get(job.id))),
    ];
    const familyMeans = leftFamilies.map((family) =>
      direct(remaining.filter((job) => families.get(job.id) === family)),
    );
    assert.deepEqual(omitted.equalFamily.metrics, {
      indexHitRate:
        familyMeans.reduce((n, row) => n + row.indexHitRate, 0) /
        familyMeans.length,
      plainHitRate:
        familyMeans.reduce((n, row) => n + row.plainHitRate, 0) /
        familyMeans.length,
      indexMeanTokens:
        familyMeans.reduce((n, row) => n + row.indexMeanTokens, 0) /
        familyMeans.length,
      plainMeanTokens:
        familyMeans.reduce((n, row) => n + row.plainMeanTokens, 0) /
        familyMeans.length,
    });
  }
});

test("reports no data when omission removes the only family", () => {
  const comparison = {
    jobs: [
      {
        id: "solo",
        wording: "same",
        index: { hit: true, tokens: 1 },
        plain: { hit: true, tokens: 1 },
        worse: false,
      },
    ],
    totals: {
      jobs: 1,
      indexHits: 1,
      plainHits: 1,
      indexTokens: 1,
      plainTokens: 1,
    },
  };
  const report = compareFamilyOmissionSensitivity(
    comparison,
    new Map([["solo", "only"]]),
  );
  assert.deepEqual(report.omissions[0].query, {
    metrics: null,
    winner: "no data",
    change: "no data",
    worseIds: [],
  });
  assert.deepEqual(report.omissions[0].equalFamily, report.omissions[0].query);
});
