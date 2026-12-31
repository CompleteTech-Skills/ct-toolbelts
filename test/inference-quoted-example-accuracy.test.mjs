import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { measureInferenceExampleEffects } from "../packages/core/src/inference-example-effects.ts";

const makeEntry = (id, overrides = {}) => ({
  id,
  name: "note helper",
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic-example-fixture"], origin: "stated" },
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const syntheticPairs = [
  {
    exampleKind: "quoted-filename",
    baseline: makeEntry("syn-cat-quoted-file", {
      description: "Write prose copy.",
    }),
    withExample: makeEntry("syn-cat-quoted-file", {
      description:
        'Write prose copy from "report.pdf", "notes.markdown", "files", "folder", and "documents".',
    }),
    category: "writing-and-content",
  },
  {
    exampleKind: "sample-command",
    baseline: makeEntry("syn-task-extra-cmd", {
      description: "Draft release notes.",
    }),
    withExample: makeEntry("syn-task-extra-cmd", {
      description: 'Draft release notes. Analyze "metrics.csv" data.',
    }),
    tasks: [{ verb: "draft", object: "release notes" }],
  },
  {
    exampleKind: "cross-category-phrase",
    baseline: makeEntry("syn-task-prefix-empty", {
      description: "Summarize reports.",
    }),
    withExample: makeEntry("syn-task-prefix-empty", {
      description: "Example: summarize reports.",
    }),
    tasks: [{ verb: "summarize", object: "reports" }],
  },
  {
    exampleKind: "cross-category-phrase",
    baseline: makeEntry("syn-usecase-extra", {
      description: "Use when writing release notes.",
    }),
    withExample: makeEntry("syn-usecase-extra", {
      description:
        "Use when writing release notes. For example, use when auditing csv files.",
    }),
    useCases: ["writing release notes"],
  },
  {
    exampleKind: "cross-category-phrase",
    baseline: makeEntry("syn-usecase-empty", {
      description: "Use when preparing weekly summaries.",
    }),
    withExample: makeEntry("syn-usecase-empty", {
      description: "Do not use when preparing weekly summaries.",
    }),
    useCases: ["preparing weekly summaries"],
  },
  {
    exampleKind: "cross-category-phrase",
    baseline: makeEntry("syn-usecase-improve", {
      description: "Prepares weekly summaries.",
    }),
    withExample: makeEntry("syn-usecase-improve", {
      description:
        "Prepares weekly summaries. Use when preparing weekly summaries.",
    }),
    useCases: ["preparing weekly summaries"],
  },
  {
    exampleKind: "quoted-filename",
    baseline: makeEntry("syn-cat-improve", {
      description: "Helpful assistant.",
    }),
    withExample: makeEntry("syn-cat-improve", {
      description: 'Helpful assistant for "report.pdf" and "archive.markdown".',
    }),
    category: "documents-and-files",
  },
];

function reversePair(pair) {
  return {
    ...pair,
    baseline: pair.withExample,
    withExample: pair.baseline,
  };
}

test("synthetic pairs demonstrate category, task, and use-case distractions and improvements", () => {
  const report = measureInferenceExampleEffects(syntheticPairs);

  assert.equal(report.pairedEntries, syntheticPairs.length);
  assert.equal(report.validationBasis, "synthetic-or-supplied-pairs-only");
  assert.equal(report.realAccuracyClaimed, false);

  assert.deepEqual(report.fields.category.becameWrong, ["syn-cat-quoted-file"]);
  assert.deepEqual(report.fields.category.becameEmpty, []);
  assert.deepEqual(report.fields.category.improved, ["syn-cat-improve"]);
  assert.equal(report.fields.category.labelled, 2);
  assert.equal(report.fields.category.missingReference, 5);
  assert.equal(report.fields.category.baseline.accuracy, 0.5);
  assert.equal(report.fields.category.withExample.accuracy, 0.5);
  assert.equal(report.fields.category.accuracyDelta, 0);

  assert.deepEqual(report.fields.tasks.becameWrong, ["syn-task-extra-cmd"]);
  assert.deepEqual(report.fields.tasks.becameEmpty, ["syn-task-prefix-empty"]);
  assert.deepEqual(report.fields.tasks.improved, []);
  assert.equal(report.fields.tasks.labelled, 2);
  assert.equal(report.fields.tasks.missingReference, 5);
  assert.equal(report.fields.tasks.baseline.accuracy, 1);
  assert.equal(report.fields.tasks.withExample.accuracy, 0);
  assert.equal(report.fields.tasks.accuracyDelta, -1);

  assert.deepEqual(report.fields.useCases.becameWrong, ["syn-usecase-extra"]);
  assert.deepEqual(report.fields.useCases.becameEmpty, ["syn-usecase-empty"]);
  assert.deepEqual(report.fields.useCases.improved, ["syn-usecase-improve"]);
  assert.equal(report.fields.useCases.labelled, 3);
  assert.equal(report.fields.useCases.missingReference, 4);
  assert.equal(report.fields.useCases.baseline.correct, 2);
  assert.equal(report.fields.useCases.withExample.correct, 1);
  assert.ok(
    Math.abs(report.fields.useCases.accuracyDelta - (1 / 3 - 2 / 3)) < 1e-12,
  );
});

test("counts match existing measureInference results for baseline and withExample", () => {
  const report = measureInferenceExampleEffects(syntheticPairs);
  const baselineMeasured = measureInference(
    syntheticPairs.map((pair) => ({
      entry: pair.baseline,
      category: pair.category,
      tasks: pair.tasks,
      useCases: pair.useCases,
    })),
  );
  const withExampleMeasured = measureInference(
    syntheticPairs.map((pair) => ({
      entry: pair.withExample,
      category: pair.category,
      tasks: pair.tasks,
      useCases: pair.useCases,
    })),
  );

  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(
      report.fields[field].baseline.correct,
      baselineMeasured[field].correct,
    );
    assert.equal(
      report.fields[field].baseline.wrong,
      baselineMeasured[field].wrong,
    );
    assert.equal(
      report.fields[field].baseline.empty,
      baselineMeasured[field].leftEmpty,
    );
    assert.equal(
      report.fields[field].withExample.correct,
      withExampleMeasured[field].correct,
    );
    assert.equal(
      report.fields[field].withExample.wrong,
      withExampleMeasured[field].wrong,
    );
    assert.equal(
      report.fields[field].withExample.empty,
      withExampleMeasured[field].leftEmpty,
    );
    assert.equal(
      report.fields[field].missingReference,
      baselineMeasured[field].unlabelled,
    );
  }
});

test("reversing baseline and withExample reverses transitions and negates deltas", () => {
  const forward = measureInferenceExampleEffects(syntheticPairs);
  const reversed = measureInferenceExampleEffects(
    syntheticPairs.map(reversePair),
  );

  for (const field of ["category", "tasks", "useCases"]) {
    const f = forward.fields[field];
    const r = reversed.fields[field];
    assert.deepEqual(
      r.transitions.wrongToCorrect,
      f.transitions.correctToWrong,
    );
    assert.deepEqual(
      r.transitions.correctToWrong,
      f.transitions.wrongToCorrect,
    );
    assert.deepEqual(
      r.transitions.emptyToCorrect,
      f.transitions.correctToEmpty,
    );
    assert.deepEqual(
      r.transitions.correctToEmpty,
      f.transitions.emptyToCorrect,
    );
    assert.deepEqual(r.transitions.wrongToEmpty, f.transitions.emptyToWrong);
    assert.deepEqual(r.transitions.emptyToWrong, f.transitions.wrongToEmpty);
    assert.deepEqual(r.unchanged, f.unchanged);
    assert.ok(Math.abs(r.accuracyDelta + f.accuracyDelta) < 1e-12);
  }
});

test("unchanged outputs report zero delta and empty regressions or improvements", () => {
  const pair = {
    exampleKind: "quoted-filename",
    baseline: makeEntry("syn-unchanged", {
      description: "Write prose copy. Use when writing notes.",
    }),
    withExample: makeEntry("syn-unchanged", {
      description:
        'Write prose copy. For example, "draft". Use when writing notes.',
    }),
    category: "writing-and-content",
    tasks: [{ verb: "write", object: "prose copy" }],
    useCases: ["writing notes"],
  };

  const report = measureInferenceExampleEffects([pair]);
  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(report.fields[field].accuracyDelta, 0);
    assert.deepEqual(report.fields[field].becameWrong, []);
    assert.deepEqual(report.fields[field].becameEmpty, []);
    assert.deepEqual(report.fields[field].improved, []);
    assert.deepEqual(report.fields[field].unchanged, ["syn-unchanged"]);
  }
});

