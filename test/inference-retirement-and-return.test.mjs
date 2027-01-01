import assert from "node:assert/strict";
import test from "node:test";
import { reviewInferenceRetirementAndReturn } from "../packages/core/src/inference-retirement-and-return.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const entry = (id, name, description, tasks) => ({
  id,
  name,
  description,
  kind: stated("skill"),
  ...(tasks ? { tasks: stated(tasks) } : {}),
  sources: stated(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
});
const snapshot = (revision, item, activeTasks, retiredTasks) => ({
  revision,
  entry: item,
  activeTasks,
  retiredTasks,
});

test("measures an inferred task across retirement and return using ordered revisions", () => {
  const active = task("convert", "JSON files");
  const retired = task("convert", "CSV files");
  const report = reviewInferenceRetirementAndReturn([
    {
      id: "converter-identity",
      snapshots: [
        snapshot(
          "1",
          entry(
            "skill:converter",
            "Format Converter",
            "Convert JSON files. Convert CSV files.",
          ),
          [active, retired],
          [],
        ),
        snapshot(
          "2",
          entry("skill:converter", "Format Converter", "Convert JSON files."),
          [active],
          [retired],
        ),
        snapshot(
          "3",
          entry(
            "skill:converter",
            "Format Converter",
            "Convert CSV files. Convert JSON files.",
          ),
          [retired, active],
          [],
        ),
      ],
    },
  ]);

  assert.equal(
    report.evidence,
    "synthetic or caller-supplied ordered snapshots; not empirical listings",
  );
  assert.deepEqual(report.completeSequences, ["converter-identity"]);
  assert.deepEqual(
    report.phases.map(({ review }) => [
      review.counts.activeMatches,
      review.counts.retiredInferred,
      review.counts.otherGuesses,
      review.counts.abstentions,
    ]),
    [
      [2, 0, 0, 0],
      [1, 0, 0, 0],
      [2, 0, 0, 0],
    ],
  );
  assert.equal(report.counts.phases, 3);
});

test("separates retired guesses, abstention, other active guesses, and stated values", () => {
  const current = task("convert", "JSON files");
  const retired = task("convert", "CSV files");
  const unrelated = task("summarize", "meeting notes");
  const report = reviewInferenceRetirementAndReturn([
    {
      id: "identity-a",
      snapshots: [
        snapshot(
          "retired",
          entry("skill:a", "Same Name", "Convert CSV files."),
          [current],
          [retired],
        ),
        snapshot(
          "absent",
          entry("skill:a", "Same Name", undefined),
          [current],
          [retired],
        ),
        snapshot(
          "other",
          entry("skill:a", "Same Name", "Summarize meeting notes."),
          [current],
          [retired],
        ),
        snapshot(
          "stated",
          entry("skill:a", "Same Name", "Convert CSV files.", [retired]),
          [current],
          [retired],
        ),
      ],
    },
  ]);

  assert.equal(report.phases[0].review.counts.retiredInferred, 1);
  assert.equal(report.phases[1].review.counts.abstentions, 1);
  assert.equal(report.phases[2].review.counts.otherGuesses, 1);
  assert.equal(
    report.phases[2].review.otherGuesses[0].task.verb,
    unrelated.verb,
  );
  assert.equal(report.phases[3].review.counts.statedTasks, 1);
  assert.equal(report.phases[3].review.counts.retiredInferred, 0);
});

test("keeps identical names with different identities separate and reports missing labels and revisions", () => {
  const report = reviewInferenceRetirementAndReturn([
    {
      id: "first",
      snapshots: [
        snapshot(
          "1",
          entry("skill:first", "Twin", "Convert JSON files."),
          [],
          [],
        ),
        {
          entry: entry("skill:first", "Twin", "Convert CSV files."),
          activeTasks: [],
          retiredTasks: [],
        },
      ],
    },
    {
      id: "second",
      snapshots: [
        snapshot(
          "1",
          entry("skill:second", "Twin", "Convert JSON files."),
          [],
          [],
        ),
        {
          revision: "2",
          entry: entry("skill:second", "Twin", "Convert CSV files."),
          activeTasks: [],
        },
      ],
    },
  ]);

  assert.deepEqual(report.completeSequences, []);
  assert.deepEqual(report.missingLabelSequences, ["second"]);
  assert.deepEqual(report.missingRevisionSequences, ["first"]);
  assert.deepEqual(
    report.phases.map(({ entryId }) => entryId),
    ["skill:first", "skill:first", "skill:second", "skill:second"],
  );
  assert.equal(report.counts.sequences, 2);
});

test("rejects identity changes inside a sequence", () => {
  assert.throws(
    () =>
      reviewInferenceRetirementAndReturn([
        {
          id: "bad-sequence",
          snapshots: [
            snapshot(
              "1",
              entry("skill:first", "Twin", "Convert JSON files."),
              [],
              [],
            ),
            snapshot(
              "2",
              entry("skill:second", "Twin", "Convert CSV files."),
              [],
              [],
            ),
          ],
        },
      ]),
    /share entry\.id/,
  );
});
