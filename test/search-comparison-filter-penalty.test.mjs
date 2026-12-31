import assert from "node:assert/strict";
import test from "node:test";
import { compareFilterPenalty } from "../packages/core/src/search-comparison-filter-penalty.ts";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { startLocalQuery } from "../packages/core/src/local-query-pages.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const answer = (ids, text = ids.join("\n")) => ({ ids, text });

function searchFrom(map, calls, label) {
  return async (job) => {
    calls.push(`${label}:${job.id}`);
    return map[job.id];
  };
}

test("compares baseline, unfiltered and filtered top-five results and classifies filter outcomes", async () => {
  const jobs = [
    {
      id: "loss",
      query: "paraphrased",
      rightIds: ["right"],
      filter: { category: "writing-and-content" },
    },
    {
      id: "below",
      query: "move",
      rightIds: ["right"],
      filter: { kind: "skill" },
    },
    {
      id: "recover",
      query: "recover",
      rightIds: ["right"],
      filter: { task: "docs" },
    },
    {
      id: "replace",
      query: "replace",
      rightIds: ["first", "second"],
      filter: { useCase: "release" },
    },
    {
      id: "same",
      query: "same",
      rightIds: ["right"],
      filter: { category: "testing-and-quality" },
    },
    {
      id: "baseline-miss-same-index-hit",
      query: "release",
      rightIds: ["right"],
      filter: { kind: "belt" },
    },
    { id: "unfiltered", query: "none", rightIds: ["right"] },
  ];
  const calls = [];
  const comparison = await compareFilterPenalty(
    jobs,
    searchFrom(
      {
        loss: answer(["right"], "plain loss"),
        below: answer(["right"], "plain below"),
        recover: answer(["other"], "plain recover"),
        replace: answer(["first"], "plain replace"),
        same: answer(["right"], "plain same"),
        "baseline-miss-same-index-hit": answer([]),
        unfiltered: answer(["right"], "plain unfiltered"),
      },
      calls,
      "plain",
    ),
    searchFrom(
      {
        loss: answer(["right"], "index loss"),
        below: answer(["right"], "index below"),
        recover: answer(["other"], "index recover"),
        replace: answer(["first"], "index replace"),
        same: answer(["right"], "index same"),
        "baseline-miss-same-index-hit": answer(["right"]),
        unfiltered: answer(["right"], "index unfiltered"),
      },
      calls,
      "index",
    ),
    searchFrom(
      {
        loss: answer(["wrong"], "filtered loss"),
        below: answer(["wrong", "a", "b", "c", "d", "right"], "filtered below"),
        recover: answer(["right"], "filtered recover"),
        replace: answer(["second"], "filtered replace"),
        same: answer(["right"], "filtered same"),
        "baseline-miss-same-index-hit": answer(["right"]),
      },
      calls,
      "filtered",
    ),
  );

  assert.deepEqual(
    comparison.jobs.map((job) => job.outcome),
    [
      "complete-loss",
      "below-fifth",
      "recovery",
      "replacement",
      "unchanged",
      "unchanged",
      "no-filter",
    ],
  );
  assert.equal(comparison.jobs[0].filtered.tokens, 4);
  assert.equal(comparison.jobs[1].filtered.correctRank, 6);
  assert.equal(comparison.jobs[2].unfiltered.hit, false);
  assert.equal(comparison.jobs[3].filtered.acceptableIds[0], "second");
  assert.equal(comparison.affectedJobIds.includes("loss"), true);
  assert.deepEqual(calls, [
    "plain:loss",
    "index:loss",
    "filtered:loss",
    "plain:below",
    "index:below",
    "filtered:below",
    "plain:recover",
    "index:recover",
    "filtered:recover",
    "plain:replace",
    "index:replace",
    "filtered:replace",
    "plain:same",
    "index:same",
    "filtered:same",
    "plain:baseline-miss-same-index-hit",
    "index:baseline-miss-same-index-hit",
    "filtered:baseline-miss-same-index-hit",
    "plain:unfiltered",
    "index:unfiltered",
  ]);
});