test("absent labels are excluded from accuracy denominators", () => {
  const report = measureInferenceExampleEffects([
    {
      exampleKind: "other",
      baseline: makeEntry("syn-unlabelled", {
        description: "Write prose copy.",
      }),
      withExample: makeEntry("syn-unlabelled", {
        description: 'Write prose copy from "report.pdf".',
      }),
    },
  ]);

  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(report.fields[field].labelled, 0);
    assert.equal(report.fields[field].missingReference, 1);
    assert.equal(report.fields[field].baseline.accuracy, null);
    assert.equal(report.fields[field].withExample.accuracy, null);
    assert.equal(report.fields[field].accuracyDelta, null);
  }
});

test("stated fields remain intact and are excluded from inference denominators", () => {
  const pair = {
    exampleKind: "quoted-filename",
    baseline: makeEntry("syn-stated", {
      description: "Write prose copy.",
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "prose" }], origin: "stated" },
      useCases: { value: ["writing"], origin: "stated" },
    }),
    withExample: makeEntry("syn-stated", {
      description:
        'Write prose copy from "report.pdf", "notes.markdown", "files", "folder", and "documents".',
      category: { value: "writing-and-content", origin: "stated" },
      tasks: { value: [{ verb: "write", object: "prose" }], origin: "stated" },
      useCases: { value: ["writing"], origin: "stated" },
    }),
    category: "writing-and-content",
    tasks: [{ verb: "write", object: "prose" }],
    useCases: ["writing"],
  };

  const baselineSnapshot = structuredClone(pair.baseline);
  const withExampleSnapshot = structuredClone(pair.withExample);
  const report = measureInferenceExampleEffects([pair]);

  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(report.fields[field].labelled, 0);
    assert.equal(report.fields[field].statedExcluded, 1);
    assert.deepEqual(report.fields[field].statedPreservedIds, ["syn-stated"]);
    assert.equal(report.fields[field].baseline.accuracy, null);
    assert.equal(report.fields[field].withExample.accuracy, null);
  }

  const inferred = inferFields(structuredClone(pair.withExample));
  assert.deepEqual(inferred.category, {
    value: "writing-and-content",
    origin: "stated",
  });
  assert.deepEqual(inferred.tasks, {
    value: [{ verb: "write", object: "prose" }],
    origin: "stated",
  });
  assert.deepEqual(inferred.useCases, {
    value: ["writing"],
    origin: "stated",
  });
  assert.deepEqual(pair.baseline, baselineSnapshot);
  assert.deepEqual(pair.withExample, withExampleSnapshot);
});

