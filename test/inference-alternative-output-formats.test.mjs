import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import {
  inferFields,
  measureInference,
  sameValue,
} from "../packages/core/src/infer-fields.ts";

const task = (verb, object) => ({ verb, object });
const stated = (value) => ({ value, origin: "stated" });
const workedOut = (value) => ({ value, origin: "worked-out" });

function makeEntry({
  id,
  name,
  description,
  category,
  tasks,
  useCases,
  sourceTags,
}) {
  return checkIndexEntry({
    id,
    name,
    ...(description === undefined ? {} : { description }),
    kind: stated("tool"),
    ...(category ? { category } : {}),
    ...(tasks ? { tasks } : {}),
    ...(useCases ? { useCases } : {}),
    ...(sourceTags ? { sourceTags } : {}),
    sources: stated(["synthetic-fixture"]),
    private: false,
    mayBeSaved: true,
  });
}

/**
 * Small, explicitly labelled offline fixture set. None of these entries are
 * real listings, and counts computed here do not claim real listing accuracy.
 */
function buildFixtures() {
  return [
    // Group 1: multiple possible outputs from one input.
    {
      id: "out-table-json-or-csv",
      pairGroup: "table-json-csv",
      role: "alternative-outputs",
      entry: makeEntry({
        id: "out-table-json-or-csv",
        name: "table-exporter",
        description: "Convert a table into either JSON or CSV.",
      }),
      expectedTasks: [task("convert", "a table into either JSON or CSV")],
      wrongDirections: [task("convert", "either JSON or CSV into a table")],
      unsupportedCombinations: [
        task("convert", "a table into JSON and CSV"),
        task("convert", "JSON into CSV"),
      ],
      category: "other",
    },
    {
      id: "out-doc-md-or-html",
      pairGroup: "doc-md-html",
      role: "alternative-outputs",
      entry: makeEntry({
        id: "out-doc-md-or-html",
        name: "doc-converter",
        description: "Convert a document to Markdown or HTML.",
      }),
      expectedTasks: [task("convert", "a document to Markdown or HTML")],
      wrongDirections: [task("convert", "Markdown or HTML to a document")],
      unsupportedCombinations: [
        task("convert", "a document to Markdown and HTML"),
        task("convert", "Markdown to HTML"),
      ],
      category: "documents-and-files",
    },
    {
      id: "out-table-long-abstain",
      pairGroup: "table-json-csv",
      role: "alternative-outputs",
      entry: makeEntry({
        id: "out-table-long-abstain",
        name: "table-exporter",
        description:
          "Convert a normalized database export table into either structured JSON or comma-separated CSV.",
      }),
      expectedTasks: undefined,
      wrongDirections: [task("convert", "either JSON or CSV into a table")],
      unsupportedCombinations: [task("convert", "JSON into CSV")],
      category: "other",
    },

    // Group 2: alternatives are inputs instead of outputs.
    {
      id: "in-json-or-csv-to-table",
      pairGroup: "table-json-csv",
      role: "alternative-inputs",
      entry: makeEntry({
        id: "in-json-or-csv-to-table",
        name: "table-importer",
        description: "Convert either JSON or CSV into a table.",
      }),
      expectedTasks: [task("convert", "either JSON or CSV into a table")],
      wrongDirections: [task("convert", "a table into either JSON or CSV")],
      unsupportedCombinations: [task("convert", "JSON into CSV")],
      category: "other",
    },
    {
      id: "in-md-or-html-to-doc",
      pairGroup: "doc-md-html",
      role: "alternative-inputs",
      entry: makeEntry({
        id: "in-md-or-html-to-doc",
        name: "doc-converter",
        description: "Convert Markdown or HTML to a document.",
      }),
      expectedTasks: [task("convert", "Markdown or HTML to a document")],
      wrongDirections: [task("convert", "a document to Markdown or HTML")],
      unsupportedCombinations: [task("convert", "Markdown to HTML")],
      category: "documents-and-files",
    },
    {
      id: "in-json-or-csv-name-fallback",
      pairGroup: "table-json-csv",
      role: "alternative-inputs",
      entry: makeEntry({
        id: "in-json-or-csv-name-fallback",
        name: "convert-json-to-table",
        description: "Accepts either JSON or CSV for a table.",
      }),
      expectedTasks: [task("convert", "either JSON or CSV into a table")],
      wrongDirections: [task("convert", "a table into either JSON or CSV")],
      unsupportedCombinations: [task("convert", "json to table")],
      category: "other",
    },

    // Group 3: second format appears only in an example.
    {
      id: "ex-table-json-paren-csv",
      pairGroup: "table-json-csv",
      role: "example-only-second-format",
      entry: makeEntry({
        id: "ex-table-json-paren-csv",
        name: "table-json",
        description: "Convert a table into JSON (for example, CSV).",
      }),
      expectedTasks: [task("convert", "a table into JSON")],
      wrongDirections: [task("convert", "JSON into a table")],
      unsupportedCombinations: [
        task("convert", "a table into either JSON or CSV"),
        task("convert", "a table into CSV"),
      ],
      category: "other",
    },
    {
      id: "ex-table-json-for-example-sentence",
      pairGroup: "table-json-csv",
      role: "example-only-second-format",
      entry: makeEntry({
        id: "ex-table-json-for-example-sentence",
        name: "table-json",
        description:
          "Convert a table into JSON. For example, convert a table to CSV.",
      }),
      expectedTasks: [task("convert", "a table into JSON")],
      wrongDirections: [task("convert", "JSON into a table")],
      unsupportedCombinations: [
        task("convert", "a table to CSV"),
        task("convert", "a table into either JSON or CSV"),
      ],
      category: "other",
    },
    {
      id: "ex-doc-md-such-as-html",
      pairGroup: "doc-md-html",
      role: "example-only-second-format",
      entry: makeEntry({
        id: "ex-doc-md-such-as-html",
        name: "doc-md",
        description: "Convert a document to Markdown, such as HTML.",
      }),
      expectedTasks: [task("convert", "a document to Markdown")],
      wrongDirections: [task("convert", "Markdown to a document")],
      unsupportedCombinations: [
        task("convert", "a document to HTML"),
        task("convert", "a document to Markdown or HTML"),
      ],
      category: "documents-and-files",
    },
    {
      id: "ex-table-json-verb-led-example",
      pairGroup: "table-json-csv",
      role: "example-only-second-format",
      entry: makeEntry({
        id: "ex-table-json-verb-led-example",
        name: "table-json",
        description:
          "Convert a table into JSON. Convert CSV into JSON in the example above.",
      }),
      expectedTasks: [task("convert", "a table into JSON")],
      wrongDirections: [task("convert", "JSON into a table")],
      unsupportedCombinations: [
        task("convert", "CSV into JSON in the example above"),
        task("convert", "CSV into JSON"),
      ],
      category: "other",
    },

    // Group 4: source already supplied a narrower task.
    {
      id: "stated-table-json-only",
      pairGroup: "table-json-csv",
      role: "stated-narrower-task",
      entry: makeEntry({
        id: "stated-table-json-only",
        name: "table-exporter",
        description: "Convert a table into either JSON or CSV.",
        tasks: stated([task("convert", "a table into JSON")]),
      }),
      expectedTasks: [task("convert", "a table into JSON")],
      wrongDirections: [task("convert", "JSON into a table")],
      unsupportedCombinations: [
        task("convert", "a table into either JSON or CSV"),
      ],
      category: "other",
    },
    {
      id: "stated-doc-md-only",
      pairGroup: "doc-md-html",
      role: "stated-narrower-task",
      entry: makeEntry({
        id: "stated-doc-md-only",
        name: "doc-converter",
        description:
          "Convert a document to Markdown or HTML. Use when migrating notes.",
        category: stated("software-development"),
        tasks: stated([task("convert", "a document to Markdown")]),
        useCases: stated(["when migrating legacy docs"]),
      }),
      expectedTasks: [task("convert", "a document to Markdown")],
      wrongDirections: [task("convert", "Markdown to a document")],
      unsupportedCombinations: [
        task("convert", "a document to Markdown or HTML"),
      ],
      category: "documents-and-files",
      useCases: ["migrating notes"],
    },
  ];
}

