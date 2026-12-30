import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const baseEntry = (name, description) => ({
  id: `skill:${name.toLowerCase().replaceAll(" ", "-")}`,
  name,
  ...(description === undefined ? {} : { description }),
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["synthetic"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

const examples = [
  {
    entry: baseEntry(
      "PDF converter",
      "Converts a PDF to text. Extracts searchable content. Use this skill when preparing a document archive.",
    ),
    category: "documents-and-files",
    tasks: [
      { verb: "extract", object: "searchable content" },
      { verb: "convert", object: "a PDF to text" },
    ],
    useCases: ["preparing a document archive"],
  },
  {
    entry: baseEntry(
      "Cloud test dashboard",
      "Tests server deployments and reports service quality.",
    ),
    category: "other",
    tasks: [{ verb: "write", object: "a test report" }],
    useCases: ["reviewing a deployment"],
  },
  {
    entry: baseEntry(
      "Security scanner",
      "Scans dependencies for known vulnerabilities. Use this skill when auditing a package.",
    ),
    category: "infrastructure",
    tasks: [{ verb: "scan", object: "dependencies for known vulnerabilities" }],
    useCases: ["reviewing a package"],
  },
  {
    entry: baseEntry("Helpful skill"),
    category: "other",
    tasks: [],
    useCases: [],
  },
  {
    entry: baseEntry("File organizer", "Organizes documents into folders."),
    category: "documents-and-files",
  },
  {
    entry: baseEntry("General helper"),
    tasks: [{ verb: "check", object: "a report" }],
    useCases: ["reviewing a report"],
  },
  {
    entry: baseEntry("Data analyzer", "Analyzes a dataset."),
    tasks: [{ verb: "summarize", object: "a dataset" }],
  },
];

const unlabelledCopy = (entry) => {
  const copy = structuredClone(entry);
  delete copy.category;
  delete copy.tasks;
  delete copy.useCases;
  return copy;
};

const counts = () => ({ correct: 0, wrong: 0, leftEmpty: 0, unlabelled: 0 });

function canonical(value) {
  if (Array.isArray(value))
    return value
      .map(canonical)
      .sort((left, right) =>
        JSON.stringify(left).localeCompare(JSON.stringify(right)),
      );
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

function countDirectPredictions(items) {
  const result = {
    category: counts(),
    tasks: counts(),
    useCases: counts(),
  };
  for (const example of items) {
    const prediction = inferFields(unlabelledCopy(example.entry));
    for (const field of ["category", "tasks", "useCases"]) {
      const expected = example[field];
      const actual = prediction[field]?.value;
      if (expected === undefined) result[field].unlabelled++;
      else if (actual === undefined) result[field].leftEmpty++;
      else if (
        JSON.stringify(canonical(actual)) ===
        JSON.stringify(canonical(expected))
      )
        result[field].correct++;
      else result[field].wrong++;
    }
  }
  return result;
}

function addCounts(left, right) {
  return Object.fromEntries(
    Object.keys(left).map((field) => [
      field,
      Object.fromEntries(
        Object.keys(left[field]).map((count) => [
          count,
          left[field][count] + right[field][count],
        ]),
      ),
    ]),
  );
}

test("measureInference evaluates unlabelled predictions independently per field", () => {
  const expected = {
    category: { correct: 4, wrong: 1, leftEmpty: 0, unlabelled: 2 },
    tasks: { correct: 2, wrong: 1, leftEmpty: 3, unlabelled: 1 },
    useCases: { correct: 1, wrong: 1, leftEmpty: 3, unlabelled: 2 },
  };

  assert.deepEqual(measureInference(examples), expected);
  assert.deepEqual(
    measureInference(examples),
    countDirectPredictions(examples),
  );

  const batches = [
    examples.slice(0, 2),
    examples.slice(2, 5),
    examples.slice(5),
  ];
  const recombined = batches.map(measureInference).reduce(addCounts, {
    category: counts(),
    tasks: counts(),
    useCases: counts(),
  });
  assert.deepEqual(recombined, expected);
});

test("reference answers cannot become predictions and repeated evaluation preserves inputs", () => {
  const labelled = examples.map((example) => ({
    ...example,
    entry: {
      ...example.entry,
      category: { value: "security", origin: "stated" },
      tasks: {
        value: [{ verb: "write", object: "a planted answer" }],
        origin: "stated",
      },
      useCases: { value: ["a planted answer"], origin: "stated" },
    },
  }));
  const before = structuredClone(labelled);
  const changedReferences = labelled.map((example) => ({
    ...example,
    category: "security",
    tasks: [{ verb: "write", object: "a planted answer" }],
    useCases: ["a planted answer"],
  }));

  const first = measureInference(labelled);
  const second = measureInference(labelled);
  const changed = measureInference(changedReferences);

  assert.deepEqual(first, second);
  assert.deepEqual(labelled, before);
  assert.deepEqual(first, countDirectPredictions(labelled));
  assert.notDeepEqual(changed, first);
  assert.deepEqual(changed, countDirectPredictions(changedReferences));
});
