import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSearchHintVersions,
  formatSearchHintVersionComparisonMarkdown,
} from "../experiments/search-hint-version-comparison.ts";
import { SEARCH_CHOICE_SAMPLES } from "./fixtures/search-choice-samples.mjs";

const observation = (
  version,
  sampleId,
  condition,
  searched,
  selectedIds = [],
  extra = {},
) => ({
  agent: "fixture-agent",
  agentVersion: version,
  sampleId,
  trial: "trial-1",
  condition,
  searched,
  selectedIds,
  ...extra,
});

const compare = (observations) =>
  compareSearchHintVersions({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
    agent: "fixture-agent",
    olderVersion: "1.0",
    newerVersion: "2.0",
  });

test("uses only common complete identities, reports reverse search effects and separate selection changes", () => {
  const observations = [
    observation("1.0", "single-pdf-literal", "without-hint", false),
    observation("1.0", "single-pdf-literal", "with-hint", true, [
      "tool:pdf-extract",
    ]),
    observation("2.0", "single-pdf-literal", "without-hint", true, [
      "tool:pdf-extract",
    ]),
    observation("2.0", "single-pdf-literal", "with-hint", false),
    observation("1.0", "none-sql-join-literal", "without-hint", true),
    observation("1.0", "none-sql-join-literal", "with-hint", false),
    observation("2.0", "none-sql-join-literal", "without-hint", true),
    observation("2.0", "none-sql-join-literal", "with-hint", false),
    // Only one complete version: excluded from comparison and listed separately.
    observation("1.0", "single-house-style-literal", "without-hint", false),
    observation("1.0", "single-house-style-literal", "with-hint", true, [
      "skill:house-style-lint",
    ]),
    // Duplicate condition makes this identity ambiguous, never arbitrarily paired.
    observation("2.0", "single-pr-convention-literal", "without-hint", false),
    observation(
      "2.0",
      "single-pr-convention-literal",
      "without-hint",
      true,
      [],
      { runId: "repeat" },
    ),
    observation("2.0", "single-pr-convention-literal", "with-hint", true, [
      "skill:team-pr-checklist",
    ]),
  ];
  const report = compare(observations);
  assert.equal(report.matchedTrials.length, 2);
  assert.equal(report.older.searchesGained, 1);
  assert.equal(report.older.searchesLost, 1);
  assert.equal(report.newer.searchesGained, 0);
  assert.equal(report.newer.searchesLost, 2);
  assert.equal(report.older.selectionGained, 1);
  assert.equal(report.newer.selectionLost, 1);
  assert.equal(report.byCategory.everyday.common.pairedTrials, 1);
  assert.equal(report.byCategory["missing-tools"].common.searchesGained, 1);
  assert.equal(report.byCategory["team-conventions"].common.pairedTrials, 0);
  assert.ok(
    report.unmatched.some((entry) => entry.reason === "missing-version"),
  );
  assert.ok(
    report.unmatched.some((entry) => entry.reason === "ambiguous-repeated-run"),
  );
  const markdown = formatSearchHintVersionComparisonMarkdown(report);
  assert.match(markdown, /HOLD pending #186 and #86/);
  assert.match(markdown, /selection gained/);
  assert.match(markdown, /Unmatched or ambiguous records/);
});

test("identical version effects produce identical totals and stable markdown", () => {
  const observations = [];
  for (const version of ["1.0", "2.0"]) {
    observations.push(
      observation(version, "single-pdf-literal", "without-hint", false),
      observation(version, "single-pdf-literal", "with-hint", true, [
        "tool:pdf-extract",
      ]),
      observation(version, "none-sql-join-literal", "without-hint", false),
      observation(version, "none-sql-join-literal", "with-hint", false),
    );
  }
  const report = compare(observations);
  assert.deepEqual(report.older, report.newer);
  assert.deepEqual(
    report.byCategory.everyday.older,
    report.byCategory.everyday.newer,
  );
  const markdown = formatSearchHintVersionComparisonMarkdown(report);
  assert.equal(markdown, formatSearchHintVersionComparisonMarkdown(report));
});

test("empty overlap has zero comparison totals and lists both version records", () => {
  const report = compare([
    observation("1.0", "single-pdf-literal", "without-hint", false),
    observation("1.0", "single-pdf-literal", "with-hint", true, [
      "tool:pdf-extract",
    ]),
    observation("2.0", "single-house-style-literal", "without-hint", false),
    observation("2.0", "single-house-style-literal", "with-hint", true, [
      "skill:house-style-lint",
    ]),
  ]);
  assert.equal(report.matchedTrials.length, 0);
  assert.equal(report.common.pairedTrials, 0);
  assert.equal(report.older.searchesGained, 0);
  assert.equal(report.newer.searchesGained, 0);
  assert.equal(
    report.unmatched.filter((entry) => entry.reason === "missing-version")
      .length,
    4,
  );
  assert.deepEqual(
    report.unmatched
      .filter((entry) => entry.reason === "missing-version")
      .map(({ agentVersion, condition }) => [agentVersion, condition]),
    [
      ["1.0", "with-hint"],
      ["1.0", "without-hint"],
      ["2.0", "with-hint"],
      ["2.0", "without-hint"],
    ],
  );
});

test("trims options and observation identities before matching versions", () => {
  const observations = [
    observation("1.0 ", "single-pdf-literal", "without-hint", false),
    observation("1.0 ", "single-pdf-literal", "with-hint", true, [
      "tool:pdf-extract",
    ]),
    observation("2.0", "single-pdf-literal", "without-hint", false),
    observation("2.0", "single-pdf-literal", "with-hint", true, [
      "tool:pdf-extract",
    ]),
  ].map((entry) => ({ ...entry, agent: " fixture-agent " }));
  const report = compareSearchHintVersions({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations,
    agent: " fixture-agent ",
    olderVersion: " 1.0 ",
    newerVersion: " 2.0 ",
  });
  assert.equal(report.matchedTrials.length, 1);
  assert.equal(report.metadata.agent, "fixture-agent");
  assert.equal(report.metadata.olderVersion, "1.0");
  assert.throws(
    () =>
      compareSearchHintVersions({
        expectations: SEARCH_CHOICE_SAMPLES,
        observations,
        agent: "fixture-agent",
        olderVersion: "1.0",
        newerVersion: " 1.0 ",
      }),
    /must differ/,
  );
});

test("escapes pipes and collapses newlines in unmatched markdown cells", () => {
  const newVersion = "2|.0\nextra";
  const report = compareSearchHintVersions({
    expectations: SEARCH_CHOICE_SAMPLES,
    observations: [
      observation("1.0", "single-pdf-literal", "without-hint", false),
      observation("1.0", "single-pdf-literal", "with-hint", true, [
        "tool:pdf-extract",
      ]),
      observation(
        newVersion,
        "single-house-style-literal",
        "without-hint",
        false,
        [],
        {
          trial: "trial|line\nbreak",
        },
      ),
      observation(
        newVersion,
        "single-house-style-literal",
        "with-hint",
        true,
        ["skill:house-style-lint"],
        { trial: "trial|line\nbreak" },
      ),
    ],
    agent: "fixture-agent",
    olderVersion: "1.0",
    newerVersion: newVersion,
  });
  const markdown = formatSearchHintVersionComparisonMarkdown(report);
  assert.match(markdown, /2\\\|\.0 extra/);
  assert.match(markdown, /trial\\\|line break/);
  assert.match(markdown, /no fully matched counterpart in 1\.0/);
  assert.doesNotMatch(markdown, /2\|\.0|trial\|line|\nextra|\nbreak/);
});
