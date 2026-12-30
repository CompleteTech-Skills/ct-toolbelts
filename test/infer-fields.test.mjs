import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:example",
  name: "PDF converter",
  description:
    "Converts a PDF to text. Use this skill when extracting searchable text.",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("infers category, task and use case from fixed rules", () => {
  assert.deepEqual(inferFields(entry()), {
    ...entry(),
    category: marked("documents-and-files", "worked-out"),
    tasks: marked([{ verb: "convert", object: "a PDF to text" }], "worked-out"),
    useCases: marked(["extracting searchable text"], "worked-out"),
  });
});

test("keeps stated fields and does not mutate the input", () => {
  const input = entry({
    category: marked("security"),
    tasks: marked([{ verb: "write", object: "a report" }]),
    useCases: marked(["a stated use case"]),
  });
  const before = structuredClone(input);
  assert.deepEqual(inferFields(input), input);
  assert.deepEqual(input, before);
});

test("replaces worked-out values and applying inference twice is idempotent", () => {
  const input = entry({
    category: marked("security", "worked-out"),
    tasks: marked([{ verb: "write", object: "old result" }], "worked-out"),
    useCases: marked(["old result"], "worked-out"),
  });
  const once = inferFields(input);
  assert.deepEqual(inferFields(once), once);
  assert.deepEqual(input.category.value, "security");
});

test("uses other when category evidence is tied or unclear", () => {
  for (const value of [
    entry({ name: "security testing", description: undefined }),
    entry({ name: "Helpful skill", description: undefined }),
    entry({
      name: "thermostat",
      description: undefined,
      sourceCategories: ["other"],
    }),
    entry({ name: "thermostat", description: "Controls a room's thermostat." }),
  ]) {
    assert.deepEqual(
      inferFields(value).category,
      marked("other", "worked-out"),
    );
  }
});

test("recognizes verb forms, limits tasks, and skips unknown or overlong objects", () => {
  const result = inferFields(
    entry({
      name: "item",
      description:
        "Converting an image to PNG; when ready. Unknown a thing. Scans dependency versions for known security vulnerabilities in installed packages. Checks output. Drafts a summary. Builds a report. Writes a file. Searches the web.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "an image to PNG" },
        { verb: "check", object: "output" },
        { verb: "draft", object: "a summary" },
        { verb: "build", object: "a report" },
        { verb: "write", object: "a file" },
      ],
      "worked-out",
    ),
  );
});

test("does not infer inherited verb names and keeps inferred entries valid", () => {
  const result = inferFields(
    entry({ name: "item", description: "Constructor for API clients." }),
  );
  assert.equal(result.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("skips task objects over the index entry character limit", () => {
  for (const length of [120, 121]) {
    const result = inferFields(
      entry({ name: "item", description: `Checks ${"x".repeat(length)}.` }),
    );
    assert.equal(result.tasks?.value.length ?? 0, length === 120 ? 1 : 0);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("ignores negated use case phrases", () => {
  const result = inferFields(
    entry({
      description:
        "Do not use when offline. Use this when reviewing a PDF. Do not use this skill when editing code.",
    }),
  );
  assert.deepEqual(result.useCases, marked(["reviewing a PDF"], "worked-out"));
});

test("ignores modal, cannot and can't negations in use case phrases", () => {
  const result = inferFields(
    entry({
      description:
        "You should not use this skill when handling confidential documents. You must not use when offline. You cannot use when remote. You can't use when untrusted. You can’t use when restricted. You may use when reviewing a PDF.",
    }),
  );
  assert.deepEqual(result.useCases, marked(["reviewing a PDF"], "worked-out"));
});

test("ignores contracted modal and does not negations in use case phrases", () => {
  const result = inferFields(
    entry({
      description:
        "You shouldn't use when handling confidential documents. You mustn't use when offline. You won’t use when remote. You wouldn't use when untrusted. You couldn’t use when restricted. You shan't use when unavailable. You does not use when private. You doesn't use when sensitive. You may use when reviewing a PDF.",
    }),
  );
  assert.deepEqual(result.useCases, marked(["reviewing a PDF"], "worked-out"));
});

test("measureInference counts correct, wrong, left empty and unlabelled for each field", () => {
  const examples = [
    {
      entry: entry(),
      category: "documents-and-files",
      tasks: [{ verb: "convert", object: "a PDF to text" }],
      useCases: ["extracting searchable text"],
    },
    {
      entry: entry(),
      category: "security",
      tasks: [{ verb: "write", object: "a report" }],
      useCases: ["a different case"],
    },
    {
      entry: entry({ name: "vague", description: undefined }),
      category: "security",
      tasks: [{ verb: "write", object: "a report" }],
      useCases: ["some case"],
    },
    { entry: entry() },
  ];
  const expected = { correct: 1, wrong: 1, leftEmpty: 1, unlabelled: 1 };
  assert.deepEqual(measureInference(examples), {
    category: { ...expected, wrong: 2, leftEmpty: 0 },
    tasks: expected,
    useCases: { correct: 1, wrong: 1, leftEmpty: 1, unlabelled: 1 },
  });
});

test("measureInference ignores list order when comparing exact values", () => {
  const examples = [
    {
      entry: entry({
        name: "item",
        description: "Converts a PDF to text. Scans dependencies.",
      }),
      tasks: [
        { verb: "scan", object: "dependencies" },
        { verb: "convert", object: "a PDF to text" },
      ],
    },
  ];
  assert.equal(measureInference(examples).tasks.correct, 1);
});

test("measureInference ignores task property insertion order", () => {
  const examples = [
    {
      entry: entry({ name: "item", description: "Checks output." }),
      tasks: [{ object: "output", verb: "check" }],
    },
  ];
  assert.equal(measureInference(examples).tasks.correct, 1);
  assert.equal(measureInference(examples).tasks.wrong, 0);
});
