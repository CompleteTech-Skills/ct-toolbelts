import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  comparisonMarkdown,
  plainTextSearch,
} from "../experiments/index-comparison.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function fixedSearch(answers) {
  return async (query) => {
    if (!(query in answers)) {
      throw new Error(`Unexpected query: ${query}`);
    }
    return answers[query];
  };
}

test("plainTextSearch scores only name and description, ignores index fields, breaks ties by id, and returns at most five lines", async () => {
  const entries = [
    makeEntry({
      id: "skill:index-only",
      name: "Unrelated Name",
      description: "Does something else entirely",
      tasks: {
        value: [{ verb: "convert", object: "pdf invoice" }],
        origin: "worked-out",
      },
      category: { value: "documents-and-files", origin: "worked-out" },
      useCases: { value: ["convert pdf invoice"], origin: "worked-out" },
      sourceTags: ["pdf", "invoice"],
      sourceCategories: ["documents-and-files"],
      provider: { value: "pdf invoice provider", origin: "stated" },
    }),
    makeEntry({
      id: "skill:b",
      name: "PDF helper",
      description: "Extracts text",
    }),
    makeEntry({
      id: "skill:a",
      name: "PDF helper",
      description: "Reads pages",
    }),
    makeEntry({
      id: "skill:both",
      name: "PDF invoice",
      description: "Convert PDF to invoice summary",
    }),
    makeEntry({
      id: "skill:c",
      name: "PDF tool",
      description: "Handles files",
    }),
    makeEntry({
      id: "skill:d",
      name: "PDF viewer",
      description: "Opens files",
    }),
    makeEntry({
      id: "skill:e",
      name: "PDF merger",
      description: "Joins files",
    }),
  ];

  const search = plainTextSearch(entries);
  const answer = await search("PDF pdf invoice!!!");

  assert.deepEqual(answer.ids, [
    "skill:both",
    "skill:a",
    "skill:b",
    "skill:c",
    "skill:d",
  ]);
  assert.ok(!answer.ids.includes("skill:index-only"));

  const lines = answer.text.split("\n");
  assert.equal(lines.length, 5);
  assert.match(lines[0], /PDF invoice/);
  assert.match(lines[0], /Convert PDF to invoice summary/);
  assert.match(lines[1], /PDF helper/);
  assert.match(lines[1], /Reads pages/);
});

test("plainTextSearch drops zero scores and handles entries without description or with newlines", async () => {
  const entries = [
    makeEntry({
      id: "skill:no-desc",
      name: "Alpha\nbeta",
    }),
    makeEntry({
      id: "skill:unrelated",
      name: "Gamma",
      description: "Delta",
    }),
  ];
  const search = plainTextSearch(entries);

  const hit = await search("alpha");
  assert.deepEqual(hit.ids, ["skill:no-desc"]);
  assert.equal(hit.text.split("\n").length, 1);

  const empty = await search("nonexistent");
  assert.deepEqual(empty, { ids: [], text: "" });
});

test("sixth result is not counted as a hit", async () => {
  const jobs = [
    {
      id: "job-sixth",
      query: "find tool",
      rightIds: ["target"],
      wording: "same",
    },
  ];
  const index = fixedSearch({
    "find tool": {
      ids: ["r1", "r2", "r3", "r4", "r5", "target"],
      text: "six results text",
    },
  });
  const plain = fixedSearch({
    "find tool": {
      ids: ["r1", "r2", "r3", "r4", "target", "r6"],
      text: "six results text",
    },
  });

  const result = await compareSearches(jobs, index, plain);
  assert.equal(result.jobs[0].index.hit, false);
  assert.equal(result.jobs[0].plain.hit, true);
  assert.equal(result.jobs[0].worse, true);
  assert.equal(
    result.jobs[0].index.tokens,
    estimateItemSize("six results text"),
  );
  assert.equal(
    result.jobs[0].plain.tokens,
    estimateItemSize("six results text"),
  );
});

