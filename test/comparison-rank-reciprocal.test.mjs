import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReciprocalRankReport,
  compareReciprocalRanks,
  reciprocalRankMarkdown,
} from "../experiments/comparison-rank-reciprocal.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

function job(id, wording = "same", rightIds = ["yes"]) {
  return { id, query: id, wording, rightIds };
}

function answers(...lists) {
  return async () => {
    const ids = lists.shift();
    return { ids, text: ids.join("\n") };
  };
}

test("uses the earliest acceptable ID on each side, even for repeated queries and unequal lists", async () => {
  const jobs = [
    job("later|hit\r\ncase", "same", ["a", "b"]),
    { ...job("gain", "different", ["x"]), query: "later|hit\r\ncase" },
  ];
  const calls = [];
  const index = async (query) => {
    calls.push(query);
    return { ids: ["x", "x", "b", "a"], text: "𐐀abc" };
  };
  const report = await compareReciprocalRanks(jobs, index, answers(["a"], []));
  assert.deepEqual(
    calls,
    jobs.map(({ query }) => query),
  );
  const [later, gain] = report.jobs;
  assert.deepEqual(later.index, {
    firstAcceptableRank: 3,
    reciprocalRank: 1 / 3,
    hit: true,
    tokens: 1,
  });
  assert.equal(later.plain.firstAcceptableRank, 1);
  assert.equal(gain.index.firstAcceptableRank, 1);
  assert.equal(gain.plain.firstAcceptableRank, null);
  assert.deepEqual(report.regressions, [later]);
  const markdown = reciprocalRankMarkdown(report);
  assert.ok(markdown.includes("later\\|hit case"));
  assert.match(
    markdown,
    /## Index rank regressions[\s\S]*later\\\|hit case.*plain 1.*index 3/,
  );
});

test("rank five earns one fifth and rank six earns zero, with full response cost", async () => {
  const fifth = ["a", "b", "c", "d", "yes"];
  const sixth = ["a", "b", "c", "d", "e", "yes"];
  const report = await compareReciprocalRanks(
    [
      job("lost"),
      job("found"),
      job("tie", "different"),
      job("miss", "different"),
    ],
    answers(sixth, fifth, ["yes", "extra"], []),
    answers(fifth, [], ["yes"], sixth),
  );
  const [lost, found, tie, miss] = report.jobs;
  assert.deepEqual(lost.index, {
    firstAcceptableRank: null,
    reciprocalRank: 0,
    hit: false,
    tokens: 4,
  });
  assert.deepEqual(lost.plain, {
    firstAcceptableRank: 5,
    reciprocalRank: 0.2,
    hit: true,
    tokens: 3,
  });
  assert.equal(found.index.firstAcceptableRank, 5);
  assert.ok(tie.index.tokens > tie.plain.tokens);
  assert.equal(miss.plain.reciprocalRank, 0);
  assert.deepEqual(report.regressions, [lost]);
  assert.deepEqual(report.byWording.same, {
    jobs: 2,
    indexHits: 1,
    plainHits: 1,
    indexTokens: 7,
    plainTokens: 3,
    indexMrr: 0.1,
    plainMrr: 0.1,
  });
  assert.deepEqual(report.byWording.different, {
    jobs: 2,
    indexHits: 1,
    plainHits: 1,
    indexTokens: 3,
    plainTokens: 5,
    indexMrr: 0.5,
    plainMrr: 0.5,
  });
  assert.equal(report.totals.indexMrr, 0.3);
  const markdown = reciprocalRankMarkdown(report);
  assert.match(markdown, /lost.*plain 5.*index miss/);
  assert.ok(
    markdown.includes("| same | 2 | 1 | 1 | 0.1000 | 0.1000 | 7 | 3 |"),
  );
});

test("empty wording groups have no mean, while all misses have mean zero", async () => {
  for (const wording of ["same", "different"]) {
    const report = await compareReciprocalRanks(
      [job("miss", wording)],
      answers([]),
      answers([]),
    );
    const empty = wording === "same" ? "different" : "same";
    assert.deepEqual(report.byWording[empty], {
      jobs: 0,
      indexHits: 0,
      plainHits: 0,
      indexTokens: 0,
      plainTokens: 0,
      indexMrr: null,
      plainMrr: null,
    });
    assert.equal(report.byWording[wording].plainMrr, 0);
    assert.equal(report.byWording[wording].indexMrr, 0);
    const markdown = reciprocalRankMarkdown(report);
    assert.ok(markdown.includes(`| ${empty} | 0 | 0 | 0 | — | — | 0 | 0 |`));
    assert.match(markdown, /## Index rank regressions\s+None/);
  }
});

test("invalid jobs fail before any search and search failures propagate", async () => {
  const unexpected = async () => assert.fail("unexpected search");
  await assert.rejects(
    compareReciprocalRanks(
      [job("ok"), job("bad", "same", [])],
      unexpected,
      unexpected,
    ),
    /empty rightIds/,
  );
  await assert.rejects(
    compareReciprocalRanks(
      [job("unavailable")],
      async () => {
        throw new Error("unavailable");
      },
      unexpected,
    ),
    /unavailable/,
  );
});

test("the shared fixture preserves every searchable job, its ranks and the baseline estimates", async () => {
  const report = await buildReciprocalRankReport();
  const samples = SEARCH_CHOICE_SAMPLES.filter(
    (s) => s.expectedIntent !== "no-search",
  );
  assert.deepEqual(
    report.jobs.map(({ id, wording, index, plain }) => [
      id,
      wording,
      index.firstAcceptableRank,
      plain.firstAcceptableRank,
    ]),
    samples.map(({ id, wording }) => [
      id,
      wording === "literal" ? "same" : "different",
      1,
      id === "single-release-notes-literal" ? 2 : 1,
    ]),
  );
  assert.deepEqual(report.byWording.same, {
    jobs: 14,
    indexHits: 14,
    plainHits: 14,
    indexTokens: 1745,
    plainTokens: 1268,
    indexMrr: 1,
    plainMrr: 13.5 / 14,
  });
  assert.deepEqual(report.byWording.different, {
    jobs: 7,
    indexHits: 7,
    plainHits: 7,
    indexTokens: 872,
    plainTokens: 510,
    indexMrr: 1,
    plainMrr: 1,
  });
  assert.deepEqual(report.totals, {
    jobs: 21,
    indexHits: 21,
    plainHits: 21,
    indexTokens: 2617,
    plainTokens: 1778,
    indexMrr: 1,
    plainMrr: 20.5 / 21,
  });
  assert.deepEqual(report.regressions, []);
  const markdown = reciprocalRankMarkdown(report);
  assert.match(markdown, /HOLD pending #186.*#83/);
  assert.match(markdown, /offline.*synthetic/i);
  assert.match(markdown, /estimated tokens/i);
  for (const { id } of samples) assert.ok(markdown.includes(`| ${id} |`));
});
