import assert from "node:assert/strict";
import test from "node:test";
import { measureInferenceTagOnlyCoverage } from "../packages/core/src/inference-tag-only-coverage.ts";

const entry = (overrides = {}) => ({
  id: "skill:synthetic",
  name: "Example helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("accounts for paired descriptions and tags with only synthetic labels", () => {
  const result = measureInferenceTagOnlyCoverage([
    {
      entry: entry({ id: "skill:description" }),
      tasks: [{ verb: "build", object: "reports" }],
      description: "Build reports.",
      tags: ["build reports", "build reports"],
    },
    {
      entry: entry({ id: "skill:unsupported" }),
      tasks: [{ verb: "transform", object: "reports" }],
      description: "Transform reports.",
      tags: ["transform reports"],
    },
    {
      entry: entry({ id: "skill:unlabelled" }),
      description: "Build reports.",
      tags: ["build reports"],
    },
    {
      entry: entry({ id: "skill:contradictory" }),
      tasks: [{ verb: "check", object: "reports" }],
      description: "Build reports.",
      tags: ["check reports"],
    },
    {
      entry: entry({ id: "skill:name-only", name: "Build reports" }),
      tasks: [{ verb: "build", object: "reports" }],
      description: "General assistance.",
      tags: ["build reports", "build reports"],
    },
    {
      entry: entry({
        id: "skill:stated",
        tasks: {
          value: [{ verb: "build", object: "reports" }],
          origin: "stated",
        },
      }),
      tasks: [{ verb: "build", object: "reports" }],
      description: "Build reports.",
      tags: ["build reports"],
    },
  ]);

  assert.deepEqual(result, {
    description: {
      correct: 1,
      missed: 2,
      incorrect: 1,
      nameOnlySuccesses: 1,
      unlabelled: 1,
      excludedStated: 1,
    },
    tags: {
      correct: 0,
      missed: 3,
      incorrect: 0,
      nameOnlySuccesses: 1,
      unlabelled: 1,
      excludedStated: 1,
    },
    nameOnly: {
      correct: 1,
      missed: 3,
      incorrect: 0,
      nameOnlySuccesses: 0,
      unlabelled: 1,
      excludedStated: 1,
    },
    validationBasis: "caller-supplied-pairs-and-labels-only",
  });
});

test("does not mutate caller entries or count repeated tags as assignments", () => {
  const source = entry({ name: "Build reports" });
  const pair = {
    entry: source,
    tasks: [{ verb: "build", object: "reports" }],
    description: "General assistance.",
    tags: ["build reports", "build reports", "build reports"],
  };

  const result = measureInferenceTagOnlyCoverage([pair]);

  assert.equal(result.tags.nameOnlySuccesses, 1);
  assert.equal(result.tags.correct, 0);
  assert.equal(result.tags.missed, 0);
  assert.equal(result.tags.incorrect, 0);
  assert.equal(source.description, undefined);
  assert.equal(source.tasks, undefined);
});
