import assert from "node:assert/strict";
import test from "node:test";
import {
  compareNearDuplicateDistractors,
  nearDuplicateDistractorsMarkdown,
} from "../packages/core/src/comparison-near-duplicate-distractors.ts";
import {
  SEARCH_CHOICE_SAMPLES,
  SYNTHETIC_INDEX_ENTRIES,
} from "./fixtures/search-choice-samples.mjs";

const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });

const PARAPHRASES = [
  "convert rows in a portable document into a comma separated file",
  "extract invoice line items from a document into rows",
  "save a full length image of a page after it renders",
  "capture the entire visible website as a picture",
  "check whether stylesheet foreground and background colors are readable",
  "count unresolved high priority defects in the tracker",
  "edit article copy to follow our voice and formatting guide",
  "make sure draft writing follows the team's tone conventions",
  "write the team's standard change log announcement for a version",
  "draft a version update using the usual sections and style",
  "check that a proposed code change follows our review checklist",
  "review a patch against the team's expected process",
  "write git summaries with the team's required prefix",
  "prepare a release by running checks and writing its update",
  "get a software version ready with tests and announcement text",
  "rebuild the docs, apply house style, and verify destinations",
  "check a website visually and report accessibility issues",
  "review a patch for dependency risks and test coverage",
  "look for vulnerable libraries and missing tests in a change",
  "diagnose a slow service using traces, query plans, and an incident brief",
  "run the release checks, write version notes, and validate documentation links",
];

function fixtureJobs() {
  const known = SEARCH_CHOICE_SAMPLES.filter(
    (sample) => sample.expectedIntent !== "no-search",
  );
  const jobs = [];
  for (const [i, sample] of known.entries()) {
    const pairId = sample.id;
    jobs.push({
      id: `${sample.id}-original`,
      pairId,
      wording: "original",
      query: sample.query.text,
      acceptableIds: [...sample.acceptableResultIds],
    });
    jobs.push({
      id: `${sample.id}-synthetic-paraphrase`,
      pairId,
      wording: "paraphrase",
      query: PARAPHRASES[i],
      acceptableIds: [...sample.acceptableResultIds],
    });
  }
  return jobs;
}

function makeSyntheticEntry({
  id,
  name,
  description,
  tasks,
  category,
  useCases,
  tags,
}) {
  return {
    id,
    name,
    description,
    version: "1.0.0",
    kind: stated("skill"),
    tasks: stated(tasks),
    category: stated(category),
    useCases: workedOut(useCases),
    provider: stated("synthetic-distractor-org"),
    sources: stated([`https://example.test/skills/${id}`]),
    sourceTags: tags,
    private: false,
    mayBeSaved: true,
  };
}

function sampleAdditions() {
  return [
    {
      entry: makeSyntheticEntry({
        id: "distractor:pdf-table-furniture",
        name: "PDF Table Layout Planner",
        description:
          "Extract dining table plank dimensions and export PDF cut diagrams for woodworking.",
        tasks: [{ verb: "extract", object: "pdf tables" }],
        category: "design-and-media",
        useCases: ["woodworking table", "pdf cut diagram"],
        tags: ["pdf", "tables", "woodworking"],
      }),
      kind: "near-duplicate",
      purposeNote:
        "Overlaps PDF Table Extractor name and task words, but plans furniture layouts instead of invoice CSVs.",
    },
    {
      entry: makeSyntheticEntry({
        id: "distractor:release-notes-audio",
        name: "Release Notes Podcast Script",
        description:
          "Draft release notes narration and changelog style scripts for podcast episodes.",
        tasks: [{ verb: "draft", object: "release notes" }],
        category: "design-and-media",
        useCases: ["podcast narration", "audio changelog"],
        tags: ["release", "changelog", "audio"],
      }),
      kind: "near-duplicate",
      purposeNote:
        "Overlaps Release Notes Guide wording and task, but produces podcast audio scripts instead of team announcements.",
    },
    {
      entry: makeSyntheticEntry({
        id: "distractor:house-style-css",
        name: "House Style Architecture Guide",
        description:
          "Check draft residential floor plans against house style, wording, and zoning notes.",
        tasks: [{ verb: "check", object: "house style" }],
        category: "design-and-media",
        useCases: ["home renovation", "architecture style"],
        tags: ["style", "architecture", "house"],
      }),
      kind: "near-duplicate",
      purposeNote:
        "Overlaps House Style Guide name and task, but checks residential architecture rather than team article voice.",
    },
    {
      entry: makeSyntheticEntry({
        id: "control:bakery-inventory",
        name: "Bakery Sourdough Inventory",
        description:
          "Track flour sacks, fermentation timers, and daily sourdough loaf batches.",
        tasks: [{ verb: "track", object: "bakery flour" }],
        category: "other",
        useCases: ["sourdough schedule", "oven batch log"],
        tags: ["bakery", "flour", "sourdough"],
      }),
      kind: "unrelated-control",
      purposeNote:
        "Unrelated domain control that should not displace software or documentation listings.",
    },
  ];
}

