import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearches,
  comparisonMarkdown,
} from "../experiments/index-comparison.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function freezeJobs(jobs) {
  return Object.freeze(
    jobs.map((job) =>
      Object.freeze({
        ...job,
        rightIds: Object.freeze([...job.rightIds]),
      }),
    ),
  );
}

function cloneJobs(jobs) {
  return jobs.map((job) => ({
    ...job,
    rightIds: [...job.rightIds],
  }));
}

function makeBaselineJobs() {
  return [
    {
      id: "fifth-place-hit",
      query: "find invoice parser",
      rightIds: ["target-5"],
      wording: "same",
    },
    {
      id: "sixth-place-miss",
      query: "find calendar sync",
      rightIds: ["target-6"],
      wording: "different",
    },
    {
      id: "more-tokens-worse",
      query: "format markdown table",
      rightIds: ["fmt-1"],
      wording: "same",
    },
    {
      id: "index-better",
      query: "summarize release notes",
      rightIds: ["sum-1"],
      wording: "different",
    },
  ];
}

const INDEX_ANSWERS = {
  "find invoice parser": {
    ids: ["d1", "d2", "d3", "d4", "target-5", "d6"],
    text: "five hits compact",
  },
  "find calendar sync": {
    ids: ["c1", "c2", "c3", "c4", "c5", "target-6"],
    text: "index missed at sixth position",
  },
  "format markdown table": {
    ids: ["fmt-1"],
    text: "much longer index answer text for token comparison",
  },
  "summarize release notes": {
    ids: ["sum-1"],
    text: "concise",
  },
};

const PLAIN_ANSWERS = {
  "find invoice parser": {
    ids: ["p1", "p2"],
    text: "plain missed entirely",
  },
  "find calendar sync": {
    ids: ["c1", "c2", "c3", "c4", "target-6"],
    text: "plain fifth hit",
  },
  "format markdown table": {
    ids: ["fmt-1"],
    text: "tiny",
  },
  "summarize release notes": {
    ids: ["other"],
    text: "longer plain miss output text",
  },
};

function immutableSearch(table) {
  return async (query) => {
    const answer = table[query];
    assert.ok(answer, `unexpected query: ${query}`);
    return { ids: [...answer.ids], text: answer.text };
  };
}

function bufferReusingSearch(table, buffer, seenQueries, beforeReturn) {
  return async (query) => {
    seenQueries.push(query);
    await Promise.resolve();
    const answer = table[query];
    assert.ok(answer, `unexpected query: ${query}`);
    buffer.ids.length = 0;
    buffer.ids.push(...answer.ids);
    buffer.text = answer.text;
    if (beforeReturn) {
      beforeReturn(query);
    }
    return buffer;
  };
}

test("compareSearches ignores caller mutations to jobs, queries, wording, and rightIds during an async run", async () => {
  const immutableJobs = freezeJobs(makeBaselineJobs());
  const baseline = await compareSearches(
    immutableJobs,
    immutableSearch(INDEX_ANSWERS),
    immutableSearch(PLAIN_ANSWERS),
  );
  const baselineMd = comparisonMarkdown(baseline);

  const mutableJobs = cloneJobs(immutableJobs);
  const indexSeen = [];
  const plainSeen = [];

  const index = async (query) => {
    indexSeen.push(query);
    await Promise.resolve();
    const answer = INDEX_ANSWERS[query];
    assert.ok(answer, `unexpected index query: ${query}`);

    // Mutate every field of every job and the jobs array itself after index starts.
    const current = mutableJobs[0];
    if (current) {
      current.query = "mutated query after index";
      current.wording = current.wording === "same" ? "different" : "same";
      current.id = `mutated-${current.id}`;
      current.rightIds.splice(0, current.rightIds.length, "wrong-id");
    }
    return { ids: [...answer.ids], text: answer.text };
  };

  const plain = async (query) => {
    plainSeen.push(query);
    await Promise.resolve();
    const answer = PLAIN_ANSWERS[query];
    assert.ok(answer, `unexpected plain query: ${query}`);

    // Mutate the list shape and remaining entries while plain runs.
    mutableJobs.push({
      id: "injected-job",
      query: "never run this",
      rightIds: ["never"],
      wording: "different",
    });
    if (mutableJobs.length > 2) {
      mutableJobs.splice(1, 1);
    }
    return { ids: [...answer.ids], text: answer.text };
  };

  const actual = await compareSearches(mutableJobs, index, plain);

  const expectedQueries = immutableJobs.map((job) => job.query);
  assert.deepEqual(indexSeen, expectedQueries);
  assert.deepEqual(plainSeen, expectedQueries);

  assert.deepEqual(actual, baseline);
  assert.equal(comparisonMarkdown(actual), baselineMd);

  // Explicitly check fifth-place hit, sixth-place miss, token costs, worse flags, and totals.
  assert.equal(actual.jobs[0].index.hit, true);
  assert.equal(actual.jobs[0].plain.hit, false);
  assert.equal(actual.jobs[0].worse, false);
  assert.equal(
    actual.jobs[0].index.tokens,
    estimateItemSize(INDEX_ANSWERS["find invoice parser"].text),
  );
  assert.equal(actual.jobs[1].index.hit, false);
  assert.equal(actual.jobs[1].plain.hit, true);
  assert.equal(actual.jobs[1].worse, true);
  assert.equal(actual.jobs[2].worse, true);
  assert.equal(actual.jobs[3].worse, false);
  assert.deepEqual(actual.totals, {
    jobs: 4,
    indexHits: 3,
    plainHits: 2,
    indexTokens:
      estimateItemSize(INDEX_ANSWERS["find invoice parser"].text) +
      estimateItemSize(INDEX_ANSWERS["find calendar sync"].text) +
      estimateItemSize(INDEX_ANSWERS["format markdown table"].text) +
      estimateItemSize(INDEX_ANSWERS["summarize release notes"].text),
    plainTokens:
      estimateItemSize(PLAIN_ANSWERS["find invoice parser"].text) +
      estimateItemSize(PLAIN_ANSWERS["find calendar sync"].text) +
      estimateItemSize(PLAIN_ANSWERS["format markdown table"].text) +
      estimateItemSize(PLAIN_ANSWERS["summarize release notes"].text),
  });
});

