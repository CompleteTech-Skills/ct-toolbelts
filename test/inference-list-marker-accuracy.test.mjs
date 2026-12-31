import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { measureListMarkerAccuracy } from "../packages/core/src/inference-list-marker-accuracy.ts";

const entry = (id, description, extra = {}) => ({
  id,
  name: "synthetic fixture",
  description,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-fixture-set"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...extra,
});

// Hand-labelled pairs are invented solely to probe numbered-marker effects.
const pairs = [
  {
    id: "syn-list-single-digit-action",
    plain: entry(
      "syn-list-single-digit-action",
      "Draft release notes. Use when preparing a release.",
    ),
    numbered: entry(
      "syn-list-single-digit-action",
      "1. Draft release notes. Use when preparing a release.",
    ),
    category: "writing-and-content",
    tasks: [{ verb: "draft", object: "release notes" }],
    useCases: ["preparing a release"],
  },
  {
    id: "syn-list-multi-digit-action",
    plain: entry("syn-list-multi-digit-action", "Check deployment status."),
    numbered: entry(
      "syn-list-multi-digit-action",
      "12. Check deployment status.",
    ),
    category: "infrastructure",
    tasks: [{ verb: "check", object: "deployment status" }],
    useCases: [],
  },
  {
    id: "syn-list-decimal-object-version",
    plain: entry(
      "syn-list-decimal-object-version",
      "Compare version 2.4 configuration.",
    ),
    numbered: entry(
      "syn-list-decimal-object-version",
      "3. Compare version 2.4 configuration.",
    ),
    category: "software-development",
    tasks: [{ verb: "compare", object: "version 2.4 configuration" }],
    useCases: [],
  },
  {
    id: "syn-list-no-actionable-verb",
    plain: entry(
      "syn-list-no-actionable-verb",
      "Release 2.4 is the current format.",
    ),
    numbered: entry(
      "syn-list-no-actionable-verb",
      "14. Release 2.4 is the current format.",
    ),
    category: "other",
    tasks: [],
    useCases: [],
  },
  {
    id: "syn-list-stated-control",
    plain: entry("syn-list-stated-control", "Write documentation.", {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: {
        value: [{ verb: "write", object: "documentation" }],
        origin: "stated",
      },
      useCases: { value: ["writing guides"], origin: "stated" },
    }),
    numbered: entry("syn-list-stated-control", "15. Write documentation.", {
      category: { value: "writing-and-content", origin: "stated" },
      tasks: {
        value: [{ verb: "write", object: "documentation" }],
        origin: "stated",
      },
      useCases: { value: ["writing guides"], origin: "stated" },
    }),
    category: "writing-and-content",
    tasks: [{ verb: "write", object: "documentation" }],
    useCases: ["writing guides"],
  },
];

test("measures numbered markers through inference and evaluation with exact transitions", () => {
  const report = measureListMarkerAccuracy(pairs);
  assert.equal(report.validationBasis, "explicitly-synthetic-fixtures-only");
  assert.equal(report.realAccuracyClaimed, false);
  assert.equal(report.pairCount, 5);
  assert.deepEqual(report.fields.tasks.transitions[0], {
    fixture: "syn-list-single-digit-action",
    from: "correct",
    to: "correct",
    changed: false,
    plainValue: [{ verb: "draft", object: "release notes" }],
    numberedValue: [{ verb: "draft", object: "release notes" }],
  });
  assert.deepEqual(report.fields.tasks.transitions[1], {
    fixture: "syn-list-multi-digit-action",
    from: "correct",
    to: "correct",
    changed: false,
    plainValue: [{ verb: "check", object: "deployment status" }],
    numberedValue: [{ verb: "check", object: "deployment status" }],
  });
  assert.equal(
    report.fields.tasks.transitions[2].fixture,
    "syn-list-decimal-object-version",
  );
  assert.equal(report.fields.tasks.transitions[2].to, "correct");
  assert.equal(report.fields.tasks.transitions[3].from, "abstained");
  assert.equal(report.fields.tasks.transitions[3].to, "abstained");
  for (const field of ["category", "useCases"]) {
    assert.deepEqual(
      report.fields[field].transitions
        .filter(({ changed }) => changed)
        .map(({ fixture }) => fixture),
      [],
    );
    assert.ok(
      report.fields[field].transitions.every(({ from, to }) => from === to),
    );
  }
  assert.deepEqual(
    report.fields.tasks.transitions
      .filter(({ from, to }) => from !== to)
      .map(({ fixture }) => fixture),
    [],
  );
  assert.deepEqual(
    report.fields.tasks.transitions.map(({ to }) => to),
    ["correct", "correct", "correct", "abstained", "correct"],
  );
  assert.deepEqual(report.controls.statedFieldsPreserved, [
    "syn-list-stated-control",
  ]);
  assert.deepEqual(report.controls.statedFieldsChanged, []);
  assert.deepEqual(
    report.controls.provenancePreserved,
    pairs.map(({ id }) => id),
  );
  assert.deepEqual(report.controls.provenanceChanged, []);
  assert.deepEqual(
    [
      report.fields.tasks.correct,
      report.fields.tasks.incorrect,
      report.fields.tasks.abstained,
    ],
    [4, 0, 1],
  );
  assert.deepEqual(
    [
      report.fields.category.correct,
      report.fields.category.incorrect,
      report.fields.category.abstained,
    ],
    [2, 3, 0],
  );
  assert.deepEqual(
    [
      report.fields.useCases.correct,
      report.fields.useCases.incorrect,
      report.fields.useCases.abstained,
    ],
    [1, 0, 4],
  );
});

