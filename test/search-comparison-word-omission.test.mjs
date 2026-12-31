import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import { compareSearchWordOmissions } from "../packages/core/src/search-comparison-word-omission.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const sample = {
  id: "invoice",
  query: "invoice rows",
  rightIds: ["table", "sheet"],
  wording: "different",
};

const hit = { ids: ["table"], text: "abcd" };
const miss = { ids: [], text: "" };

test("keeps repeated occurrences separate and removes only the selected word around punctuation", async () => {
  const query = "  Café  Café,表-42!  ";
  const job = Object.freeze({
    ...sample,
    query,
    rightIds: Object.freeze([...sample.rightIds]),
  });
  const indexCalls = [];
  const plainCalls = [];
  const record = (calls) => async (text) => {
    calls.push(text);
    return hit;
  };
  const report = await compareSearchWordOmissions(
    [job],
    record(indexCalls),
    record(plainCalls),
  );
  const [row] = report.jobs;
  assert.equal(row.id, job.id);
  assert.equal(row.wording, "different");
  assert.equal(row.query, query);
  assert.deepEqual(row.rightIds, job.rightIds);
  assert.deepEqual(
    row.variants.map(({ position, word, query }) => [position, word, query]),
    [
      [1, "Café", "Café,表-42!"],
      [2, "Café", "Café  ,表-42!"],
      [3, "表", "Café  Café,-42!"],
      [4, "42", "Café  Café,表-!"],
    ],
  );
  const expected = [query, ...row.variants.map((variant) => variant.query)];
  assert.deepEqual(indexCalls, expected);
  assert.deepEqual(plainCalls, expected);
  assert.equal(report.originalTotals.jobs, 1);
  assert.equal(report.variantTotals.variants, 4);
});

test("attributes independent losses at the first-five cutoff and counts any accepted ID", async () => {
  const fifth = { ids: ["a", "b", "c", "d", "sheet"], text: "😀😀😀😀a" };
  const sixth = { ids: ["a", "b", "c", "d", "e", "table"], text: "abcd" };
  const report = await compareSearchWordOmissions(
    [sample],
    async (query) => (query === "rows" ? sixth : fifth),
    async (query) => (query === "invoice" ? sixth : hit),
  );
  const [{ original, variants }] = report.jobs;
  assert.deepEqual(original.index, { hit: true, tokens: 2 });
  assert.deepEqual(original.plain, { hit: true, tokens: 1 });
  assert.equal(original.worse, true);
  const [withoutInvoice, withoutRows] = variants;
  assert.equal(withoutInvoice.position, 1);
  assert.deepEqual(withoutInvoice.index, {
    hit: false,
    tokens: 1,
    hitChange: "lost",
    tokenDelta: -1,
  });
  assert.equal(withoutInvoice.plain.hitChange, "unchanged");
  assert.equal(withoutInvoice.worse, true);
  assert.equal(withoutRows.position, 2);
  assert.equal(withoutRows.index.hitChange, "unchanged");
  assert.deepEqual(withoutRows.plain, {
    hit: false,
    tokens: 1,
    hitChange: "lost",
    tokenDelta: 0,
  });
  assert.equal(withoutRows.worse, false);
  assert.deepEqual(report.variantTotals, {
    variants: 2,
    index: { hits: 1, hitsLost: 1, hitsGained: 0, tokens: 3, tokenDelta: -1 },
    plain: { hits: 1, hitsLost: 1, hitsGained: 0, tokens: 2, tokenDelta: 0 },
  });
});

test("counts identical shorter queries by position and compares each gain to the intact job", async () => {
  const calls = [];
  const search = async (query) => {
    calls.push(query);
    return query === "rows" ? hit : miss;
  };
  const report = await compareSearchWordOmissions(
    [{ ...sample, query: "rows rows" }],
    search,
    search,
  );
  assert.deepEqual(calls, [
    "rows rows",
    "rows rows",
    "rows",
    "rows",
    "rows",
    "rows",
  ]);
  assert.deepEqual(
    report.jobs[0].variants.map((v) => v.position),
    [1, 2],
  );
  for (const method of ["index", "plain"]) {
    assert.equal(report.jobs[0].original[method].hit, false);
    for (const variant of report.jobs[0].variants) {
      assert.equal(variant[method].hitChange, "gained");
      assert.equal(variant[method].tokenDelta, 1);
    }
    assert.deepEqual(report.variantTotals[method], {
      hits: 2,
      hitsLost: 0,
      hitsGained: 2,
      tokens: 2,
      tokenDelta: 2,
    });
  }
});

test("skips wordless inputs and empty omissions while retaining single-word originals", async () => {
  const empty = ["", " \r\n", "…?!"].map((query, i) => ({
    ...sample,
    id: String(i),
    query,
  }));
  const calls = [];
  const search = async (query) => {
    calls.push(query);
    return miss;
  };
  const skipped = await compareSearchWordOmissions(empty, search, search);
  assert.deepEqual(skipped.skippedJobIds, ["0", "1", "2"]);
  assert.equal(skipped.originalTotals.jobs, 0);
  assert.equal(skipped.variantTotals.variants, 0);
  const report = await compareSearchWordOmissions(
    [...empty, { ...sample, query: "(CSV)" }],
    search,
    search,
  );
  assert.deepEqual(calls, ["(CSV)", "(CSV)"]);
  assert.equal(report.originalTotals.jobs, 1);
  assert.deepEqual(report.jobs[0].variants, []);
  assert.equal(report.variantTotals.variants, 0);
});

test("validates jobs before searching and propagates a failed omission", async () => {
  const unused = async () => assert.fail("unexpected search");
  await assert.rejects(
    compareSearchWordOmissions([sample, sample], unused, unused),
    /repeated job id/,
  );
  await assert.rejects(
    compareSearchWordOmissions(
      [sample, { ...sample, id: "other", rightIds: [] }],
      unused,
      unused,
    ),
    /empty rightIds/,
  );
  const search = async (query) => {
    if (query === "rows") throw new Error("offline search failed");
    return hit;
  };
  await assert.rejects(
    compareSearchWordOmissions([sample], async () => hit, search),
    /offline search failed/,
  );
});

test("reproduces the shared offline comparison and keeps 92 omissions outside the 21 job totals", async () => {
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (s) => s.expectedIntent !== "no-search",
  ).map((s) => ({
    id: s.id,
    query: s.query.text,
    rightIds: s.acceptableResultIds,
    wording: s.wording === "literal" ? "same" : "different",
  }));
  const entries = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const index = async (text) => {
    const { result } = startLocalQuery(
      { all: () => [...entries] },
      { text, limit: 5 },
    );
    return {
      ids: result.hits.map((hit) => hit.id),
      text: result.hits.map((hit) => hit.line).join("\n"),
    };
  };
  const report = await compareSearchWordOmissions(
    jobs,
    index,
    plainTextSearch(entries),
  );
  assert.deepEqual(report.originalTotals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });
  assert.deepEqual(
    report.jobs.map(({ id, query, rightIds, wording }) => ({
      id,
      query,
      rightIds,
      wording,
    })),
    jobs,
  );
  assert.equal(report.jobs.filter((job) => job.original.worse).length, 21);
  assert.deepEqual(report.variantTotals, {
    variants: 92,
    index: {
      hits: 92,
      hitsLost: 0,
      hitsGained: 0,
      tokens: 11089,
      tokenDelta: -683,
    },
    plain: {
      hits: 92,
      hitsLost: 0,
      hitsGained: 0,
      tokens: 7675,
      tokenDelta: -508,
    },
  });
});
