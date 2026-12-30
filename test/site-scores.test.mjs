import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_POOR_SCORES,
  siteScoreView,
} from "../packages/core/src/site-scores.ts";

test("published scores name their site and keep their own scale", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        scores: [{ label: "Security", value: "a" }],
      },
      {
        source: "agentskill.sh",
        scores: [{ label: "Security score", value: 72, max: 100 }],
      },
      { source: "other-site", scores: [{ label: "Score", value: "Gold" }] },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map(({ site, shown }) => [site, shown]),
    [
      ["Skills Directory", "A"],
      ["agentskill.sh", "72 of 100"],
      ["other-site", "Gold"],
    ],
  );
});

test("a good grade does not clear a failed local scan", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        scores: [{ label: "Security", value: "A" }],
      },
    ],
    "failed",
  );
  assert.equal(view.pauses, true);
  assert.equal(view.lines[0].tone, "plain");
  assert.match(view.lines[0].text, /does not clear the local scan/);
  assert.doesNotMatch(view.lines[0].text, /safe/i);
});

test("a poor grade warns beside a passed scan without pausing", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        scores: [{ label: "Security", value: "f" }],
      },
    ],
    "passed",
  );
  assert.equal(view.pauses, false);
  assert.equal(view.lines[0].shown, "F");
  assert.equal(view.lines[0].tone, "warning");
  assert.match(view.lines[0].text, /Skills Directory.*F/);
});

test("numeric poor score boundary is below 50", () => {
  const listing = {
    source: "agentskill.sh",
    scores: [
      { label: "Security", value: 49 },
      { label: "Security", value: 50 },
    ],
  };
  const view = siteScoreView([listing], "passed");
  assert.deepEqual(
    view.lines.map((line) => line.tone),
    ["warning", "plain"],
  );
  assert.deepEqual(
    view.lines.map((line) => line.shown),
    ["49", "50"],
  );
  assert.deepEqual(DEFAULT_POOR_SCORES, {
    poorGrades: ["D", "E", "F"],
    poorBelow: 50,
  });
});

test("stars and ratings stay plain and separate scores are not merged", () => {
  const view = siteScoreView(
    [
      {
        source: "agentskill.sh",
        scores: [
          { label: "Stars", value: 1 },
          { label: "Security", value: 49 },
        ],
      },
      { source: "skills-directory", scores: [{ label: "Grade", value: "F" }] },
    ],
    "passed",
  );
  assert.equal(view.lines.length, 3);
  assert.deepEqual(
    view.lines.map((line) => line.tone),
    ["plain", "warning", "warning"],
  );
  assert.deepEqual(
    view.lines.map((line) => line.site),
    ["agentskill.sh", "agentskill.sh", "Skills Directory"],
  );
});

test("invalid numbers and out of range security values are left out", () => {
  const view = siteScoreView(
    [
      {
        source: "agentskill.sh",
        scores: [
          { label: "Security", value: Number.NaN },
          { label: "Security", value: Number.POSITIVE_INFINITY },
          { label: "Security", value: -1 },
          { label: "Security", value: 101 },
          { label: "Security", value: 0 },
        ],
      },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map((line) => line.shown),
    ["0"],
  );
  assert.equal(view.lines[0].tone, "warning");
});