test("source-stated labels and provenance remain unchanged after inference", () => {
  for (const pair of pairs) {
    const beforePlain = structuredClone(pair.plain);
    const beforeNumbered = structuredClone(pair.numbered);
    const inferredPlain = inferFields(structuredClone(pair.plain));
    const inferredNumbered = inferFields(structuredClone(pair.numbered));
    assert.deepEqual(pair.plain, beforePlain);
    assert.deepEqual(pair.numbered, beforeNumbered);
    for (const field of ["category", "tasks", "useCases"]) {
      if (beforePlain[field]?.origin === "stated")
        assert.deepEqual(inferredPlain[field], beforePlain[field]);
      if (beforeNumbered[field]?.origin === "stated")
        assert.deepEqual(inferredNumbered[field], beforeNumbered[field]);
    }
    assert.deepEqual(inferredPlain.sources, beforePlain.sources);
    assert.deepEqual(inferredNumbered.sources, beforeNumbered.sources);
    assert.deepEqual(pair.plain.sources, {
      value: ["synthetic-fixture-set"],
      origin: "stated",
    });
    assert.deepEqual(pair.numbered.sources, pair.plain.sources);
  }
});

test("reported outcome totals agree with the existing evaluator", () => {
  const report = measureListMarkerAccuracy(pairs);
  for (const field of ["category", "tasks", "useCases"]) {
    const measured = measureInference(
      pairs.map((pair) => ({
        entry: pair.numbered,
        category: pair.category,
        tasks: pair.tasks,
        useCases: pair.useCases,
      })),
    );
    const outcomes = report.fields[field].transitions.map(({ to }) => to);
    assert.equal(
      outcomes.filter((outcome) => outcome === "correct").length,
      measured[field].correct,
    );
    assert.equal(
      outcomes.filter((outcome) => outcome === "incorrect").length,
      measured[field].wrong,
    );
    assert.equal(
      outcomes.filter((outcome) => outcome === "abstained").length,
      measured[field].leftEmpty,
    );
  }
});

test("matches evaluator equality for task and use case labels", () => {
  const pair = {
    id: "syn-order-independent-labels",
    plain: entry(
      "syn-order-independent-labels",
      "Draft release notes. Check deployment status. Use when preparing a release. Use when reviewing a deployment.",
    ),
    numbered: entry(
      "syn-order-independent-labels",
      "1. Draft release notes. 2. Check deployment status. Use when preparing a release. Use when reviewing a deployment.",
    ),
    category: "writing-and-content",
    tasks: [
      { verb: "check", object: "deployment status" },
      { object: "release notes", verb: "draft" },
    ],
    useCases: ["reviewing a deployment", "preparing a release"],
  };

  const report = measureListMarkerAccuracy([pair]);
  assert.equal(report.fields.tasks.correct, 1);
  assert.equal(report.fields.useCases.correct, 1);
});

test("checks only the stated fields on each side", () => {
  const id = "syn-one-sided-stated-category";
  const pair = {
    id,
    plain: entry(id, "Write documentation.", {
      category: { value: "writing-and-content", origin: "stated" },
    }),
    numbered: entry(id, "15. Write documentation."),
    category: "writing-and-content",
    tasks: [{ verb: "write", object: "documentation" }],
    useCases: [],
  };

  const report = measureListMarkerAccuracy([pair]);
  assert.deepEqual(report.controls.statedFieldsPreserved, [id]);
  assert.deepEqual(report.controls.statedFieldsChanged, []);
});
