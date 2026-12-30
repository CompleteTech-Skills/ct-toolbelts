import assert from "node:assert/strict";
import test from "node:test";
import { compareSearches } from "../experiments/index-comparison.ts";
import {
  breakdownByResultKind,
  kindBreakdownMarkdown,
} from "../experiments/search-regression-by-kind.ts";
import { SYNTHETIC_INDEX_ENTRIES } from "./fixtures/search-choice-samples.mjs";

function entry(id, kind) {
  return {
    id,
    name: id,
    kind: { value: kind, origin: "stated" },
    sources: { value: ["fixture"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
}

test("groups alternatives by expected kind and reconciles all comparison totals", async () => {
  const entries = [
    ...SYNTHETIC_INDEX_ENTRIES,
    entry("tool:alternate-pdf", "tool"),
    entry("belt:sample", "belt"),
  ];
  const jobs = [
    {
      id: "skill-alternatives",
      query: "skill",
      rightIds: ["skill:house-style-lint", "skill:release-notes-guide"],
      wording: "same",
    },
    {
      id: "tool-alternatives",
      query: "tool",
      rightIds: ["tool:alternate-pdf", "tool:pdf-extract"],
      wording: "different",
    },
    { id: "belt", query: "belt", rightIds: ["belt:sample"], wording: "same" },
    {
      id: "mixed",
      query: "mix",
      rightIds: ["skill:house-style-lint", "tool:alternate-pdf"],
      wording: "same",
    },
    {
      id: "missing",
      query: "missing",
      rightIds: ["tool:not-in-index"],
      wording: "same",
    },
  ];
  const answers = new Map([
    ["skill", { ids: ["skill:house-style-lint"], text: "skill result" }],
    ["tool", { ids: ["tool:alternate-pdf"], text: "tool result" }],
    ["belt", { ids: ["belt:sample"], text: "belt result" }],
    ["mix", { ids: ["skill:team-commit-format"], text: "mixed result" }],
    ["missing", { ids: ["tool:not-in-index"], text: "missing result" }],
  ]);
  const comparison = await compareSearches(
    jobs,
    async (query) => answers.get(query),
    async (query) =>
      query === "mix"
        ? {
            ids: ["skill:house-style-lint", "tool:alternate-pdf"],
            text: "plain mixed",
          }
        : { ids: [], text: "plain" },
  );
  const breakdown = breakdownByResultKind(comparison, jobs, entries);
  const byKind = Object.fromEntries(
    breakdown.groups.map((group) => [group.kind, group]),
  );

  assert.deepEqual(byKind.skill.jobs, ["skill-alternatives"]);
  assert.deepEqual(byKind.tool.jobs, ["tool-alternatives"]);
  assert.deepEqual(byKind.belt.jobs, ["belt"]);
  assert.deepEqual(byKind.mixed.jobs, ["mixed"]);
  assert.deepEqual(byKind.unresolved.jobs, ["missing"]);
  assert.deepEqual(byKind.unresolved.unresolvedReferences, [
    { jobId: "missing", rightId: "tool:not-in-index" },
  ]);
  assert.deepEqual(breakdown.plainOnlyJobs, ["mixed"]);
  assert.deepEqual(breakdown.totals, comparison.totals);
  assert.match(kindBreakdownMarkdown(breakdown), /missing: tool:not-in-index/);
});

test("keeps empty groups and excludes an acceptable result outside the first five", async () => {
  const jobs = [
    {
      id: "sixth",
      query: "query",
      rightIds: ["skill:target"],
      wording: "same",
    },
  ];
  const ids = [
    "skill:a",
    "skill:b",
    "skill:c",
    "skill:d",
    "skill:e",
    "skill:target",
  ];
  const entries = ids.map((id) => entry(id, "skill"));
  const comparison = await compareSearches(
    jobs,
    async () => ({ ids, text: "six results" }),
    async () => ({ ids: [], text: "" }),
  );
  const breakdown = breakdownByResultKind(comparison, jobs, entries);

  assert.equal(comparison.jobs[0].index.hit, false);
  assert.deepEqual(
    breakdown.groups.map((group) => [group.kind, group.totals.jobs]),
    [
      ["skill", 1],
      ["belt", 0],
      ["tool", 0],
      ["mixed", 0],
      ["unresolved", 0],
    ],
  );
  assert.deepEqual(breakdown.totals, comparison.totals);
});
