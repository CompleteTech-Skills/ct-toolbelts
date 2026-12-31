import assert from "node:assert/strict";
import test from "node:test";
import {
  corpusRemovalMarkdown,
  runCorpusRemovalExperiment,
} from "../experiments/search-comparison-corpus-removals.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    description: overrides.description,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["https://example.test"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function searchFromMap(resultsByQuery) {
  return (entries) => {
    const presentIds = new Set(entries.map((entry) => entry.id));
    return async (query) => {
      const list = (resultsByQuery[query] ?? []).filter((item) =>
        presentIds.has(item.id),
      );
      const top = list.slice(0, 5);
      return {
        ids: top.map((item) => item.id),
        text: top.map((item) => item.text).join("\n"),
      };
    };
  };
}

test("default offline fixture run is deterministic and separates skipped jobs", async () => {
  const first = await runCorpusRemovalExperiment();
  const second = await runCorpusRemovalExperiment();

  assert.deepEqual(first, second);
  assert.equal(first.summary.totalJobs, 21);
  assert.ok(first.summary.eligibleJobs > 0);
  assert.ok(first.casesWithRemaining.length > 0);
  assert.equal(first.casesWithNoRemaining.length, 0);
  assert.equal(first.summary.unrelatedJobsChangedCount, 0);

  for (const skipped of first.skippedJobs) {
    assert.ok(
      skipped.reason === "single-acceptable-id" ||
        skipped.reason === "no-baseline-top-five-hit",
    );
  }

  for (const item of first.casesWithRemaining) {
    assert.equal(item.hasRemainingAcceptable, true);
    assert.ok(item.remainingAcceptableIds.length >= 1);
    assert.ok(item.removedFromIndexTop5 || item.removedFromPlainTop5);
    assert.deepEqual(item.unrelatedJobsChanged, []);
  }

  const md = corpusRemovalMarkdown(first);
  assert.equal(md, corpusRemovalMarkdown(second));
  assert.match(md, /HOLD pending #186, #83/);
  assert.match(md, /## Removals with an acceptable answer still in the corpus/);
  assert.match(md, /## Jobs that now favor plain text/);
  assert.match(md, /## Removals with no remaining acceptable entry/);
  assert.match(md, /## Skipped jobs/);
});

test("ordering is deterministic regardless of input entry or job order", async () => {
  const entriesA = [
    makeEntry({ id: "skill:z", name: "Alpha task", description: "First" }),
    makeEntry({ id: "skill:a", name: "Alpha task", description: "Second" }),
    makeEntry({ id: "skill:b", name: "Beta task", description: "Unrelated" }),
  ];
  const entriesB = [entriesA[2], entriesA[0], entriesA[1]];

  const jobsA = [
    {
      id: "job-b",
      query: "beta task",
      rightIds: ["skill:b"],
      wording: "same",
    },
    {
      id: "job-a",
      query: "alpha task",
      rightIds: ["skill:z", "skill:a"],
      wording: "same",
    },
  ];
  const jobsB = [jobsA[1], jobsA[0]];

  const reportA = await runCorpusRemovalExperiment({
    entries: entriesA,
    jobs: jobsA,
  });
  const reportB = await runCorpusRemovalExperiment({
    entries: entriesB,
    jobs: jobsB,
  });

  assert.deepEqual(reportA, reportB);
  assert.deepEqual(
    reportA.casesWithRemaining.map((item) => [item.jobId, item.removedId]),
    [
      ["job-a", "skill:a"],
      ["job-a", "skill:z"],
    ],
  );
  assert.deepEqual(reportA.skippedJobs, [
    { id: "job-b", reason: "single-acceptable-id" },
  ]);
  assert.equal(corpusRemovalMarkdown(reportA), corpusRemovalMarkdown(reportB));
});

test("multiple correct answers inside top five report recovery, token deltas, and unchanged unrelated jobs", async () => {
  const entries = [
    makeEntry({ id: "entry:a", name: "Doc parser", description: "One" }),
    makeEntry({ id: "entry:b", name: "Doc parser", description: "Two" }),
    makeEntry({ id: "entry:c", name: "Other tool", description: "Unrelated" }),
  ];
  const jobs = [
    {
      id: "job-multi-inside",
      query: "doc parser",
      rightIds: ["entry:a", "entry:b"],
      wording: "same",
    },
    {
      id: "job-unrelated",
      query: "other tool",
      rightIds: ["entry:c"],
      wording: "same",
    },
  ];

  const report = await runCorpusRemovalExperiment({
    entries,
    jobs,
    buildIndex: searchFromMap({
      "doc parser": [
        { id: "entry:a", text: "short" },
        { id: "entry:b", text: "short" },
      ],
      "other tool": [{ id: "entry:c", text: "other" }],
    }),
    buildPlain: searchFromMap({
      "doc parser": [
        { id: "entry:a", text: "longer plain result text" },
        { id: "entry:b", text: "tiny" },
      ],
      "other tool": [{ id: "entry:c", text: "other" }],
    }),
  });

  assert.equal(report.casesWithRemaining.length, 2);
  const removedA = report.casesWithRemaining.find(
    (item) => item.removedId === "entry:a",
  );
  assert.ok(removedA);
  assert.equal(removedA.index.anotherCorrectAppeared, true);
  assert.equal(removedA.plain.anotherCorrectAppeared, true);
  assert.deepEqual(removedA.index.replacementIds, ["entry:b"]);
  assert.deepEqual(removedA.plain.replacementIds, ["entry:b"]);
  assert.equal(
    removedA.index.tokenDelta,
    estimateItemSize("short") - estimateItemSize("short\nshort"),
  );
  assert.equal(
    removedA.plain.tokenDelta,
    estimateItemSize("tiny") -
      estimateItemSize("longer plain result text\ntiny"),
  );
  // Baseline index (short\nshort) <= plain (longer...\ntiny), so not worse.
  // After removing entry:a, index (short) > plain (tiny), so now favors plain.
  assert.equal(removedA.baseline.worse, false);
  assert.equal(removedA.after.worse, true);
  assert.equal(removedA.nowFavorsPlain, true);
  assert.equal(removedA.unrelatedJobsChecked, 1);
  assert.deepEqual(removedA.unrelatedJobsChanged, []);
  assert.deepEqual(report.summary.newlyFavorsPlainJobIds, ["job-multi-inside"]);
});

test("multiple correct answers outside top five promote on removal and detect plain text advantage", async () => {
  const entries = [
    makeEntry({ id: "ans:1", name: "Primary" }),
    makeEntry({ id: "ans:6", name: "Backup outside top five" }),
    makeEntry({ id: "d1", name: "Distractor 1" }),
    makeEntry({ id: "d2", name: "Distractor 2" }),
    makeEntry({ id: "d3", name: "Distractor 3" }),
    makeEntry({ id: "d4", name: "Distractor 4" }),
    makeEntry({ id: "d5", name: "Distractor 5" }),
    makeEntry({ id: "other:1", name: "Unrelated" }),
  ];
  const jobs = [
    {
      id: "job-outside-top5",
      query: "find backup",
      rightIds: ["ans:1", "ans:6"],
      wording: "different",
    },
    {
      id: "job-unrelated",
      query: "unrelated",
      rightIds: ["other:1"],
      wording: "same",
    },
  ];

  // Index has ans:6 at rank 7 (still outside top five after removing ans:1).
  // Plain has ans:6 at rank 6 (promoted to rank 5 after removing ans:1).
  const report = await runCorpusRemovalExperiment({
    entries,
    jobs,
    buildIndex: searchFromMap({
      "find backup": [
        { id: "ans:1", text: "r1" },
        { id: "d1", text: "d1" },
        { id: "d2", text: "d2" },
        { id: "d3", text: "d3" },
        { id: "d4", text: "d4" },
        { id: "d5", text: "d5" },
        { id: "ans:6", text: "r6" },
      ],
      unrelated: [{ id: "other:1", text: "ok" }],
    }),
    buildPlain: searchFromMap({
      "find backup": [
        { id: "ans:1", text: "r1" },
        { id: "d1", text: "d1" },
        { id: "d2", text: "d2" },
        { id: "d3", text: "d3" },
        { id: "d4", text: "d4" },
        { id: "ans:6", text: "r6" },
      ],
      unrelated: [{ id: "other:1", text: "ok" }],
    }),
  });

  assert.equal(report.casesWithRemaining.length, 1);
  const item = report.casesWithRemaining[0];
  assert.equal(item.removedId, "ans:1");
  assert.equal(item.index.anotherCorrectAppeared, false);
  assert.equal(item.index.firstAcceptableRankAfter, null);
  assert.equal(item.plain.anotherCorrectAppeared, true);
  assert.equal(item.plain.firstAcceptableRankBefore, 1);
  assert.equal(item.plain.firstAcceptableRankAfter, 5);
  assert.deepEqual(item.plain.replacementIds, ["ans:6"]);
  assert.equal(item.nowFavorsPlain, true);
  assert.equal(item.indexHitLostWhilePlainHit, true);
  assert.deepEqual(item.unrelatedJobsChanged, []);
  assert.deepEqual(report.summary.hitAdvantageShiftedToPlainJobIds, [
    "job-outside-top5",
  ]);
});

test("cases with no remaining acceptable entry are separated from recoverable cases", async () => {
  const entries = [
    makeEntry({
      id: "only:present",
      name: "Unique tool",
      description: "Only acceptable entry actually in corpus",
    }),
    makeEntry({
      id: "unrelated:1",
      name: "Other tool",
      description: "Unrelated entry",
    }),
  ];
  const jobs = [
    {
      id: "job-no-remaining",
      query: "unique tool",
      rightIds: ["only:present", "missing:from-corpus"],
      wording: "same",
    },
    {
      id: "job-unrelated",
      query: "other tool",
      rightIds: ["unrelated:1"],
      wording: "same",
    },
  ];

  const report = await runCorpusRemovalExperiment({ entries, jobs });

  assert.equal(report.casesWithRemaining.length, 0);
  assert.equal(report.casesWithNoRemaining.length, 1);
  assert.equal(report.casesWithNoRemaining[0].removedId, "only:present");
  assert.equal(report.casesWithNoRemaining[0].hasRemainingAcceptable, false);
  assert.deepEqual(report.casesWithNoRemaining[0].remainingAcceptableIds, []);
  assert.deepEqual(report.casesWithNoRemaining[0].unrelatedJobsChanged, []);

  const md = corpusRemovalMarkdown(report);
  const noRemainingSection = md.split(
    "## Removals with no remaining acceptable entry",
  )[1];
  assert.ok(noRemainingSection);
  assert.match(noRemainingSection, /job-no-remaining/);
  assert.match(noRemainingSection, /only:present/);
});

test("invalid inputs are refused and search errors reject cleanly", async () => {
  const entries = [makeEntry({ id: "a", name: "Alpha" })];
  const jobs = [{ id: "j1", query: "alpha", rightIds: ["a"], wording: "same" }];

  await assert.rejects(() => runCorpusRemovalExperiment({ entries: [], jobs }));
  await assert.rejects(() =>
    runCorpusRemovalExperiment({
      entries: [entries[0], entries[0]],
      jobs,
    }),
  );
  await assert.rejects(() =>
    runCorpusRemovalExperiment({
      entries: [makeEntry({ id: "   ", name: "Blank" })],
      jobs,
    }),
  );
  await assert.rejects(() =>
    runCorpusRemovalExperiment({
      entries,
      jobs,
      buildIndex: () => async () => {
        throw new Error("index failure");
      },
    }),
  );
});

test("markdown escapes pipes and line breaks in job and entry ids", async () => {
  const entries = [
    makeEntry({ id: "id|1\nline", name: "Alpha task" }),
    makeEntry({ id: "id|2", name: "Alpha task" }),
  ];
  const jobs = [
    {
      id: "job|one\nrow",
      query: "alpha task",
      rightIds: ["id|1\nline", "id|2"],
      wording: "same",
    },
  ];
  const report = await runCorpusRemovalExperiment({ entries, jobs });
  const md = corpusRemovalMarkdown(report);
  assert.ok(md.includes("job\\|one row"));
  assert.ok(md.includes("id\\|1 line"));
  assert.ok(!md.includes("job|one\nrow"));
});
