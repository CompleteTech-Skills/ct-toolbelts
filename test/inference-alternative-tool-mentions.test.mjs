import assert from "node:assert/strict";
import test from "node:test";
import { measureInferenceAlternativeToolMentions } from "../packages/core/src/inference-alternative-tool-mentions.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const task = (verb, object) => ({ verb, object });
const entry = (id, description, extra = {}) => ({
  id,
  name: "Comparison helper",
  description,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...extra,
});
const pair = (
  id,
  subjectDescription,
  alternativeDescription,
  expected,
  extra = {},
) => ({
  id: `skill:${id}`,
  subject: entry(`skill:${id}`, subjectDescription, extra.subject),
  alternative: entry(`skill:${id}`, alternativeDescription, extra.alternative),
  expected: {
    subject: expected.subject,
    alternative: expected.alternative,
  },
});

const examples = [
  pair(
    "subject-searches",
    "Searches local files, unlike Atlas, which builds dashboards.",
    "Build dashboards, while Atlas searches local files.",
    {
      subject: [task("search", "local files")],
      alternative: [task("build", "dashboards")],
    },
  ),
  pair(
    "subject-builds-and-compares",
    "Build dashboards and compare with Atlas file search.",
    "Search files and compare with Atlas dashboard building.",
    {
      subject: [task("build", "dashboards")],
      alternative: [task("search", "files")],
    },
  ),
  pair(
    "explicit-source-task",
    "Searches local files, unlike Atlas, which builds dashboards.",
    "Build dashboards, while Atlas searches local files.",
    {
      subject: [task("search", "local files")],
      alternative: [task("build", "dashboards")],
    },
    { subject: { tasks: marked([task("search", "local files")]) } },
  ),
  pair(
    "abstains",
    "Unlike Atlas, this helper has a different approach.",
    "Unlike this helper, Atlas has a different approach.",
    { subject: [task("search", "local files")], alternative: [] },
  ),
];

test("measures extra and missed comparison assignments separately from abstentions", () => {
  const report = measureInferenceAlternativeToolMentions(examples);

  assert.deepEqual(report.counts, {
    pairs: 4,
    listings: 8,
    eligibleListings: 7,
    sourceStatedListings: 1,
    sourceStatedPreserved: 1,
    extras: 2,
    missed: 2,
    abstentions: 1,
    exactListings: 4,
  });
  assert.equal(report.validationBasis, "synthetic-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.deepEqual(
    report.pairs.find(({ id }) => id === "skill:subject-builds-and-compares"),
    {
      id: "skill:subject-builds-and-compares",
      subject: {
        outcome: "extra-and-missed",
        expected: [task("build", "dashboards")],
        inferred: [
          task("build", "dashboards and compare with Atlas file search"),
        ],
        extra: [task("build", "dashboards and compare with Atlas file search")],
        missed: [task("build", "dashboards")],
        statedPreserved: true,
        affectedInferred: [
          task("build", "dashboards and compare with Atlas file search"),
        ],
      },
      alternative: {
        outcome: "extra-and-missed",
        expected: [task("search", "files")],
        inferred: [
          task("search", "files and compare with Atlas dashboard building"),
        ],
        extra: [
          task("search", "files and compare with Atlas dashboard building"),
        ],
        missed: [task("search", "files")],
        statedPreserved: true,
        affectedInferred: [
          task("search", "files and compare with Atlas dashboard building"),
        ],
      },
    },
  );
  assert.equal(
    report.pairs.find(({ id }) => id === "skill:abstains").subject.outcome,
    "abstained",
  );
  assert.equal(
    report.pairs.find(({ id }) => id === "skill:explicit-source-task").subject
      .outcome,
    "source-stated",
  );
});

test("is stable when pair order changes and repeated expected labels are deduplicated", () => {
  const repeated = [
    ...examples,
    pair(
      "repeat-label",
      "Searches local files, unlike Atlas, which builds dashboards.",
      "Build dashboards, while Atlas searches local files.",
      {
        subject: [task("search", "local files"), task("search", "local files")],
        alternative: [task("build", "dashboards"), task("build", "dashboards")],
      },
    ),
  ];
  const report = measureInferenceAlternativeToolMentions(repeated);
  assert.deepEqual(
    measureInferenceAlternativeToolMentions([...repeated].reverse()),
    report,
  );
  assert.equal(report.counts.pairs, 5);
  assert.equal(report.counts.exactListings, 6);
  assert.equal(report.counts.extras, 2);
  assert.equal(report.counts.missed, 2);
  assert.equal(report.counts.abstentions, 1);
});
