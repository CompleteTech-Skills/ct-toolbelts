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
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Security", value: "a" }],
      },
      {
        source: "agentskill.sh",
        listingUrl: "https://example.test/agents/example-skill",
        scores: [{ label: "Security score", value: 72, max: 100 }],
      },
      {
        source: "other-site",
        listingUrl: "https://example.test/other/example-skill",
        scores: [{ label: "Score", value: "Gold" }],
      },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map(({ site, shown }) => [site, shown]),
    [
      ["Skills Directory", "See the grade on Skills Directory"],
      ["agentskill.sh", "72 of 100"],
      ["other-site", "Gold"],
    ],
  );
  assert.equal(view.lines[0].url, "https://example.test/skills/example-skill");
  assert.doesNotMatch(view.lines[0].text, /\bA\b/);
});

test("Skills Directory grades link to the listing until the site answers", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Security", value: "A" }],
      },
    ],
    "failed",
  );
  assert.equal(view.pauses, true);
  assert.equal(view.lines[0].tone, "plain");
  assert.equal(view.lines[0].text, "See the grade on Skills Directory");
  assert.equal(view.lines[0].url, "https://example.test/skills/example-skill");
  assert.doesNotMatch(view.lines[0].text, /reports [A-F]/);
});

test("a poor Skills Directory grade is not repeated before site approval", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Security", value: "f" }],
      },
    ],
    "passed",
  );
  assert.equal(view.pauses, false);
  assert.equal(view.lines[0].shown, "See the grade on Skills Directory");
  assert.equal(view.lines[0].tone, "plain");
  assert.equal(view.lines[0].url, "https://example.test/skills/example-skill");
});

test("poor security grades from other sources warn with the shown value", () => {
  const view = siteScoreView(
    [
      {
        source: "other-site",
        listingUrl: "https://example.test/other/example-skill",
        scores: [
          { label: "Security grade", value: "F" },
          { label: "Grade", value: "C" },
        ],
      },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map(({ shown, tone }) => [shown, tone]),
    [
      ["F", "warning"],
      ["C", "plain"],
    ],
  );
  assert.equal(
    view.lines[0].text,
    "other-site reports F for Security grade. This grade is not a guarantee that a skill is safe.",
  );
});

test("lowercase poor security grades warn across non-directory sources", () => {
  const view = siteScoreView(
    [
      {
        source: "other-site",
        listingUrl: "https://example.test/other/example-skill",
        scores: [{ label: "Security grade", value: "f" }],
      },
      {
        source: "agentskill.sh",
        listingUrl: "https://example.test/agents/example-skill",
        scores: [{ label: "Grade", value: "d" }],
      },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map(({ shown, tone }) => [shown, tone]),
    [
      ["f", "warning"],
      ["d", "warning"],
    ],
  );
});

test("poor grade limits apply to shown grades", () => {
  const view = siteScoreView(
    [
      {
        source: "other-site",
        listingUrl: "https://example.test/other/example-skill",
        scores: [{ label: "Grade", value: "B" }],
      },
    ],
    "passed",
    { poorGrades: ["B"], poorBelow: 50 },
  );
  assert.equal(view.lines[0].tone, "warning");
  assert.match(view.lines[0].text, /reports B for Grade/);
});

test("every Skills Directory letter grade uses the listing link", () => {
  for (const grade of ["A", "B", "C", "D", "E", "F"]) {
    const view = siteScoreView(
      [
        {
          source: "skills-directory",
          listingUrl: "https://example.test/skills/example-skill",
          scores: [{ label: "Security", value: grade }],
        },
      ],
      "passed",
    );
    assert.equal(view.lines[0].text, "See the grade on Skills Directory");
    assert.equal(
      view.lines[0].url,
      "https://example.test/skills/example-skill",
    );
  }
});

test("Skills Directory numeric security scores link to the listing after a passed scan", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Security score", value: 30, max: 100 }],
      },
    ],
    "passed",
  );
  assert.equal(view.pauses, false);
  assert.equal(view.lines[0].tone, "plain");
  assert.equal(
    view.lines[0].text,
    "See the security score on Skills Directory",
  );
  assert.equal(view.lines[0].url, "https://example.test/skills/example-skill");
  assert.doesNotMatch(view.lines[0].text, /30/);
});

test("Skills Directory numeric security scores link to the listing after a failed scan", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Security score", value: 30, max: 100 }],
      },
    ],
    "failed",
  );
  assert.equal(view.pauses, true);
  assert.equal(view.lines[0].tone, "plain");
  assert.equal(
    view.lines[0].text,
    "See the security score on Skills Directory",
  );
  assert.equal(view.lines[0].url, "https://example.test/skills/example-skill");
  assert.doesNotMatch(view.lines[0].text, /30/);
});

test("Skills Directory security and grade labels link regardless of value shape", () => {
  const view = siteScoreView(
    [
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [
          { label: "Security", value: "B-" },
          { label: "Security score", value: "30" },
          { label: "Security grade", value: "F " },
          { label: "Grade", value: "30" },
        ],
      },
    ],
    "passed",
  );
  assert.deepEqual(
    view.lines.map(({ text, tone, url }) => [text, tone, url]),
    [
      [
        "See the grade on Skills Directory",
        "plain",
        "https://example.test/skills/example-skill",
      ],
      [
        "See the security score on Skills Directory",
        "plain",
        "https://example.test/skills/example-skill",
      ],
      [
        "See the grade on Skills Directory",
        "plain",
        "https://example.test/skills/example-skill",
      ],
      [
        "See the grade on Skills Directory",
        "plain",
        "https://example.test/skills/example-skill",
      ],
    ],
  );
});

test("numeric poor score boundary is below 50", () => {
  const listing = {
    source: "agentskill.sh",
    listingUrl: "https://example.test/agents/example-skill",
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
        listingUrl: "https://example.test/agents/example-skill",
        scores: [
          { label: "Stars", value: 1 },
          { label: "Security", value: 49 },
        ],
      },
      {
        source: "skills-directory",
        listingUrl: "https://example.test/skills/example-skill",
        scores: [{ label: "Grade", value: "F" }],
      },
    ],
    "passed",
  );
  assert.equal(view.lines.length, 3);
  assert.deepEqual(
    view.lines.map((line) => line.tone),
    ["plain", "warning", "plain"],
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
        listingUrl: "https://example.test/agents/example-skill",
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