test("compares the existing 21 paired sample jobs before and after adding distractors and controls", async () => {
  const jobs = fixtureJobs();
  assert.equal(jobs.filter((job) => job.wording === "original").length, 21);
  assert.equal(jobs.filter((job) => job.wording === "paraphrase").length, 21);

  const additions = sampleAdditions();
  const report = await compareNearDuplicateDistractors({
    baseEntries: SYNTHETIC_INDEX_ENTRIES,
    additions,
    jobs,
  });

  assert.equal(report.synthetic, true);
  assert.equal(report.beforeReport.totals.pairs, 21);
  assert.equal(report.afterReport.totals.pairs, 21);
  assert.equal(report.missingPartners.length, 0);
  assert.equal(report.jobs.length, 42);
  assert.equal(report.totals.all.index.jobs, 42);
  assert.equal(report.totals.all.plain.jobs, 42);
  assert.equal(report.totals.original.index.jobs, 21);
  assert.equal(report.totals.paraphrase.index.jobs, 21);
  assert.deepEqual(report.additions.nearDuplicateIds, [
    "distractor:house-style-css",
    "distractor:pdf-table-furniture",
    "distractor:release-notes-audio",
  ]);
  assert.deepEqual(report.additions.unrelatedControlIds, [
    "control:bakery-inventory",
  ]);

  // Every job keeps identical acceptable IDs across before and after reports.
  for (let i = 0; i < report.beforeReport.pairs.length; i++) {
    assert.deepEqual(
      report.beforeReport.pairs[i].acceptableIds,
      report.afterReport.pairs[i].acceptableIds,
    );
  }

  // Unrelated control must not appear in any top-five result for the sample jobs.
  for (const job of report.jobs) {
    assert.deepEqual(job.index.controlsInAfterTopFive, []);
    assert.deepEqual(job.plain.controlsInAfterTopFive, []);
  }

  const md = nearDuplicateDistractorsMarkdown(report);
  assert.equal(md, nearDuplicateDistractorsMarkdown(report));
  assert.match(md, /# Near-duplicate distractor comparison/);
  assert.match(md, /## Regressions by job/);
  assert.match(md, /HOLD pending #186, #83/);
});

test("control with only unrelated additions leaves all sample rankings unchanged", async () => {
  const jobs = fixtureJobs();
  const controlOnly = sampleAdditions().filter(
    (item) => item.kind === "unrelated-control",
  );
  assert.equal(controlOnly.length, 1);

  const report = await compareNearDuplicateDistractors({
    baseEntries: SYNTHETIC_INDEX_ENTRIES,
    additions: controlOnly,
    jobs,
  });

  assert.equal(report.totals.all.index.losses, 0);
  assert.equal(report.totals.all.index.gains, 0);
  assert.equal(report.totals.all.index.tokenDelta, 0);
  assert.equal(report.totals.all.plain.losses, 0);
  assert.equal(report.totals.all.plain.gains, 0);
  assert.equal(report.totals.all.plain.tokenDelta, 0);
  assert.equal(report.regressionsByJob.length, 0);
});

test("verifies gains, losses, rank-five displacement, multiple acceptable answers, and token deltas with synthetic rankings", async () => {
  const baseEntries = [
    makeSyntheticEntry({
      id: "good-a",
      name: "Good A",
      description: "First acceptable.",
      tasks: [{ verb: "do", object: "task" }],
      category: "other",
      useCases: ["a"],
      tags: [],
    }),
    makeSyntheticEntry({
      id: "good-b",
      name: "Good B",
      description: "Second acceptable.",
      tasks: [{ verb: "do", object: "task" }],
      category: "other",
      useCases: ["b"],
      tags: [],
    }),
  ];
  const additions = [
    {
      entry: makeSyntheticEntry({
        id: "dup-1",
        name: "Near Dup 1",
        description: "Plausible wrong listing.",
        tasks: [{ verb: "do", object: "task" }],
        category: "other",
        useCases: ["x"],
        tags: [],
      }),
      kind: "near-duplicate",
      purposeNote: "Overlaps wording with wrong purpose.",
    },
    {
      entry: makeSyntheticEntry({
        id: "dup-2",
        name: "Near Dup 2",
        description: "Second plausible wrong listing.",
        tasks: [{ verb: "do", object: "task" }],
        category: "other",
        useCases: ["y"],
        tags: [],
      }),
      kind: "near-duplicate",
      purposeNote: "Second overlapping distractor with wrong purpose.",
    },
    {
      entry: makeSyntheticEntry({
        id: "ctrl-1",
        name: "Unrelated Control",
        description: "Unrelated listing.",
        tasks: [{ verb: "bake", object: "bread" }],
        category: "other",
        useCases: ["z"],
        tags: [],
      }),
      kind: "unrelated-control",
      purposeNote: "Unrelated control entry.",
    },
  ];

  const jobs = [
    // Rank 5 displaced by distractor in index; plain keeps rank 5.
    {
      id: "rank5-orig",
      pairId: "rank5",
      wording: "original",
      query: "q-rank5-orig",
      acceptableIds: ["good-a"],
    },
    {
      id: "rank5-para",
      pairId: "rank5",
      wording: "paraphrase",
      query: "q-rank5-para",
      acceptableIds: ["good-a"],
    },
    // Multiple acceptable answers: partial displacement (orig) and full loss (para).
    {
      id: "multi-orig",
      pairId: "multi",
      wording: "original",
      query: "q-multi-orig",
      acceptableIds: ["good-a", "good-b"],
    },
    {
      id: "multi-para",
      pairId: "multi",
      wording: "paraphrase",
      query: "q-multi-para",
      acceptableIds: ["good-a", "good-b"],
    },
    // Missing partner pair to ensure it stays visible and excluded from paired totals.
    {
      id: "single-orig",
      pairId: "single",
      wording: "original",
      query: "q-single-orig",
      acceptableIds: ["good-a"],
    },
  ];

  const makeMockSearch = (table) => (entries) => {
    const isAfter = entries.length > baseEntries.length;
    return async (query) => table[query][isAfter ? "after" : "before"];
  };

  const indexTable = {
    "q-rank5-orig": {
      before: { ids: ["x1", "x2", "x3", "x4", "good-a"], text: "abcd" }, // 1 token
      after: { ids: ["dup-1", "x1", "x2", "x3", "x4"], text: "abcdefghijkl" }, // 3 tokens
    },
    "q-rank5-para": {
      before: { ids: ["x1", "x2", "x3", "x4", "x5"], text: "abcd" }, // 1 token (miss)
      after: { ids: ["good-a", "x1", "x2", "x3", "x4"], text: "abcdefgh" }, // 2 tokens (gain)
    },
    "q-multi-orig": {
      before: { ids: ["good-a", "x1", "x2", "x3", "good-b"], text: "abcd" }, // 1 token
      after: { ids: ["dup-1", "good-a", "x1", "x2", "x3"], text: "abcd" }, // 1 token (good-b displaced, still hit)
    },
    "q-multi-para": {
      before: { ids: ["good-a", "good-b", "x1", "x2", "x3"], text: "abcdefgh" }, // 2 tokens
      after: { ids: ["dup-1", "dup-2", "x1", "x2", "x3"], text: "abcd" }, // 1 token (both displaced -> loss)
    },
    "q-single-orig": {
      before: { ids: ["x1"], text: "abcd" }, // 1 token (miss)
      after: { ids: ["x1", "ctrl-1"], text: "abcdefgh" }, // 2 tokens (miss)
    },
  };

  const plainTable = {
    "q-rank5-orig": {
      before: { ids: ["x1", "x2", "x3", "x4", "good-a"], text: "abcd" },
      after: { ids: ["x1", "x2", "x3", "x4", "good-a"], text: "abcd" },
    },
    "q-rank5-para": {
      before: { ids: ["good-a", "x1"], text: "abcd" },
      after: { ids: ["dup-1", "x1"], text: "abcdefgh" },
    },
    "q-multi-orig": {
      before: { ids: ["good-a", "good-b"], text: "abcd" },
      after: { ids: ["good-a", "good-b"], text: "abcd" },
    },
    "q-multi-para": {
      before: { ids: ["x1"], text: "abcd" },
      after: { ids: ["x1"], text: "abcd" },
    },
    "q-single-orig": {
      before: { ids: ["good-a"], text: "abcd" },
      after: { ids: ["good-a"], text: "abcd" },
    },
  };

  const report = await compareNearDuplicateDistractors({
    baseEntries,
    additions,
    jobs,
    indexSearch: makeMockSearch(indexTable),
    plainSearch: makeMockSearch(plainTable),
  });

  // Missing partner carried through from paired-search-report.
  assert.deepEqual(report.missingPartners, [
    { pairId: "single", missing: "paraphrase" },
  ]);

  const byJobId = new Map(report.jobs.map((job) => [job.jobId, job]));

  // Rank 5 displaced in index; plain unchanged at rank 5.
  const rank5Orig = byJobId.get("rank5-orig");
  assert.equal(rank5Orig.index.beforeFirstCorrectRank, 5);
  assert.equal(rank5Orig.index.afterFirstCorrectRank, null);
  assert.equal(rank5Orig.index.hitChange, "loss");
  assert.deepEqual(rank5Orig.index.displacedAcceptableIds, ["good-a"]);
  assert.deepEqual(rank5Orig.index.distractorsInAfterTopFive, ["dup-1"]);
  assert.equal(rank5Orig.index.displacedByDistractor, true);
  assert.equal(rank5Orig.index.tokenDelta, 2);
  assert.equal(rank5Orig.plain.hitChange, "same-hit");
  assert.equal(rank5Orig.plain.beforeFirstCorrectRank, 5);
  assert.equal(rank5Orig.plain.afterFirstCorrectRank, 5);

  // Multiple acceptable answers: partial displacement stays a hit but records displaced ID.
  const multiOrig = byJobId.get("multi-orig");
  assert.equal(multiOrig.index.hitChange, "same-hit");
  assert.deepEqual(multiOrig.index.beforeAcceptableInTopFive, [
    "good-a",
    "good-b",
  ]);
  assert.deepEqual(multiOrig.index.afterAcceptableInTopFive, ["good-a"]);
  assert.deepEqual(multiOrig.index.displacedAcceptableIds, ["good-b"]);
  assert.equal(multiOrig.index.beforeFirstCorrectRank, 1);
  assert.equal(multiOrig.index.afterFirstCorrectRank, 2);
  assert.equal(multiOrig.index.rankDelta, 1);
  assert.equal(multiOrig.index.regressed, false);

  // Multiple acceptable answers: full displacement becomes a loss.
  const multiPara = byJobId.get("multi-para");
  assert.equal(multiPara.index.hitChange, "loss");
  assert.deepEqual(multiPara.index.displacedAcceptableIds, [
    "good-a",
    "good-b",
  ]);
  assert.deepEqual(multiPara.index.distractorsInAfterTopFive, [
    "dup-1",
    "dup-2",
  ]);
  assert.equal(multiPara.index.displacedByDistractor, true);
  assert.equal(multiPara.index.tokenDelta, -1);

  // Unrelated control recorded separately.
  assert.deepEqual(byJobId.get("single-orig").index.controlsInAfterTopFive, [
    "ctrl-1",
  ]);

  // Separate totals for index vs plain.
  assert.deepEqual(report.totals.all.index, {
    jobs: 5,
    beforeHits: 3,
    afterHits: 2,
    gains: 1,
    losses: 2,
    sameHits: 1,
    sameMisses: 1,
    displacedAnswers: 2,
    jobsWithAnyDisplacedAcceptable: 3,
    displacedByDistractor: 2,
    beforeTokens: 6,
    afterTokens: 9,
    tokenDelta: 3,
  });
  assert.deepEqual(report.totals.all.plain, {
    jobs: 5,
    beforeHits: 4,
    afterHits: 3,
    gains: 0,
    losses: 1,
    sameHits: 3,
    sameMisses: 1,
    displacedAnswers: 1,
    jobsWithAnyDisplacedAcceptable: 1,
    displacedByDistractor: 1,
    beforeTokens: 5,
    afterTokens: 6,
    tokenDelta: 1,
  });

  // Regressions by job lists both index losses and the plain loss.
  assert.deepEqual(
    report.regressionsByJob.map((r) => [
      r.jobId,
      r.method,
      r.beforeFirstCorrectRank,
    ]),
    [
      ["rank5-orig", "index", 5],
      ["rank5-para", "plain", 1],
      ["multi-para", "index", 1],
    ],
  );

  const md = nearDuplicateDistractorsMarkdown(report);
  assert.match(md, /missing paraphrase/);
  assert.match(md, /rank5-orig \(rank5, original, index\): rank 5 -> —/);
});

test("rejects invalid inputs without mutating caller data", async () => {
  const baseEntries = [
    makeSyntheticEntry({
      id: "base-1",
      name: "Base",
      description: "Base entry.",
      tasks: [{ verb: "do", object: "thing" }],
      category: "other",
      useCases: ["base"],
      tags: [],
    }),
  ];
  const baseSnapshot = structuredClone(baseEntries);
  const validJob = {
    id: "j1",
    pairId: "p1",
    wording: "original",
    query: "do thing",
    acceptableIds: ["base-1"],
  };
  const validAddition = {
    entry: makeSyntheticEntry({
      id: "dup-1",
      name: "Dup",
      description: "Dup entry.",
      tasks: [{ verb: "do", object: "thing" }],
      category: "other",
      useCases: ["dup"],
      tags: [],
    }),
    kind: "near-duplicate",
    purposeNote: "Different purpose.",
  };

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries: [],
      additions: [],
      jobs: [validJob],
    }),
    /non-empty/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries: [baseEntries[0], baseEntries[0]],
      additions: [],
      jobs: [validJob],
    }),
    /repeated base entry id/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [{ ...validAddition, entry: baseEntries[0] }],
      jobs: [validJob],
    }),
    /already exists in baseEntries/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [validAddition, validAddition],
      jobs: [validJob],
    }),
    /repeated addition id/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [{ ...validAddition, purposeNote: "   " }],
      jobs: [validJob],
    }),
    /purposeNote/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [{ ...validAddition, kind: "unknown" }],
      jobs: [validJob],
    }),
    /near-duplicate/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [validAddition],
      jobs: [{ ...validJob, acceptableIds: ["dup-1"] }],
    }),
    /must not be an acceptable answer/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [validAddition],
      jobs: [
        validJob,
        {
          id: "j2",
          pairId: "p1",
          wording: "paraphrase",
          query: "other wording",
          acceptableIds: ["other-id"],
        },
      ],
    }),
    /acceptableIds differ/,
  );

  await assert.rejects(
    compareNearDuplicateDistractors({
      baseEntries,
      additions: [],
      jobs: [],
    }),
    /non-empty/,
  );

  assert.deepEqual(baseEntries, baseSnapshot);
});