test("compareSearches captures each answer before the other method reuses a shared output buffer", async () => {
  const immutableJobs = freezeJobs(makeBaselineJobs());
  const baseline = await compareSearches(
    immutableJobs,
    immutableSearch(INDEX_ANSWERS),
    immutableSearch(PLAIN_ANSWERS),
  );
  const baselineMd = comparisonMarkdown(baseline);

  const sharedBuffer = { ids: [], text: "" };
  const indexSeen = [];
  const plainSeen = [];

  const index = bufferReusingSearch(INDEX_ANSWERS, sharedBuffer, indexSeen);
  const plain = bufferReusingSearch(PLAIN_ANSWERS, sharedBuffer, plainSeen);

  const actual = await compareSearches(immutableJobs, index, plain);

  const expectedQueries = immutableJobs.map((job) => job.query);
  assert.deepEqual(indexSeen, expectedQueries);
  assert.deepEqual(plainSeen, expectedQueries);
  assert.deepEqual(actual, baseline);
  assert.equal(comparisonMarkdown(actual), baselineMd);
});

test("compareSearches stays stable when caller edits and buffer reuse happen together", async () => {
  const immutableJobs = freezeJobs(makeBaselineJobs());
  const baseline = await compareSearches(
    immutableJobs,
    immutableSearch(INDEX_ANSWERS),
    immutableSearch(PLAIN_ANSWERS),
  );
  const baselineMd = comparisonMarkdown(baseline);

  const mutableJobs = cloneJobs(immutableJobs);
  const sharedBuffer = { ids: [], text: "" };
  const indexSeen = [];
  const plainSeen = [];
  let step = 0;

  const index = bufferReusingSearch(
    INDEX_ANSWERS,
    sharedBuffer,
    indexSeen,
    () => {
      const target = mutableJobs[step];
      if (target) {
        target.id = `edited-id-${step}`;
        target.query = `edited-query-${step}`;
        target.wording = target.wording === "same" ? "different" : "same";
        target.rightIds.length = 0;
        target.rightIds.push("unrelated-id");
      }
    },
  );
  const plain = bufferReusingSearch(
    PLAIN_ANSWERS,
    sharedBuffer,
    plainSeen,
    () => {
      step += 1;
      mutableJobs.pop();
    },
  );

  const actual = await compareSearches(mutableJobs, index, plain);

  const expectedQueries = immutableJobs.map((job) => job.query);
  assert.deepEqual(indexSeen, expectedQueries);
  assert.deepEqual(plainSeen, expectedQueries);
  assert.deepEqual(actual, baseline);
  assert.equal(comparisonMarkdown(actual), baselineMd);
});

test("compareSearches still refuses invalid jobs before calling either search", async () => {
  let calls = 0;
  const spy = async () => {
    calls += 1;
    return { ids: [], text: "" };
  };

  await assert.rejects(() => compareSearches([], spy, spy));
  await assert.rejects(() =>
    compareSearches(
      [{ id: " ", query: "ok", rightIds: ["a"], wording: "same" }],
      spy,
      spy,
    ),
  );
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
      [{ id: "j1", query: " ", rightIds: ["a"], wording: "same" }],
      spy,
      spy,
    ),
  );
  await assert.rejects(() =>
    compareSearches(
      [{ id: "j1", query: "ok", rightIds: [], wording: "same" }],
      spy,
      spy,
    ),
  );
  await assert.rejects(() =>
    compareSearches(
      [{ id: "j1", query: "ok", rightIds: ["a"], wording: "other" }],
      spy,
      spy,
    ),
  );

  assert.equal(calls, 0);
});