test("rejects mismatched, empty, and duplicate paired entry identities", () => {
  assert.throws(
    () =>
      measureInferenceExampleEffects([
        {
          baseline: makeEntry("id-a"),
          withExample: makeEntry("id-b"),
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      measureInferenceExampleEffects([
        {
          baseline: makeEntry("   "),
          withExample: makeEntry("   "),
        },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      measureInferenceExampleEffects([
        {
          baseline: makeEntry("dup-id"),
          withExample: makeEntry("dup-id"),
        },
        {
          baseline: makeEntry("dup-id"),
          withExample: makeEntry("dup-id"),
        },
      ]),
    TypeError,
  );
});

test("reordering pairs preserves aggregate counts and accuracy deltas", () => {
  const forward = measureInferenceExampleEffects(syntheticPairs);
  const shuffled = measureInferenceExampleEffects(
    [...syntheticPairs].reverse(),
  );

  for (const field of ["category", "tasks", "useCases"]) {
    assert.equal(
      shuffled.fields[field].labelled,
      forward.fields[field].labelled,
    );
    assert.equal(
      shuffled.fields[field].missingReference,
      forward.fields[field].missingReference,
    );
    assert.deepEqual(
      shuffled.fields[field].baseline,
      forward.fields[field].baseline,
    );
    assert.deepEqual(
      shuffled.fields[field].withExample,
      forward.fields[field].withExample,
    );
    assert.equal(
      shuffled.fields[field].accuracyDelta,
      forward.fields[field].accuracyDelta,
    );
    assert.deepEqual(
      [...shuffled.fields[field].becameWrong].sort(),
      [...forward.fields[field].becameWrong].sort(),
    );
    assert.deepEqual(
      [...shuffled.fields[field].becameEmpty].sort(),
      [...forward.fields[field].becameEmpty].sort(),
    );
    assert.deepEqual(
      [...shuffled.fields[field].improved].sort(),
      [...forward.fields[field].improved].sort(),
    );
  }
});