test("uses all acceptable ids when classifying a replacement", async () => {
  const comparison = await compareFilterPenalty(
    [
      {
        id: "multi",
        query: "release",
        rightIds: ["wrong", "right"],
        filter: { category: "writing-and-content" },
      },
    ],
    searchFrom(
      {
        multi: answer(["wrong"]),
      },
      [],
      "plain",
    ),
    searchFrom(
      {
        multi: answer(["wrong", "right"]),
      },
      [],
      "index",
    ),
    searchFrom(
      {
        multi: answer(["right"]),
      },
      [],
      "filtered",
    ),
  );
  assert.deepEqual(
    comparison.jobs.map((job) => job.outcome),
    ["replacement"],
  );
  assert.deepEqual(comparison.affectedJobIds, []);
});

test("runs an inferred category filter against the real local query", async () => {
  const entry = {
    id: "belt:release",
    name: "Software Release",
    description: "Publish a software release.",
    kind: { value: "belt", origin: "stated" },
    sources: { value: ["https://example.test/release"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  };
  const index = { all: () => [entry] };
  const runQuery = (filter) => {
    const result = startLocalQuery(index, {
      text: "release",
      ...(filter === undefined ? {} : { filters: filter }),
    }).result;
    return answer(
      result.hits.map((hit) => hit.id),
      result.hits.map((hit) => hit.line).join("\n"),
    );
  };
  const inferred = startLocalQuery(index, { text: "release" }).details(
    "belt:release",
  );
  assert.deepEqual(inferred.category, {
    value: "software-development",
    origin: "worked-out",
  });
  assert.deepEqual(runQuery().ids, ["belt:release"]);
  assert.deepEqual(runQuery({ category: "software-development" }).ids, [
    "belt:release",
  ]);

  const comparison = await compareFilterPenalty(
    [
      {
        id: "wrong-category",
        query: "release",
        rightIds: ["belt:release"],
        filter: { category: "writing-and-content" },
      },
    ],
    async () => answer([]),
    async () => runQuery(),
    async (job) => runQuery(job.filter),
  );
  assert.equal(comparison.jobs[0].outcome, "complete-loss");
  assert.deepEqual(comparison.affectedJobIds, ["wrong-category"]);
});

test("rejects invalid jobs before invoking any search", async () => {
  let calls = 0;
  const search = async () => {
    calls += 1;
    return answer([]);
  };
  await assert.rejects(
    compareFilterPenalty(
      [{ id: "bad", query: "", rightIds: [] }],
      search,
      search,
      search,
    ),
    /blank query/,
  );
  assert.equal(calls, 0);
});

test("runs the offline literal and paraphrase samples against the same corpus", async () => {
  const entries = structuredClone(SYNTHETIC_INDEX_ENTRIES);
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const jobs = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  ).map((sample, index) => {
    const firstRight = byId.get(sample.acceptableResultIds[0]);
    return {
      id: sample.id,
      query: sample.query.text,
      rightIds: [...sample.acceptableResultIds],
      ...(index % 4 === 0
        ? {}
        : { filter: { category: firstRight.category.value } }),
    };
  });
  const baseline = plainTextSearch(entries);
  const query = (job, filters, limit) => {
    const session = startLocalQuery(
      { all: () => structuredClone(entries) },
      {
        text: job.query,
        ...(filters === undefined ? {} : { filters }),
        limit,
      },
    );
    const page = session.result;
    return {
      ids: page.hits.map((hit) => hit.id),
      text: page.hits
        .slice(0, 5)
        .map((hit) => hit.line)
        .join("\n"),
    };
  };
  const result = await compareFilterPenalty(
    jobs,
    async (job) => baseline(job.query),
    async (job) => query(job, undefined, 5),
    async (job) => query(job, job.filter, 50),
  );

  assert.equal(result.jobs.length, 21);
  assert.equal(result.totals["no-filter"], 6);
  assert.ok(jobs.some((job) => job.id.includes("paraphrase")));
  assert.equal(result.totals.jobs, 21);
});
