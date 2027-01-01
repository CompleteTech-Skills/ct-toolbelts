import assert from "node:assert/strict";
import test from "node:test";
import { compareSearchRepeatability } from "../packages/core/src/search-comparison-repeatability.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES as entries,
} from "./fixtures/search-choice-samples.mjs";

const jobs = SEARCH_CHOICE_SAMPLES.filter(
  (sample) => sample.expectedIntent !== "no-search",
).map((sample) => ({
  id: sample.id,
  query: sample.query.text,
  rightIds: sample.acceptableResultIds,
  wording: sample.wording === "literal" ? "same" : "different",
}));

test("local index and plain text repeat the sample comparison in reverse entry order", async () => {
  const before = structuredClone({ entries, jobs });
  const report = await compareSearchRepeatability({ entries, jobs });

  assert.deepEqual(report.original.totals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
  });
  assert.deepEqual(
    report.original.jobs.map((job) => job.id),
    jobs.map((job) => job.id),
  );
  for (const job of report.original.jobs) {
    assert.equal(job.worse, true);
    for (const method of ["index", "plain"]) {
      assert.ok(job[method].ids.length > 0 && job[method].ids.length <= 5);
    }
  }
  assert.deepEqual(report.reversed, report.original);
  assert.deepEqual(report.changes, { index: [], plain: [] });
  assert.deepEqual({ entries, jobs }, before);
});

test("an input-order tie changes only indexed IDs while both methods still hit", async () => {
  const pdf = jobs.find((job) => job.id === "single-pdf-literal");
  const tied = entries.filter((entry) => pdf.rightIds.includes(entry.id));
  assert.equal(tied.length, 2);

  // Give both acceptable entries equal scores and let insertion order break the tie.
  const report = await compareSearchRepeatability({
    entries: tied,
    jobs: [pdf],
    buildIndex: (corpus) => async (query) => {
      assert.equal(query, pdf.query);
      return {
        ids: corpus.map((entry) => entry.id),
        text: corpus.map((entry) => entry.name).join("\n"),
      };
    },
  });

  const original = report.original.jobs[0];
  const reversed = report.reversed.jobs[0];
  for (const job of [original, reversed]) {
    assert.equal(job.index.hit, true);
    assert.equal(job.plain.hit, true);
  }
  assert.deepEqual(
    original.index.ids,
    tied.map((entry) => entry.id),
  );
  assert.deepEqual(reversed.index.ids, original.index.ids.toReversed());
  assert.deepEqual(report.changes, {
    index: [
      {
        jobId: pdf.id,
        hitChanged: false,
        idsChanged: true,
        tokensChanged: false,
      },
    ],
    plain: [],
  });
});

test("separates a plain fifth-place loss from index cost and ignores IDs past five", async () => {
  const corpus = entries.slice(0, 7);
  const [a, b, c, d, target, other, last] = corpus.map((entry) => entry.id);
  const sample = {
    id: "cutoff",
    query: "lookup",
    rightIds: [target],
    wording: "same",
  };
  const seen = { index: [], plain: [] };
  const build = (method) => (ordered) => {
    seen[method].push(structuredClone(ordered));
    const reversed = ordered[0].id === last;
    return async (query) => {
      if (query === "tail") {
        return {
          ids: [a, b, c, d, other, reversed ? target : last],
          text: reversed ? "abc" : "abcd",
        };
      }
      if (method === "index") {
        return { ids: [target], text: reversed ? "🌱abcd" : "🌱abc" };
      }
      return {
        ids: [a, b, c, d, ...(reversed ? [other, target] : [target, other])],
        text: "same",
      };
    };
  };
  const report = await compareSearchRepeatability({
    entries: corpus,
    jobs: [sample, { ...sample, id: "below", query: "tail" }],
    buildIndex: build("index"),
    buildPlain: build("plain"),
  });

  for (const runs of Object.values(seen)) {
    assert.deepEqual(runs, [corpus, corpus.toReversed()]);
  }
  assert.deepEqual(report.changes, {
    index: [
      {
        jobId: "cutoff",
        hitChanged: false,
        idsChanged: false,
        tokensChanged: true,
      },
    ],
    plain: [
      {
        jobId: "cutoff",
        hitChanged: true,
        idsChanged: true,
        tokensChanged: false,
      },
    ],
  });
  assert.equal(report.original.jobs[0].index.tokens, 1);
  assert.equal(report.reversed.jobs[0].index.tokens, 2);
  assert.equal(report.original.jobs[0].plain.hit, true);
  assert.deepEqual(report.reversed.jobs[0].plain, {
    hit: false,
    ids: [a, b, c, d, other],
    tokens: 1,
  });
  assert.equal(report.reversed.jobs[1].index.hit, false);
});

test("rejects ambiguous entry identities and propagates a failed repeat", async () => {
  await assert.rejects(
    compareSearchRepeatability({ entries: [entries[0], entries[0]], jobs }),
    /repeated entry id/,
  );
  await assert.rejects(
    compareSearchRepeatability({
      entries,
      jobs: jobs.slice(0, 1),
      buildPlain: (ordered) => async () => {
        if (ordered[0].id === entries.at(-1).id)
          throw new Error("repeat failed");
        return { ids: [], text: "" };
      },
    }),
    /repeat failed/,
  );
});