test("escapes markdown special characters in rendered report", async () => {
  const baseEntries = [
    makeSyntheticEntry({
      id: "id|with|pipe",
      name: "Pipe Entry",
      description: "Entry with pipe.",
      tasks: [{ verb: "handle", object: "pipe" }],
      category: "other",
      useCases: ["pipe"],
      tags: [],
    }),
  ];
  const additions = [
    {
      entry: makeSyntheticEntry({
        id: "dup|line\nbreak",
        name: "Dup",
        description: "Distractor.",
        tasks: [{ verb: "handle", object: "pipe" }],
        category: "other",
        useCases: ["dup"],
        tags: [],
      }),
      kind: "near-duplicate",
      purposeNote: "Different purpose.",
    },
  ];
  const report = await compareNearDuplicateDistractors({
    baseEntries,
    additions,
    jobs: [
      {
        id: "job|one\nline",
        pairId: "pair|one",
        wording: "original",
        query: "handle pipe",
        acceptableIds: ["id|with|pipe"],
      },
    ],
    indexSearch: () => async () => ({ ids: ["dup|line\nbreak"], text: "abcd" }),
    plainSearch: () => async () => ({ ids: ["id|with|pipe"], text: "abcd" }),
  });
  const md = nearDuplicateDistractorsMarkdown(report);
  assert.match(md, /job\\\|one line/);
  assert.match(md, /pair\\\|one/);
  assert.match(md, /dup\\\|line break/);
});
