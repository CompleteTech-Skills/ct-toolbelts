import assert from "node:assert/strict";
import test from "node:test";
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
    assert.match(item.distractor.name, /^Synthetic recombination distractor /);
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
      description: "Task matches only the synthetic filler.",
      tasks: [{ verb: "archive", object: "catalog notes" }],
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
      query: "archive catalog notes",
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
  assert.match(report.ineligible[2].reason, /distinct verb\/object/);

  const built = buildTaskRecombinationDistractor(jobs[1], entries, 1);
  assert.equal(built.ok, false);

  const markdown = taskRecombinationMarkdown(report);
  assert.match(markdown, /missing-right-id/);
  assert.match(markdown, /missing-task-metadata/);
  assert.match(markdown, /unrecombinable-task/);
});