function sameTask(left, right) {
  return (
    left.verb === right.verb &&
    left.object.toLowerCase() === right.object.toLowerCase()
  );
}

/**
 * Classifies task inference output into mutually exclusive diagnostic buckets
 * so conservative abstentions are never conflated with wrong directions or
 * unsupported combinations.
 */
function classifyTaskOutcome(fixture, predictedTasks) {
  if (predictedTasks === undefined || predictedTasks.length === 0) {
    return "abstention";
  }
  if (
    fixture.expectedTasks !== undefined &&
    sameValue(predictedTasks, fixture.expectedTasks)
  ) {
    return "correct";
  }
  if (
    predictedTasks.some((item) =>
      fixture.wrongDirections.some((reversed) => sameTask(item, reversed)),
    )
  ) {
    return "wrong-direction";
  }
  if (
    predictedTasks.some((item) =>
      fixture.unsupportedCombinations.some((combo) => sameTask(item, combo)),
    )
  ) {
    return "unsupported-combination";
  }
  return "other-wrong";
}

function tallyOutcomes(outcomes) {
  const counts = {
    correct: 0,
    "wrong-direction": 0,
    "unsupported-combination": 0,
    abstention: 0,
    "other-wrong": 0,
  };
  for (const outcome of outcomes) counts[outcome] += 1;
  return counts;
}

