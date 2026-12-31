import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { compareRepeatedConditionFixtures } from "../packages/core/src/inference-repeated-conditions.ts";

const entry = (id, description, useCases) => ({
  id: `skill:${id}`,
  name: "Synthetic condition helper",
  description,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  ...(useCases ? { useCases } : {}),
  private: false,
  mayBeSaved: true,
});

const fixtures = [
  {
    id: "semicolon-two-clauses",
    description: "Use when checking CSV headers; validating date columns.",
    expected: ["checking CSV headers", "validating date columns"],
  },
  {
    id: "positive-then-negated",
    description:
      "Use when reviewing access logs. Do not use when rotating production keys.",
    expected: ["reviewing access logs"],
  },
  {
    id: "duplicate-condition",
    description:
      "Use when checking CSV headers. Use when checking CSV headers.",
    expected: ["checking CSV headers"],
  },
  {
    id: "independent-sentences",
    description:
      "Use when comparing monthly revenue. Use when preparing quarterly forecasts.",
    expected: ["comparing monthly revenue", "preparing quarterly forecasts"],
  },
  {
    id: "only-negated-condition",
    description: "Do not use when deleting archived backups.",
    expected: [],
  },
  {
    id: "punctuation-semicolon",
    description:
      "Use when scanning package manifests; checking lockfile versions.",
    expected: ["scanning package manifests", "checking lockfile versions"],
  },
  {
    id: "punctuation-period",
    description:
      "Use when scanning package manifests. Use when checking lockfile versions.",
    expected: ["scanning package manifests", "checking lockfile versions"],
  },
  {
    id: "source-stated-use-case",
    description: "Use when scanning package manifests.",
    stated: ["the publisher's stated scenario"],
    expected: ["the publisher's stated scenario"],
  },
];

function runFixture(fixture) {
  const stated = fixture.stated
    ? { value: fixture.stated, origin: "stated" }
    : undefined;
  const result = inferFields(entry(fixture.id, fixture.description, stated));
  return {
    id: fixture.id,
    expected: fixture.expected,
    actual: result.useCases?.value,
    ...(fixture.stated ? { sourceStated: fixture.stated } : {}),
  };
}

test("compares hand-labelled condition boundaries with existing inference", () => {
  const report = compareRepeatedConditionFixtures(fixtures.map(runFixture));
  const row = (id) => report.rows.find((candidate) => candidate.id === id);

  assert.deepEqual(row("semicolon-two-clauses"), {
    id: "semicolon-two-clauses",
    expected: ["checking CSV headers", "validating date columns"],
    actual: ["checking CSV headers; validating date columns"],
    joinedExpected: ["checking CSV headers", "validating date columns"],
    lostExpected: ["checking CSV headers", "validating date columns"],
    unexpectedActual: [],
    abstained: false,
    sourceStatedPreserved: undefined,
  });
  assert.deepEqual(row("positive-then-negated").actual, [
    "reviewing access logs",
  ]);
  assert.deepEqual(row("duplicate-condition").actual, ["checking CSV headers"]);
  assert.deepEqual(row("independent-sentences").actual, [
    "comparing monthly revenue",
    "preparing quarterly forecasts",
  ]);
  assert.equal(row("only-negated-condition").abstained, true);
  assert.deepEqual(row("only-negated-condition").actual, []);

  assert.deepEqual(row("punctuation-semicolon").actual, [
    "scanning package manifests; checking lockfile versions",
  ]);
  assert.deepEqual(row("punctuation-period").actual, [
    "scanning package manifests",
    "checking lockfile versions",
  ]);
  assert.equal(row("source-stated-use-case").sourceStatedPreserved, true);
  assert.deepEqual(row("source-stated-use-case").actual, [
    "the publisher's stated scenario",
  ]);

  assert.deepEqual(report.counts, {
    fixtures: 8,
    joined: 2,
    lost: 4,
    incorrectlyAttributed: 0,
    abstained: 1,
  });
});