test("worse flag and markdown report include every job, split totals by wording, and escape pipes and line breaks", async () => {
  const jobs = [
    {
      id: "job|miss\nrow",
      query: "alpha",
      rightIds: ["a"],
      wording: "same",
    },
    {
      id: "job-more-tokens-hit",
      query: "beta",
      rightIds: ["b"],
      wording: "same",
    },
    {
      id: "job-more-tokens-miss",
      query: "gamma",
      rightIds: ["g"],
      wording: "different",
    },
    {
      id: "job-better",
      query: "delta",
      rightIds: ["d"],
      wording: "different",
    },
  ];

  const index = fixedSearch({
    alpha: { ids: ["x"], text: "short" },
    beta: { ids: ["b"], text: "a much longer index response text" },
    gamma: { ids: ["x"], text: "longer miss response text" },
    delta: { ids: ["d"], text: "ok" },
  });
  const plain = fixedSearch({
    alpha: { ids: ["a"], text: "short" },
    beta: { ids: ["b"], text: "tiny" },
    gamma: { ids: ["x"], text: "tiny" },
    delta: { ids: ["x"], text: "tiny" },
  });

  const comparison = await compareSearches(jobs, index, plain);

  assert.equal(comparison.jobs[0].worse, true);
  assert.equal(comparison.jobs[1].worse, true);
  assert.equal(comparison.jobs[2].worse, true);
  assert.equal(comparison.jobs[3].worse, false);

  assert.equal(comparison.totals.jobs, 4);
  assert.equal(comparison.totals.indexHits, 2);
  assert.equal(comparison.totals.plainHits, 2);

  const md = comparisonMarkdown(comparison);
  assert.ok(md.includes("job\\|miss row"));
  assert.ok(!md.includes("job|miss\nrow"));
  assert.ok(md.includes("job-more-tokens-hit"));
  assert.ok(md.includes("job-more-tokens-miss"));
  assert.ok(md.includes("job-better"));
  assert.ok(md.includes("same"));
  assert.ok(md.includes("different"));

  const worseSection = md.split("## Where the index did worse")[1];
  assert.ok(worseSection);
  assert.ok(worseSection.includes("job\\|miss row"));
  assert.ok(worseSection.includes("job-more-tokens-hit"));
  assert.ok(worseSection.includes("job-more-tokens-miss"));
  assert.ok(!worseSection.includes("job-better"));
  assert.ok(!worseSection.includes("None"));
});

test("markdown says None when index never did worse", async () => {
  const jobs = [
    {
      id: "good-job",
      query: "find",
      rightIds: ["a"],
      wording: "same",
    },
  ];
  const search = fixedSearch({
    find: { ids: ["a"], text: "same text" },
  });

  const comparison = await compareSearches(jobs, search, search);
  assert.equal(comparison.jobs[0].worse, false);

  const md = comparisonMarkdown(comparison);
  const worseSection = md.split("## Where the index did worse")[1];
  assert.ok(worseSection);
  assert.match(worseSection, /\bNone\b/);
});

test("a search failure rejects the run and is never counted as a miss", async () => {
  const jobs = [
    {
      id: "job-1",
      query: "hello",
      rightIds: ["a"],
      wording: "same",
    },
  ];
  const failing = async () => {
    throw new Error("search backend down");
  };
  const ok = fixedSearch({ hello: { ids: ["a"], text: "ok" } });

  await assert.rejects(
    () => compareSearches(jobs, failing, ok),
    /search backend down/,
  );
  await assert.rejects(
    () => compareSearches(jobs, ok, failing),
    /search backend down/,
  );
});

test("repeated runs produce identical results", async () => {
  const entries = [
    makeEntry({
      id: "skill:1",
      name: "Formatter",
      description: "Format TypeScript code",
    }),
    makeEntry({
      id: "skill:2",
      name: "Linter",
      description: "Check code quality",
    }),
  ];
  const jobs = [
    {
      id: "j1",
      query: "format code",
      rightIds: ["skill:1"],
      wording: "same",
    },
    {
      id: "j2",
      query: "tidy source",
      rightIds: ["skill:1"],
      wording: "different",
    },
  ];
  const plain = plainTextSearch(entries);
  const index = plainTextSearch(entries);

  const run1 = await compareSearches(jobs, index, plain);
  const run2 = await compareSearches(jobs, index, plain);
  assert.deepEqual(run1, run2);
  assert.equal(comparisonMarkdown(run1), comparisonMarkdown(run2));
});

test("invalid samples are refused before calling either search", async () => {
  let calls = 0;
  const spy = async () => {
    calls += 1;
    return { ids: [], text: "" };
  };

  await assert.rejects(() => compareSearches([], spy, spy));
  await assert.rejects(() =>
    compareSearches(
      [
        { id: "dup", query: "a", rightIds: ["x"], wording: "same" },
        { id: "dup", query: "b", rightIds: ["y"], wording: "different" },
      ],
      spy,
      spy,
    ),
  );
  await assert.rejects(() =>
    compareSearches(
      [{ id: "blank", query: "   ", rightIds: ["x"], wording: "same" }],
      spy,
      spy,
    ),
  );
  await assert.rejects(() =>
    compareSearches(
      [{ id: "empty-right", query: "a", rightIds: [], wording: "same" }],
      spy,
      spy,
    ),
  );

  assert.equal(calls, 0);
});
