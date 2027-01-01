import assert from "node:assert/strict";
import test from "node:test";
import { plainTextSearch } from "../experiments/index-comparison.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import {
  buildTaskRecombinationDistractor,
  loadDefaultTaskRecombinationInputs,
  runTaskRecombinationExperiment,
  taskRecombinationMarkdown,
} from "../experiments/comparison-task-recombination.ts";

function makeEntry({
  id,
  name,
  description,
  tasks,
  kind = "skill",
  tags = [],
}) {
  return {
    id,
    name,
    description,
    version: "1.0.0",
    kind: { value: kind, origin: "stated" },
    ...(tasks !== undefined
      ? { tasks: { value: tasks, origin: "stated" } }
      : {}),
    category: { value: "other", origin: "stated" },
    provider: { value: "synthetic-fixture", origin: "stated" },
    sources: {
      value: [`https://example.test/entries/${encodeURIComponent(id)}`],
      origin: "stated",
    },
    sourceTags: tags,
    private: false,
    mayBeSaved: true,
  };
}

test("evaluates default shared samples deterministically without mutating them", async () => {
  const before = loadDefaultTaskRecombinationInputs();
  const snapshot = structuredClone(before);

  const first = await runTaskRecombinationExperiment(before);
  const second = await runTaskRecombinationExperiment(before);

  assert.deepEqual(first, second);
  assert.deepEqual(before, snapshot);
  assert.equal(first.cases.length, 21);
  assert.equal(first.ineligible.length, 0);
  assert.match(first.holdNote, /HOLD pending #186 and #83/);

  const original = first.cases.filter((item) => item.queryGroup === "original");
  const paraphrased = first.cases.filter(
    (item) => item.queryGroup === "paraphrased",
  );
  assert.equal(first.summaries.original.cases, original.length);
  assert.equal(first.summaries.paraphrased.cases, paraphrased.length);
  assert.equal(first.summaries.all.cases, first.cases.length);
  assert.ok(original.length > 0);
  assert.ok(paraphrased.length > 0);

  for (const item of first.cases) {
    const sourceJob = before.jobs.find((job) => job.id === item.id);
    assert.ok(sourceJob);
    assert.deepEqual(item.rightIds, sourceJob.rightIds);
    assert.match(item.distractor.id, /^synthetic:task-recombination:/);
    assert.equal(item.distractor.name, "Synthetic recombination distractor");
    assert.equal(item.distractor.recombinedTasks.length, 2);
    assert.equal(
      item.distractor.recombinedTasks[0].verb,
      item.distractor.sourceTask.verb,
    );
    assert.equal(
      item.distractor.recombinedTasks[1].object,
      item.distractor.sourceTask.object,
    );
    assert.notEqual(
      item.distractor.recombinedTasks[0].object,
      item.distractor.sourceTask.object,
    );
    assert.notEqual(
      item.distractor.recombinedTasks[1].verb,
      item.distractor.sourceTask.verb,
    );
    assert.ok(item.index.before.tokens >= 0);
    assert.ok(item.index.after.tokens >= 0);
    assert.ok(item.plain.before.tokens >= 0);
    assert.ok(item.plain.after.tokens >= 0);
  }

  const markdown = taskRecombinationMarkdown(first);
  assert.match(markdown, /## Summary by query wording/);
  assert.match(markdown, /## Cases: original queries/);
  assert.match(markdown, /## Cases: paraphrased queries/);
  assert.match(markdown, /## Acceptable results that fell out/);
  assert.match(markdown, /## Already missed before insertion/);
  assert.match(markdown, /## Ineligible cases/);
});

test("edits to later jobs and their rightIds cannot change a running comparison", async () => {
  const { jobs, entries } = loadDefaultTaskRecombinationInputs();
  const pair = jobs.slice(0, 2);
  const expected = await runTaskRecombinationExperiment({
    jobs: pair,
    entries,
  });
  const pending = runTaskRecombinationExperiment({ jobs: pair, entries });
  pair[1].rightIds.splice(0, 2, "skill:unit-runner");
  pair[1].wording = "same";
  pair.push({ ...jobs[2], query: "!!!" });

  const report = await pending;
  assert.equal(report.summaries.all.indexHitsBefore, 2);
  assert.equal(report.summaries.all.plainHitsBefore, 2);
  assert.deepEqual(report, expected);
});

test("records fallout and matching task evidence with multiple right answers", async () => {
  const entries = [
    makeEntry({
      id: "entry:target-a",
      name: "Target A",
      description: "Handles general work.",
      tasks: [{ verb: "audit", object: "invoice ledger" }],
    }),
    makeEntry({
      id: "entry:target-b",
      name: "Target B",
      description: "Notes about audit invoice ledger.",
      tasks: [{ verb: "review", object: "summary" }],
    }),
    makeEntry({
      id: "entry:filler-1",
      name: "Audit Invoice Ledger One",
      description: "Audit invoice ledger helper one.",
    }),
    makeEntry({
      id: "entry:filler-2",
      name: "Audit Invoice Ledger Two",
      description: "Audit invoice ledger helper two.",
    }),
    makeEntry({
      id: "entry:filler-3",
      name: "Audit Invoice Ledger Three",
      description: "Audit invoice ledger helper three.",
    }),
  ];
  const jobs = [
    {
      id: "multi-right-fallout",
      query: "audit invoice ledger",
      rightIds: ["entry:target-a", "entry:target-b"],
      wording: "same",
    },
  ];
  const snapshotEntries = structuredClone(entries);
  const snapshotJobs = structuredClone(jobs);

  const report = await runTaskRecombinationExperiment({ entries, jobs });
  assert.deepEqual(entries, snapshotEntries);
  assert.deepEqual(jobs, snapshotJobs);
  assert.equal(report.cases.length, 1);

  const item = report.cases[0];
  assert.deepEqual(item.rightIds, ["entry:target-a", "entry:target-b"]);
  assert.equal(item.index.before.hit, true);
  assert.equal(item.index.distractorEnteredTopFive, true);
  assert.ok(
    item.distractorTaskEvidence.length > 0,
    "expected task-field match evidence for the synthetic distractor",
  );
  assert.ok(
    item.distractorTaskEvidence.every((match) => match.field === "task"),
  );
  assert.ok(item.index.droppedAcceptableIds.includes("entry:target-b"));
  assert.equal(item.index.hitLost, false);
  assert.equal(report.falloutCases.length, 1);
  assert.deepEqual(report.falloutCases[0].indexDroppedIds, ["entry:target-b"]);
  assert.deepEqual(
    report.falloutCases[0].distractorTaskEvidence,
    item.distractorTaskEvidence,
  );

  assert.deepEqual(report.falloutCases[0].distractorOtherEvidence, []);
  assert.deepEqual(report.falloutCases[0].distractorPlainEvidence, []);
  const markdown = taskRecombinationMarkdown(report);
  assert.match(markdown, /multi-right-fallout/);
  assert.match(markdown, /entry:target-b/);
  assert.match(markdown, /task:/);
});

test("tracks an already missed job without counting it as a hit loss", async () => {
  const entries = [
    makeEntry({
      id: "entry:target",
      name: "Unrelated Name",
      description: "Completely different description words.",
      tasks: [{ verb: "compile", object: "schema graph" }],
    }),
  ];
  const jobs = [
    {
      id: "already-missed-case",
      query: "zephyr kaleidoscope orbit",
      rightIds: ["entry:target"],
      wording: "different",
    },
  ];

  const report = await runTaskRecombinationExperiment({ entries, jobs });
  assert.equal(report.cases.length, 1);
  const item = report.cases[0];
  assert.equal(item.queryGroup, "paraphrased");
  assert.equal(item.index.before.hit, false);
  assert.equal(item.index.alreadyMissed, true);
  assert.equal(item.index.hitLost, false);
  assert.deepEqual(item.index.droppedAcceptableIds, []);
  assert.equal(item.plain.before.hit, false);
  assert.equal(item.plain.alreadyMissed, true);
  assert.equal(item.plain.hitLost, false);
  assert.deepEqual(report.alreadyMissedIds.index, ["already-missed-case"]);
  assert.deepEqual(report.alreadyMissedIds.plain, ["already-missed-case"]);
  assert.equal(report.summaries.paraphrased.indexAlreadyMissed, 1);
  assert.equal(report.summaries.paraphrased.indexHitLosses, 0);
  assert.equal(report.falloutCases.length, 0);
});

test("a query without searchable terms leaves the next comparison intact", async () => {
  const { jobs, entries } = loadDefaultTaskRecombinationInputs();
  jobs[0].query = "!!!";
  const report = await runTaskRecombinationExperiment({
    jobs: jobs.slice(0, 2),
    entries,
  });

  assert.equal(report.ineligible.length, 1);
  assert.equal(report.ineligible[0].id, jobs[0].id);
  assert.match(report.ineligible[0].reason, /no searchable terms/);
  assert.equal(report.summaries.all.cases, 1);
  assert.equal(report.cases.length, 1);
  const [item] = report.cases;
  assert.equal(item.id, jobs[1].id);
  assert.equal(item.beforeComparison.jobs[0].id, jobs[1].id);
  assert.equal(item.afterComparison.jobs[0].id, jobs[1].id);
});

test("the distractor builder rejects queries that normalize to no terms", () => {
  const { jobs, entries } = loadDefaultTaskRecombinationInputs();
  for (const query of ["", "  ", "？！"]) {
    const built = buildTaskRecombinationDistractor(
      { ...jobs[0], query },
      entries,
      1,
    );
    assert.equal(built.ok, false);
    assert.match(built.reason, /no searchable terms/);
  }
});

test("marks ineligible fixtures clearly and excludes them from summaries", async () => {
  const entries = [
    makeEntry({
      id: "entry:no-tasks",
      name: "No Tasks Entry",
      description: "Has no task metadata.",
    }),
    makeEntry({
      id: "entry:filler-only",
      name: "Filler Only Task",
      description: "The query uses every available filler verb.",
      tasks: [{ verb: "run", object: "tests" }],
    }),
  ];
  const jobs = [
    {
      id: "missing-right-id",
      query: "extract tables",
      rightIds: ["entry:does-not-exist"],
      wording: "same",
    },
    {
      id: "missing-task-metadata",
      query: "no tasks entry",
      rightIds: ["entry:no-tasks"],
      wording: "different",
    },
    {
      id: "unrecombinable-task",
      query: "archive sort weigh",
      rightIds: ["entry:filler-only"],
      wording: "same",
    },
  ];

  const report = await runTaskRecombinationExperiment({ entries, jobs });
  assert.equal(report.cases.length, 0);
  assert.equal(report.summaries.all.cases, 0);
  assert.equal(report.ineligible.length, 3);
  assert.match(report.ineligible[0].reason, /no rightId matches/);
  assert.match(report.ineligible[1].reason, /no task metadata/);
  assert.match(report.ineligible[2].reason, /filler verb and object/);

  const built = buildTaskRecombinationDistractor(jobs[1], entries, 1);
  assert.equal(built.ok, false);

  const markdown = taskRecombinationMarkdown(report);
  assert.match(markdown, /missing-right-id/);
  assert.match(markdown, /missing-task-metadata/);
  assert.match(markdown, /unrecombinable-task/);
});

test("release queries only credit run and tests when those are split", async () => {
  const report = await runTaskRecombinationExperiment();
  for (const id of [
    "several-release-literal",
    "several-partial-release-docs",
  ]) {
    const item = report.cases.find((item) => item.id === id);
    assert.deepEqual(item.distractor.sourceTask, {
      verb: "run",
      object: "tests",
    });
    assert.deepEqual(item.distractorTaskEvidence, [
      { field: "task", word: "run" },
      { field: "task", word: "tests" },
    ]);
  }
  const partial = report.cases.find(
    (item) => item.id === "several-partial-release-docs",
  );
  assert.equal(partial.index.after.distractorRank, null);
  assert.equal(partial.index.after.topFiveIds[4], "tool:link-checker");
  assert.deepEqual(report.falloutCases, []);
  assert.equal(report.summaries.all.indexDistractorTopFive, 18);
  assert.equal(report.summaries.all.indexTokensAfter, 3084);
  assert.ok(
    report.cases.every((item) => item.distractorOtherEvidence.length === 0),
  );
});

const target = makeEntry({
  id: "target",
  name: "Alpha",
  description: "Beta",
  tasks: [{ verb: "run", object: "tests" }],
});

function sampleJob(id, query, ...otherIds) {
  return { id, query, rightIds: [target.id, ...otherIds], wording: "same" };
}

const testRunners = ["a", "b", "c", "d"].map((id) =>
  makeEntry({ id, name: "Run tests", tasks: target.tasks.value }),
);

test("swapping a newline and a space in job IDs moves the loss in Markdown", async () => {
  const entries = [...testRunners, { ...target, description: "Run tests" }];
  const run = (lost, kept) =>
    runTaskRecombinationExperiment({
      entries,
      jobs: [sampleJob(lost, "run tests"), sampleJob(kept, "Alpha")],
    });
  const first = await run("QA\nreview", "QA review");
  const swapped = await run("QA review", "QA\nreview");
  assert.deepEqual(
    first.falloutCases.map((item) => item.id),
    ["QA\nreview"],
  );
  assert.deepEqual(
    swapped.falloutCases.map((item) => item.id),
    ["QA review"],
  );

  const newline = '`"QA\\nreview"`';
  const space = '`"QA review"`';
  for (const [report, lost, kept] of [
    [first, newline, space],
    [swapped, space, newline],
  ]) {
    const markdown = taskRecombinationMarkdown(report);
    assert.ok(markdown.includes(`| ${lost} | yes/no |`));
    assert.ok(markdown.includes(`| ${kept} | yes/yes |`));
    assert.ok(markdown.includes(`- ${lost} (original)\n`));
    assert.ok(!markdown.includes(`- ${kept} (original)\n`));
    assert.ok(markdown.includes("- index: none\n- plain: none\n"));
  }
});

test("Markdown distinguishes dropped and missed IDs named none from empty lists", async () => {
  const entries = [
    ...testRunners,
    { ...target, id: "none", description: "Run tests" },
  ];
  const jobs = [
    {
      id: "drop",
      query: "run tests synthetic",
      rightIds: ["none"],
      wording: "same",
    },
    { id: "none", query: "zephyr", rightIds: ["none"], wording: "same" },
  ];
  const report = await runTaskRecombinationExperiment({ entries, jobs });
  assert.deepEqual(report.falloutCases[0].indexDroppedIds, ["none"]);
  assert.deepEqual(report.falloutCases[0].plainDroppedIds, []);
  assert.deepEqual(report.alreadyMissedIds, {
    index: ["none"],
    plain: ["none"],
  });

  const markdown = taskRecombinationMarkdown(report);
  assert.ok(markdown.includes('Index dropped [`"none"`]'));
  assert.ok(markdown.includes("Plain text dropped [none]"));
  assert.ok(markdown.includes('- index: `"none"`\n- plain: `"none"`\n'));
});

test("Markdown keeps each ID intact in tables, incidental matches, misses and skips", async () => {
  const id = "QA  |`\\n, review\t\u0085\u2028\u2029";
  const jobs = [
    sampleJob(id, "synthetic"),
    sampleJob("a, b", "zephyr"),
    sampleJob("skip\r\ncase", "!!!"),
  ];
  const report = await runTaskRecombinationExperiment({
    entries: [target],
    jobs,
  });
  const markdown = taskRecombinationMarkdown(report);
  const label =
    '`"QA\\u0020\\u0020\\u007c\\u0060\\\\n, review\\t\\u0085\\u2028\\u2029"`';
  assert.equal(JSON.parse(label.slice(1, -1)), id);
  assert.ok(markdown.includes(`| ${label} | no/no |`));
  assert.ok(markdown.includes(`- ${label} — Index matches`));
  for (const method of ["index", "plain"]) {
    assert.ok(markdown.includes(`- ${method}: ${label}, \`"a, b"\`\n`));
  }
  assert.ok(markdown.includes('- `"skip\\r\\ncase"` (original):'));
});

test("a skipped job cannot add a version number match to either search", async () => {
  const entries = [...testRunners, { ...target, name: "Tests" }];
  const job = sampleJob("version", "run tests for version 1");
  const alone = await runTaskRecombinationExperiment({ entries, jobs: [job] });
  const shifted = await runTaskRecombinationExperiment({
    entries,
    jobs: [sampleJob("skip", "!!!"), job],
  });

  assert.equal(shifted.ineligible.length, 1);
  const [item] = alone.cases;
  for (const method of [item.index, item.plain]) {
    assert.equal(method.before.firstAcceptableRank, 5);
    assert.deepEqual(method.after.topFiveIds, method.before.topFiveIds);
  }
  assert.deepEqual(item.distractorOtherEvidence, []);
  assert.deepEqual(item.distractorPlainEvidence, []);
  assert.deepEqual(shifted.cases, alone.cases);
});

test("a skipped job cannot break ranking ties for a long job ID", async () => {
  // The target sorts between the old row-based fallback IDs case-1 and case-2.
  const id = "synthetic:task-recombination:case-1a";
  const entries = [
    ...["a", "b", "c", "d"].map((id) => makeEntry({ id, name: "Synthetic" })),
    { ...target, id, name: "Synthetic" },
  ];
  const job = { ...sampleJob("x".repeat(500), "synthetic"), rightIds: [id] };
  const alone = await runTaskRecombinationExperiment({ entries, jobs: [job] });
  const shifted = await runTaskRecombinationExperiment({
    entries,
    jobs: [{ ...job, id: "skip", query: "!!!" }, job],
  });

  for (const method of ["index", "plain"]) {
    const result = alone.cases[0][method];
    assert.equal(result.before.firstAcceptableRank, 5);
    assert.deepEqual(shifted.cases[0][method].after, result.after);
  }
});

test("both entry orders are rejected when one ID refers to different tasks", async () => {
  const job = sampleJob("ambiguous", "run tests");
  const beta = { ...target, name: "Beta" };
  const paperwork = makeEntry({
    id: target.id,
    name: "Paperwork",
    tasks: [{ verb: "file", object: "invoices" }],
  });
  for (const pair of [
    [beta, paperwork],
    [paperwork, beta],
  ]) {
    const entries = [...testRunners, ...pair];
    assert.throws(
      () => buildTaskRecombinationDistractor(job, entries, 1),
      /repeated entry id: target/,
    );
    await assert.rejects(
      runTaskRecombinationExperiment({ entries, jobs: [job] }),
      /repeated entry id: target/,
    );
  }
});

test("repeated job IDs are rejected even when one query would be skipped", async () => {
  const {
    jobs: [first],
    entries,
  } = loadDefaultTaskRecombinationInputs();
  for (const query of ["zephyr", "!!!"]) {
    await assert.rejects(
      runTaskRecombinationExperiment({
        entries,
        jobs: [first, { ...first, query }],
      }),
      { message: `repeated job id: ${first.id}` },
    );
  }
});

test("stale worked-out tasks cannot cause a false loss at rank five", async () => {
  const jobs = [sampleJob("stale", "check invoices")];
  const leaders = ["a", "b", "c", "d"].map((id) =>
    makeEntry({ id, name: "Check invoices" }),
  );
  const stale = makeEntry({
    id: target.id,
    name: "Check paperwork",
    description: "Check records.",
    tasks: [{ verb: "check", object: "invoices" }],
  });
  stale.tasks.origin = "worked-out";

  const report = await runTaskRecombinationExperiment({
    jobs,
    entries: [...leaders, stale],
  });
  const refreshed = await runTaskRecombinationExperiment({
    jobs,
    entries: [...leaders, inferFields(stale)],
  });

  const [item] = report.cases;
  assert.equal(item.index.before.firstAcceptableRank, 5);
  assert.equal(item.index.after.firstAcceptableRank, 5);
  assert.deepEqual(item.distractor.sourceTask, {
    verb: "check",
    object: "records",
  });
  assert.deepEqual(item.distractor.recombinedTasks, [
    { verb: "check", object: "parcels" },
    { verb: "archive", object: "records" },
  ]);
  assert.deepEqual(item.distractorTaskEvidence, [
    { field: "task", word: "check" },
  ]);
  assert.deepEqual(report.falloutCases, []);
  assert.deepEqual(report, refreshed);
});

test("source selection considers tasks inferred from a name without stored tasks", () => {
  const entry = makeEntry({ id: "inferred", name: "Check invoices" });
  const job = sampleJob("inferred", "check invoices", entry.id);
  const built = buildTaskRecombinationDistractor(job, [target, entry], 1);
  assert.equal(built.ok, true);
  assert.equal(built.spec.sourceEntryId, entry.id);
  assert.deepEqual(built.spec.sourceTask, {
    verb: "check",
    object: "invoices",
  });
});

test("a worked-out task that can no longer be inferred is ineligible", () => {
  const stale = { ...target, tasks: { ...target.tasks, origin: "worked-out" } };
  const job = sampleJob("obsolete", "run tests");
  const built = buildTaskRecombinationDistractor(job, [stale], 1);
  assert.equal(built.ok, false);
  assert.match(built.reason, /no task metadata/);
});

test("the distractor at rank five avoids both tasks of another acceptable entry", async () => {
  const job = {
    id: "storage",
    query: "store invoices",
    rightIds: ["z", target.id],
    wording: "same",
  };
  const entries = [
    ...["a", "b", "c", "d"].map((id) => makeEntry({ id, name: job.query })),
    makeEntry({
      id: "z",
      name: "Beta",
      tasks: [{ verb: "store", object: "invoices" }],
    }),
    makeEntry({
      id: target.id,
      name: "Alpha",
      tasks: [
        { verb: "store", object: "records" },
        { verb: "archive", object: "invoices" },
      ],
    }),
  ];

  const report = await runTaskRecombinationExperiment({ jobs: [job], entries });
  const [item] = report.cases;
  assert.equal(item.index.before.topFiveIds[4], target.id);
  assert.equal(item.distractor.sourceEntryId, "z");
  assert.deepEqual(item.distractor.recombinedTasks, [
    { verb: "store", object: "parcels" },
    { verb: "sort", object: "invoices" },
  ]);
  // The distinct tasks still match both query terms and win the tie by ID.
  assert.equal(item.index.after.distractorRank, 5);
  assert.equal(item.index.hitLost, true);
  assert.deepEqual(report.falloutCases[0].indexDroppedIds, [target.id]);
});

test("filler checks normalized pairs after refreshing every acceptable entry", () => {
  const source = makeEntry({
    id: target.id,
    name: "Alpha",
    tasks: [{ verb: "check", object: "invoices" }],
  });
  const other = makeEntry({
    id: "other",
    name: "Check ＲＥＣＯＲＤ",
    tasks: [{ verb: "check", object: "parcels" }],
  });
  other.tasks.origin = "worked-out";
  const job = sampleJob("refresh", "check invoices", other.id);
  const built = buildTaskRecombinationDistractor(job, [source, other], 1);
  assert.equal(built.ok, true);
  assert.deepEqual(built.spec.recombinedTasks, [
    { verb: "check", object: "parcels" },
    { verb: "archive", object: "invoices" },
  ]);
});

test("a job is ineligible when every recombination copies acceptable tasks", async () => {
  const entry = makeEntry({
    id: target.id,
    name: "Alpha",
    tasks: [
      { verb: "store", object: "invoices" },
      ...["records", "parcels", "labels"].map((object) => ({
        verb: "store",
        object,
      })),
      ...["archive", "sort", "weigh"].map((verb) => ({
        verb,
        object: "invoices",
      })),
    ],
  });
  const job = sampleJob("exhausted", "store invoices");
  const report = await runTaskRecombinationExperiment({
    jobs: [job],
    entries: [entry],
  });
  assert.equal(report.summaries.all.cases, 0);
  assert.equal(report.ineligible[0].id, job.id);
  assert.match(report.ineligible[0].reason, /acceptable task/);
});

for (const [word, object] of [
  ["東京", "東京の記録"],
  ["ไทย", "ภาษาไทย"],
]) {
  test(`task evidence for ${word} reveals the same loss in either task order`, async () => {
    const job = sampleJob("substring", `check ${word}`);
    const leaders = ["a", "b", "c", "d"].map((id) =>
      makeEntry({ id, name: job.query }),
    );
    const partial = { verb: "check", object: "invoices" };
    const full = { verb: "check", object };
    const run = (tasks) =>
      runTaskRecombinationExperiment({
        jobs: [job],
        entries: [
          ...leaders,
          makeEntry({ id: target.id, name: "Alpha", tasks }),
        ],
      });

    const report = await run([partial, full]);
    const reversed = await run([full, partial]);
    const [item] = report.cases;
    assert.equal(item.index.before.topFiveIds[4], target.id);
    assert.deepEqual(item.distractor.sourceTask, full);
    assert.deepEqual(item.distractorTaskEvidence, [
      { field: "task", word: "check" },
      { field: "task", word },
    ]);
    assert.equal(item.index.hitLost, true);
    assert.deepEqual(report.falloutCases[0].indexDroppedIds, [target.id]);
    assert.deepEqual(report, reversed);
  });
}

test("filler avoids normalized query terms even when both defaults match", async () => {
  const jobs = [
    sampleJob("normalized", "run ＡＲＣＨＩＶＥＳ catalog NOTE record"),
  ];
  const {
    cases: [item],
  } = await runTaskRecombinationExperiment({ entries: [target], jobs });
  assert.deepEqual(item.distractorTaskEvidence, [
    { field: "task", word: "run" },
  ]);
});

test("filler also avoids the source task when the query omits its terms", () => {
  const entry = makeEntry({
    id: target.id,
    name: "Alpha",
    tasks: [{ verb: "archive", object: "record" }],
  });
  const built = buildTaskRecombinationDistractor(
    sampleJob("source", "alpha"),
    [entry],
    1,
  );
  assert.equal(built.ok, true);
  const [first, second] = built.spec.recombinedTasks;
  assert.notEqual(first.object, "records");
  assert.notEqual(second.verb, "archive");
});

test("a plain-text loss shows the description word ignored by the index", async () => {
  const job = sampleJob("stop-word", "run the tests");
  const entries = [
    ...["a", "b", "c", "d"].map((id) => makeEntry({ id, name: "Run tests" })),
    { ...target, name: "Tests" },
  ];
  const report = await runTaskRecombinationExperiment({ entries, jobs: [job] });
  const [item] = report.cases;
  assert.equal(item.plain.before.firstAcceptableRank, 5);
  assert.equal(item.plain.after.distractorRank, 5);
  assert.equal(item.plain.hitLost, true);
  assert.equal(item.index.hitLost, false);
  assert.deepEqual(item.distractorTaskEvidence, [
    { field: "task", word: "run" },
    { field: "task", word: "tests" },
  ]);
  assert.deepEqual(item.distractorOtherEvidence, []);
  assert.deepEqual(item.distractorPlainEvidence, [
    { field: "description", word: "the" },
  ]);
  const [fallout] = report.falloutCases;
  assert.deepEqual(fallout.plainDroppedIds, [target.id]);
  assert.deepEqual(
    fallout.distractorPlainEvidence,
    item.distractorPlainEvidence,
  );
  const markdown = taskRecombinationMarkdown(report).split(
    "## Acceptable results that fell out",
  )[1];
  assert.ok(markdown.includes('Plain text dropped [`"target"`]'));
  assert.match(markdown, /index task matches.*task:run, task:tests/i);
  assert.match(markdown, /plain-text matches.*description:the/i);

  const { spec } = buildTaskRecombinationDistractor(job, entries, 1);
  const control = {
    ...spec.entry,
    description: spec.entry.description.replace(" the ", " "),
  };
  const restored = await plainTextSearch([...entries, control])(job.query);
  assert.deepEqual(restored.ids, item.plain.before.topFiveIds);
});

test("matches on synthetic labels are reported separately from task evidence", async () => {
  const jobs = [sampleJob("labels", "run SYNTHETIC, synthetic carefully")];
  const report = await runTaskRecombinationExperiment({
    entries: [target],
    jobs,
  });
  const item = report.cases[0];
  assert.deepEqual(item.distractorTaskEvidence, [
    { field: "task", word: "run" },
  ]);
  assert.deepEqual(item.distractorOtherEvidence, [
    { field: "name", word: "synthetic" },
    { field: "tag", word: "synthetic" },
    { field: "description", word: "synthetic" },
    { field: "description", word: "carefully" },
  ]);
  assert.deepEqual(item.distractorPlainEvidence, [
    { field: "name", word: "synthetic" },
    { field: "description", word: "synthetic" },
    { field: "description", word: "carefully" },
  ]);
  assert.match(
    taskRecombinationMarkdown(report),
    /labels.*plain-text matches.*name:synthetic.*description:carefully/i,
  );
});

test("plain-text evidence keeps exact matches even below rank five", async () => {
  const entries = [
    ...["a", "b", "c", "d", "e"].map((id) =>
      makeEntry({ id, name: "Run the tests" }),
    ),
    target,
  ];
  const jobs = [
    sampleJob("below-cutoff", "run THE tests ＳＹＮＴＨＥＴＩＣ distractors"),
  ];
  const report = await runTaskRecombinationExperiment({ entries, jobs });
  const [item] = report.cases;
  assert.equal(item.plain.after.distractorRank, null);
  assert.deepEqual(item.distractorPlainEvidence, [
    { field: "description", word: "the" },
  ]);
  assert.match(
    taskRecombinationMarkdown(report),
    /below-cutoff.*plain-text matches.*description:the/i,
  );
});

test("the distractor alone cannot score a hit through absent acceptable IDs", async () => {
  const base = "synthetic:task-recombination:x";
  const entries = [target, makeEntry({ id: base + ":1", name: "Gamma" })];
  const jobs = [sampleJob("x", "synthetic", base, base + ":2")];
  const {
    cases: [item],
  } = await runTaskRecombinationExperiment({ entries, jobs });
  assert.equal(item.distractor.id, base + ":3");
  assert.deepEqual(item.rightIds, jobs[0].rightIds);
  for (const method of [item.index, item.plain]) {
    assert.equal(method.before.hit, false);
    assert.deepEqual(method.after.topFiveIds, [item.distractor.id]);
    assert.equal(method.after.hit, false);
    assert.equal(method.after.firstAcceptableRank, null);
  }
});

test("long job IDs survive the report and leave room for ID collisions", async () => {
  const { jobs, entries } = loadDefaultTaskRecombinationInputs();
  jobs.at(-1).id = "x".repeat(500);
  const report = await runTaskRecombinationExperiment({ jobs, entries });
  assert.equal(report.cases.length, jobs.length);
  const last = report.cases.at(-1);
  assert.equal(last.id, jobs.at(-1).id);
  assert.ok(last.distractor.id.length <= 500);
  assert.ok(taskRecombinationMarkdown(report).includes(last.id));

  for (const id of ["x".repeat(471), last.id, "🧪".repeat(250)]) {
    const job = sampleJob(id, "run tests");
    const first = buildTaskRecombinationDistractor(job, [target], 1);
    const next = buildTaskRecombinationDistractor(
      job,
      [target, first.spec.entry],
      1,
    );
    assert.notEqual(next.spec.entry.id, first.spec.entry.id);
    assert.ok(next.spec.entry.id.length <= 500);
    assert.ok(next.spec.entry.id.isWellFormed());
  }
});
