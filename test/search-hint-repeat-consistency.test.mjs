import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSearchHintRepeatability } from "../experiments/search-hint-repeat-consistency.ts";

const observation = (jobId, hintPresent, searched, topics = ["everyday"]) => ({
  jobId,
  agentVersion: "agent@1.0",
  hintPresent,
  searched,
  topics,
});

test("classifies repeated conditions, keeps uneven counts, and pairs covered jobs", () => {
  const result = analyzeSearchHintRepeatability([
    observation("ordinary", false, false),
    observation("ordinary", false, false),
    observation("ordinary", true, true),
    observation("ordinary", true, true),
    observation("ordinary", true, false),
    observation("missing-tool", false, true, ["missing-tool"]),
    observation("missing-tool", false, true, ["missing-tool"]),
    observation("missing-tool", true, true, ["missing-tool"]),
    observation("missing-tool", true, true, ["missing-tool"]),
    observation("convention", false, false, ["team-convention"]),
    observation("convention", false, false, ["team-convention"]),
    observation("convention", true, false, ["team-convention"]),
    observation("convention", true, false, ["team-convention"]),
    observation("single-repeat", false, true),
  ]);

  assert.deepEqual(
    result.groups.map(
      ({
        jobId,
        hintPresent,
        observations,
        searched,
        skipped,
        classification,
      }) => ({
        jobId,
        hintPresent,
        observations,
        searched,
        skipped,
        classification,
      }),
    ),
    [
      {
        jobId: "convention",
        hintPresent: false,
        observations: 2,
        searched: 0,
        skipped: 2,
        classification: "consistently-skipped",
      },
      {
        jobId: "convention",
        hintPresent: true,
        observations: 2,
        searched: 0,
        skipped: 2,
        classification: "consistently-skipped",
      },
      {
        jobId: "missing-tool",
        hintPresent: false,
        observations: 2,
        searched: 2,
        skipped: 0,
        classification: "consistently-searched",
      },
      {
        jobId: "missing-tool",
        hintPresent: true,
        observations: 2,
        searched: 2,
        skipped: 0,
        classification: "consistently-searched",
      },
      {
        jobId: "ordinary",
        hintPresent: false,
        observations: 2,
        searched: 0,
        skipped: 2,
        classification: "consistently-skipped",
      },
      {
        jobId: "ordinary",
        hintPresent: true,
        observations: 3,
        searched: 2,
        skipped: 1,
        classification: "mixed",
      },
      {
        jobId: "single-repeat",
        hintPresent: false,
        observations: 1,
        searched: 1,
        skipped: 0,
        classification: "insufficient",
      },
    ],
  );
  assert.deepEqual(result.pairedChanges, [
    {
      agentVersion: "agent@1.0",
      jobId: "convention",
      withoutHintRate: 0,
      withHintRate: 0,
      change: 0,
      changed: false,
    },
    {
      agentVersion: "agent@1.0",
      jobId: "missing-tool",
      withoutHintRate: 1,
      withHintRate: 1,
      change: 0,
      changed: false,
    },
    {
      agentVersion: "agent@1.0",
      jobId: "ordinary",
      withoutHintRate: 0,
      withHintRate: 2 / 3,
      change: 2 / 3,
      changed: true,
    },
  ]);
  assert.deepEqual(
    result.categoryBreakdown.map(({ category, groups }) => [category, groups]),
    [
      ["ordinary", 3],
      ["missing-tools", 2],
      ["team-conventions", 2],
    ],
  );
  assert.deepEqual(result.changedJobIds, ["ordinary"]);
});

test("does not pair jobs missing either hint condition and is input-order independent", () => {
  const records = [
    observation("covered", false, true),
    observation("covered", false, false),
    observation("covered", true, true),
    observation("covered", true, false),
    observation("no-hint", false, true),
    observation("hint-only", true, false),
  ];
  const forward = analyzeSearchHintRepeatability(records);
  const reverse = analyzeSearchHintRepeatability([...records].reverse());

  assert.deepEqual(reverse, forward);
  assert.deepEqual(
    forward.pairedChanges.map(({ jobId }) => jobId),
    ["covered"],
  );
  assert.deepEqual(forward.unpairedJobs, ["hint-only", "no-hint"]);
});

test("rejects contradictory metadata for one job and invalid observations", () => {
  assert.throws(
    () =>
      analyzeSearchHintRepeatability([
        observation("same-job", false, true, ["everyday"]),
        observation("same-job", true, false, ["missing-tool"]),
      ]),
    /conflicting topics.*same-job/,
  );
  assert.throws(
    () => analyzeSearchHintRepeatability([observation("", false, true)]),
    /jobId must not be blank/,
  );
  assert.throws(
    () =>
      analyzeSearchHintRepeatability([
        { ...observation("job", false, true), searched: "yes" },
      ]),
    /searched must be a boolean/,
  );
});

test("synthetic fixtures are labeled and never imply measured adoption", () => {
  const result = analyzeSearchHintRepeatability(
    [
      observation("fixture-job", false, false),
      observation("fixture-job", false, false),
    ],
    { evidence: "synthetic" },
  );

  assert.equal(result.evidence, "synthetic");
  assert.equal(result.measuredAdoption, false);
});