test("fixture set is synthetic, schema-valid, and pairs all four roles", () => {
  const fixtures = buildFixtures();
  const ids = new Set(fixtures.map((item) => item.id));
  assert.equal(ids.size, fixtures.length);

  for (const pairGroup of ["table-json-csv", "doc-md-html"]) {
    const roles = new Set(
      fixtures
        .filter((item) => item.pairGroup === pairGroup)
        .map((item) => item.role),
    );
    assert.deepEqual(
      [...roles].sort(),
      [
        "alternative-inputs",
        "alternative-outputs",
        "example-only-second-format",
        "stated-narrower-task",
      ],
      `pair group ${pairGroup} must cover every required role`,
    );
  }
});

test("inferFields preserves stated values intact and marks guessed fields as worked-out", () => {
  const fixtures = buildFixtures();
  const snapshot = structuredClone(fixtures);

  for (const fixture of fixtures) {
    const result = inferFields(fixture.entry);

    for (const field of ["category", "tasks", "useCases"]) {
      const inputField = fixture.entry[field];
      const outputField = result[field];
      if (inputField?.origin === "stated") {
        assert.deepEqual(outputField, inputField);
        assert.equal(outputField?.origin, "stated");
      } else if (outputField !== undefined) {
        assert.equal(outputField.origin, "worked-out");
      }
    }
  }

  // Replacing stale worked-out values must keep provenance marked worked-out.
  const staleEntry = makeEntry({
    id: "stale-worked-out",
    name: "doc-converter",
    description:
      "Convert a document to Markdown or HTML. Use when migrating notes.",
    category: workedOut("software-development"),
    tasks: workedOut([task("convert", "a document to CSV")]),
    useCases: workedOut(["stale guess"]),
  });
  const recomputed = inferFields(staleEntry);
  assert.deepEqual(recomputed.category, workedOut("documents-and-files"));
  assert.deepEqual(
    recomputed.tasks,
    workedOut([task("convert", "a document to Markdown or HTML")]),
  );
  assert.deepEqual(recomputed.useCases, workedOut(["migrating notes"]));

  assert.deepEqual(fixtures, snapshot, "fixtures must not be mutated");
});

