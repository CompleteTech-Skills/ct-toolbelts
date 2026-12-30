import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const sample = (id, name, description, expected, sourceTags) => ({
  entry: {
    id: `skill:${id}`,
    name,
    ...(description === undefined ? {} : { description }),
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["synthetic-ablation"], origin: "stated" },
    ...(sourceTags === undefined ? {} : { sourceTags }),
    private: false,
    mayBeSaved: true,
  },
  expected,
});

// A small hand-labelled subset of invented examples from the inference evaluation.
const samples = [
  sample(
    "pdf-text",
    "PDF text converter",
    "Converts a PDF to text. Use this skill when extracting searchable text.",
    {
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
  ),
  sample(
    "image-resize",
    "Image resize tool",
    "Resizes product images for a catalog. Use this skill when preparing web graphics.",
    {
      category: "design-and-media",
      tasks: [{ verb: "resize", object: "product images for a catalog" }],
      useCases: ["preparing web graphics"],
    },
    ["media"],
  ),
  sample(
    "tags-only",
    "A small helper",
    "A compact utility for everyday work.",
    { category: "security" },
    ["security tools"],
  ),
  sample("calendar-name", "Calendar scheduler", undefined, {
    category: "communication",
  }),
  sample(
    "invoice-check",
    "Invoice checker",
    "Checks invoice totals and flags arithmetic errors. Use this skill when reviewing expense reports.",
    {
      category: "business-and-finance",
      tasks: [{ verb: "check", object: "invoice totals" }],
      useCases: ["reviewing expense reports"],
    },
  ),
  sample(
    "negated-use",
    "Payment approval helper",
    "Never use this skill when approving payments.",
    { category: "business-and-finance", useCases: [] },
  ),
  sample(
    "web-app",
    "Web application scaffold",
    "Builds a web app from a short product brief. Use this skill when starting a prototype.",
    {
      category: "software-development",
      tasks: [
        { verb: "build", object: "a web app from a short product brief" },
      ],
      useCases: ["starting a prototype"],
    },
  ),
  sample("insufficient", "Helpful skill", undefined, {}),
];

const variants = [
  ["intact", () => ({})],
  ["without description", () => ({ description: true })],
  ["without source tags", () => ({ sourceTags: true })],
  [
    "without description and source tags",
    () => ({ description: true, sourceTags: true }),
  ],
];

function regressions(baselineRecords, variantRecords) {
  const fields = ["category", "tasks", "useCases"];
  const valueFor = (entry, field) => entry[field]?.value;
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const result = [];
  for (let index = 0; index < samples.length; index++) {
    for (const field of fields) {
      const expected = samples[index].expected[field];
      if (expected === undefined) continue;
      const before = valueFor(baselineRecords[index], field);
      const after = valueFor(variantRecords[index], field);
      if (
        same(before, expected) &&
        after !== undefined &&
        !same(after, expected)
      ) {
        result.push({
          id: samples[index].entry.id,
          field,
          from: "correct",
          to: "wrong",
        });
      }
    }
  }
  return result;
}

test("field ablation measures evidence loss on a synthetic labelled subset", () => {
  const originals = structuredClone(samples);
  const outputs = new Map();
  const counts = {};

  for (const [name, omissions] of variants) {
    const inputs = samples.map(({ entry }) => {
      const copy = structuredClone(entry);
      if (omissions().description) delete copy.description;
      if (omissions().sourceTags) delete copy.sourceTags;
      return copy;
    });
    const inputsBefore = structuredClone(inputs);
    const inferred = inputs.map((entry) => inferFields(entry));
    assert.deepEqual(
      inputs,
      inputsBefore,
      `${name}: inference does not mutate inputs`,
    );
    outputs.set(name, inferred);
    counts[name] = measureInference(
      inputs.map((entry, index) => ({ ...samples[index].expected, entry })),
    );
    assert.deepEqual(
      samples,
      originals,
      `${name}: source records and labels stay unchanged`,
    );
  }

  for (const records of outputs.values()) {
    assert.equal(records.length, samples.length);
  }

  const baseline = outputs.get("intact");
  const changes = Object.fromEntries(
    [...outputs]
      .slice(1)
      .map(([name, records]) => [name, regressions(baseline, records)]),
  );
  const diagnostic = {
    sampleCount: samples.length,
    counts,
    correctToWrong: changes,
  };
  console.log(`inference field ablation ${JSON.stringify(diagnostic)}`);

  assert.equal(
    counts.intact.category.correct +
      counts.intact.category.wrong +
      counts.intact.category.leftEmpty,
    7,
  );
  assert.deepEqual(Object.keys(counts.intact), [
    "category",
    "tasks",
    "useCases",
  ]);

  const stated = {
    ...structuredClone(samples[0].entry),
    category: { value: "security", origin: "stated" },
    tasks: {
      value: [{ verb: "write", object: "a stated report" }],
      origin: "stated",
    },
    useCases: { value: ["a stated synthetic scenario"], origin: "stated" },
  };
  const statedBefore = structuredClone(stated);
  const statedAfter = inferFields(stated);
  assert.deepEqual(stated, statedBefore);
  assert.deepEqual(statedAfter.category, statedBefore.category);
  assert.deepEqual(statedAfter.tasks, statedBefore.tasks);
  assert.deepEqual(statedAfter.useCases, statedBefore.useCases);
  for (const [name, records] of outputs) {
    for (const record of records) {
      for (const field of ["category", "tasks", "useCases"]) {
        if (record[field])
          assert.ok(
            ["stated", "worked-out"].includes(record[field].origin),
            `${name}: ${field} origin`,
          );
      }
    }
  }
});
