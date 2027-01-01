import assert from "node:assert/strict";
import test from "node:test";
import {
  compareMissingEntries,
  missingEntriesMarkdown,
  buildMissingEntriesReport,
} from "../experiments/search-comparison-missing-entries.ts";

function entry(id, name = id) {
  return { id, name, description: `Description for ${name}` };
}

function answer(ids, text = ids.join("\n")) {
  return { ids, text };
}

test("classifies all, some, and no acceptable corpus entries across both hit outcomes", async () => {
  const jobs = [
    { id: "all", query: "all", rightIds: ["a", "b"], wording: "same" },
    {
      id: "some",
      query: "some",
      rightIds: ["c", "missing"],
      wording: "different",
    },
    { id: "none", query: "none", rightIds: ["absent"], wording: "different" },
  ];
  const report = await compareMissingEntries(
    jobs,
    [entry("a"), entry("b"), entry("c")],
    async (query) =>
      answer(query === "all" ? ["a"] : query === "some" ? ["x", "c"] : ["x"]),
    async (query) =>
      answer(query === "all" ? ["b"] : query === "some" ? ["c"] : []),
  );

  assert.deepEqual(
    report.jobs.map(({ id, coverage, outcome }) => ({ id, coverage, outcome })),
    [
      { id: "all", coverage: "all", outcome: "both-hit" },
      { id: "none", coverage: "none", outcome: "both-miss" },
      { id: "some", coverage: "some", outcome: "both-hit" },
    ],
  );
  assert.deepEqual(report.groups.all, {
    jobs: 1,
    indexHits: 1,
    plainHits: 1,
    indexTokens: 1,
    plainTokens: 1,
    outcomes: {
      "both-hit": 1,
      "index-only": 0,
      "plain-only": 0,
      "both-miss": 0,
    },
  });
  assert.deepEqual(report.groups.some, {
    jobs: 1,
    indexHits: 1,
    plainHits: 1,
    indexTokens: 1,
    plainTokens: 1,
    outcomes: {
      "both-hit": 1,
      "index-only": 0,
      "plain-only": 0,
      "both-miss": 0,
    },
  });
  assert.deepEqual(report.groups.none, {
    jobs: 1,
    indexHits: 0,
    plainHits: 0,
    indexTokens: 1,
    plainTokens: 0,
    outcomes: {
      "both-hit": 0,
      "index-only": 0,
      "plain-only": 0,
      "both-miss": 1,
    },
  });
  assert.deepEqual(report.totals, report.comparison.totals);
});

test("entry removal changes coverage while restoration returns the deterministic baseline", async () => {
  const jobs = [
    {
      id: "alternatives",
      query: "unusual phrasing",
      rightIds: ["a", "b"],
      wording: "different",
    },
  ];
  const entries = [entry("a"), entry("b")];
  const index = async () => answer(["a"]);
  const plain = async () => answer(["b"]);

  const present = await compareMissingEntries(jobs, entries, index, plain);
  const removed = await compareMissingEntries(jobs, [entries[0]], index, plain);
  const restored = await compareMissingEntries(jobs, entries, index, plain);

  assert.equal(present.jobs[0].coverage, "all");
  assert.equal(removed.jobs[0].coverage, "some");
  assert.equal(removed.jobs[0].index.hit, true);
  assert.equal(removed.jobs[0].plain.hit, true);
  assert.deepEqual(restored, present);
});

test("default fixture report is stable and grouped totals retain baseline denominators", async () => {
  const first = await buildMissingEntriesReport();
  const second = await buildMissingEntriesReport();
  assert.deepEqual(first, second);
  assert.equal(first.jobs.length, first.comparison.totals.jobs);
  assert.deepEqual(first.totals, first.comparison.totals);
  assert.equal(
    Object.values(first.groups).reduce((n, group) => n + group.jobs, 0),
    first.totals.jobs,
  );
  assert.equal(missingEntriesMarkdown(first), missingEntriesMarkdown(second));
  assert.match(missingEntriesMarkdown(first), /HOLD pending #186, #83/);
  assert.match(missingEntriesMarkdown(first), /estimated tokens/);
  assert.match(missingEntriesMarkdown(first), /none/);
});