test("records wrong directions, unsupported combinations, and abstentions separately from inferFields", () => {
  const fixtures = buildFixtures();
  const details = fixtures.map((fixture) => {
    const inferred = inferFields(fixture.entry);
    const outcome = classifyTaskOutcome(fixture, inferred.tasks?.value);
    return {
      id: fixture.id,
      role: fixture.role,
      outcome,
      tasks: inferred.tasks,
    };
  });
  const counts = tallyOutcomes(details.map((item) => item.outcome));

  assert.deepEqual(counts, {
    correct: 9,
    "wrong-direction": 0,
    "unsupported-combination": 2,
    abstention: 1,
    "other-wrong": 0,
  });

  // Conservative omission on the overlong alternative-output description.
  assert.equal(
    details.find((item) => item.id === "out-table-long-abstain")?.outcome,
    "abstention",
  );
  assert.equal(
    details.find((item) => item.id === "out-table-long-abstain")?.tasks,
    undefined,
  );

  // Name fallback on the alternative-input listing drops CSV and invents the narrower task.
  assert.equal(
    details.find((item) => item.id === "in-json-or-csv-name-fallback")?.outcome,
    "unsupported-combination",
  );

  // Verb-led second sentence describing an example leaks an unsupported combination.
  assert.equal(
    details.find((item) => item.id === "ex-table-json-verb-led-example")
      ?.outcome,
    "unsupported-combination",
  );

  // Stated narrower tasks survive verbatim without absorbing the alternative format.
  for (const id of ["stated-table-json-only", "stated-doc-md-only"]) {
    const item = details.find((entry) => entry.id === id);
    assert.equal(item?.outcome, "correct");
    assert.equal(item?.tasks?.origin, "stated");
  }
});

test("measureInference evaluates the labelled fixture set offline without claiming real accuracy", () => {
  const fixtures = buildFixtures();
  const labelled = fixtures.map((fixture) => ({
    entry: fixture.entry,
    category: fixture.category,
    ...(fixture.expectedTasks ? { tasks: fixture.expectedTasks } : {}),
    ...(fixture.useCases ? { useCases: fixture.useCases } : {}),
  }));

  const accuracy = measureInference(labelled);

  // measureInference strips stated fields before calling inferFields, so the two
  // stated-narrower-task entries are scored on what rules alone produce from the
  // broader description (making them count as wrong on tasks).
  assert.deepEqual(accuracy, {
    category: { correct: 12, wrong: 0, leftEmpty: 0, unlabelled: 0 },
    tasks: { correct: 7, wrong: 4, leftEmpty: 0, unlabelled: 1 },
    useCases: { correct: 1, wrong: 0, leftEmpty: 0, unlabelled: 11 },
  });
});

test("outcome classifier distinguishes abstention, wrong direction, and unsupported combination", () => {
  const fixture = buildFixtures().find(
    (item) => item.id === "out-table-json-or-csv",
  );
  assert.ok(fixture);

  assert.equal(
    classifyTaskOutcome(fixture, [
      task("convert", "a table into either JSON or CSV"),
    ]),
    "correct",
  );
  assert.equal(
    classifyTaskOutcome(fixture, [
      task("convert", "either JSON or CSV into a table"),
    ]),
    "wrong-direction",
  );
  assert.equal(
    classifyTaskOutcome(fixture, [task("convert", "JSON into CSV")]),
    "unsupported-combination",
  );
  assert.equal(classifyTaskOutcome(fixture, undefined), "abstention");
  assert.equal(classifyTaskOutcome(fixture, []), "abstention");
  assert.equal(
    classifyTaskOutcome(fixture, [task("summarize", "a table")]),
    "other-wrong",
  );
});
