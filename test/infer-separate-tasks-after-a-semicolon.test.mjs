import assert from "node:assert/strict";
import test from "node:test";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:synthetic-semicolon",
  name: "item",
  description: "Convert CSV to JSON; Extract headings.",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("extracts independent semicolon-separated tasks in order with worked-out origin", () => {
  const result = inferFields(entry());
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("handles extra whitespace, empty segments, and multiple sentences", () => {
  const result = inferFields(
    entry({
      description:
        "Convert CSV to JSON;;  extract headings ;   check links. Draft summaries; build reports.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
        { verb: "check", object: "links" },
        { verb: "draft", object: "summaries" },
        { verb: "build", object: "reports" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("requires a recognized verb and clear object for each clause", () => {
  const result = inferFields(
    entry({
      description:
        "Convert CSV to JSON; notes; unknown a thing; extract; extract , when ready; check links.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "check", object: "links" },
      ],
      "worked-out",
    ),
  );
});

test("applies existing object limits, deduplicates, and stops at five", () => {
  const result = inferFields(
    entry({
      description: [
        "Convert CSV to JSON",
        "convert csv to json",
        "extract one two three four five six seven eight nine",
        `audit ${"x".repeat(121)}`,
        "extract headings",
        "check links",
        "draft summaries",
        "build reports",
        "write notes",
      ].join("; "),
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
        { verb: "check", object: "links" },
        { verb: "draft", object: "summaries" },
        { verb: "build", object: "reports" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("stays conservative around negation", () => {
  assert.equal(
    inferFields(
      entry({ description: "Do not convert CSV to JSON; extract headings." }),
    ).tasks,
    undefined,
  );
  assert.equal(
    inferFields(
      entry({ description: "Never convert CSV to JSON; extract headings." }),
    ).tasks,
    undefined,
  );
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Convert CSV to JSON; do not extract headings; check links.",
      }),
    ).tasks,
    marked([{ verb: "convert", object: "CSV to JSON" }], "worked-out"),
  );
});

test("stays conservative around comparisons", () => {
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Build dashboards, unlike Atlas, which searches files; extract headings.",
      }),
    ).tasks,
    marked([{ verb: "build", object: "dashboards" }], "worked-out"),
  );
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Build dashboards, while this tool searches files; extract headings.",
      }),
    ).tasks,
    marked([{ verb: "search", object: "files" }], "worked-out"),
  );
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Convert CSV to JSON; compared with Atlas, extract headings.",
      }),
    ).tasks,
    marked([{ verb: "convert", object: "CSV to JSON" }], "worked-out"),
  );
});

test("stays conservative around parenthetical examples and unbalanced parens", () => {
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Convert CSV to JSON (for example, parse; extract headings); check links.",
      }),
    ).tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "check", object: "links" },
      ],
      "worked-out",
    ),
  );
  assert.equal(
    inferFields(
      entry({
        description: "Convert CSV to JSON (e.g. a; extract headings.",
      }),
    ).tasks,
    undefined,
  );
});

test("preserves grouped numbers in semicolon-separated task objects", () => {
  assert.deepEqual(
    inferFields(
      entry({
        description: "Checks 10,000 rows; extracts 1,234,567 records.",
      }),
    ).tasks,
    marked(
      [
        { verb: "check", object: "10,000 rows" },
        { verb: "extract", object: "1,234,567 records" },
      ],
      "worked-out",
    ),
  );
});

test("stays conservative around conditions introduced by use when", () => {
  assert.equal(
    inferFields(
      entry({
        description:
          "Use when scanning package manifests; checking lockfile versions.",
      }),
    ).tasks,
    undefined,
  );
  assert.deepEqual(
    inferFields(
      entry({
        description:
          "Convert CSV to JSON; use when extracting headings; check links.",
      }),
    ).tasks,
    marked([{ verb: "convert", object: "CSV to JSON" }], "worked-out"),
  );
  assert.deepEqual(
    inferFields(
      entry({
        description: "Convert CSV to JSON when ready; extract headings.",
      }),
    ).tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
      ],
      "worked-out",
    ),
  );
});

test("leaves uncertain clauses empty and preserves stated tasks without mutation", () => {
  for (const description of [";", "; extract", "notes; details"]) {
    assert.equal(inferFields(entry({ description })).tasks, undefined);
  }
  const stated = marked([{ verb: "review", object: "existing tasks" }]);
  const source = entry({ tasks: stated });
  const before = structuredClone(source);
  const inferred = inferFields(source);
  assert.deepEqual(inferred.tasks, stated);
  assert.deepEqual(source, before);

  const stale = inferFields(
    entry({
      tasks: marked([{ verb: "write", object: "stale task" }], "worked-out"),
    }),
  );
  assert.deepEqual(
    stale.tasks,
    marked(
      [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
      ],
      "worked-out",
    ),
  );
  assert.deepEqual(inferFields(structuredClone(stale)), stale);
});

test("measureInference evaluates hand-labelled synthetic semicolon cases", () => {
  // Hand-labelled synthetic examples only; these do not measure real listing accuracy.
  const examples = [
    {
      entry: entry({
        id: "skill:pair",
        description: "Convert CSV to JSON; Extract headings.",
      }),
      tasks: [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "extract", object: "headings" },
      ],
    },
    {
      entry: entry({
        id: "skill:grouped",
        description: "Checks 10,000 rows; extracts 1,234,567 records.",
      }),
      tasks: [
        { verb: "check", object: "10,000 rows" },
        { verb: "extract", object: "1,234,567 records" },
      ],
    },
    {
      entry: entry({
        id: "skill:use-when",
        description:
          "Use when scanning package manifests; checking lockfile versions.",
      }),
      tasks: [],
    },
    {
      entry: entry({
        id: "skill:negated",
        description: "Do not convert CSV to JSON; extract headings.",
      }),
      tasks: [],
    },
    {
      entry: entry({
        id: "skill:parenthetical",
        description:
          "Convert CSV to JSON (e.g., parse; extract headings); check links.",
      }),
      tasks: [
        { verb: "convert", object: "CSV to JSON" },
        { verb: "check", object: "links" },
      ],
    },
  ];

  const report = measureInference(examples);
  assert.deepEqual(report.tasks, {
    correct: 3,
    wrong: 0,
    leftEmpty: 2,
    unlabelled: 0,
  });
});

test("local search finds the second semicolon-separated task", () => {
  const enriched = inferFields(
    entry({
      id: "skill:csv-headings",
      name: "data helper",
      description: "Convert CSV to JSON; Extract headings.",
    }),
  );
  const result = searchIndex([enriched], {
    text: "extract headings",
    filters: { task: "extract headings" },
  });
  assert.equal(result.total, 1);
  assert.equal(result.hits[0]?.id, "skill:csv-headings");
  assert.ok(
    result.hits[0]?.matched.some(
      (match) => match.field === "task" && match.word === "headings",
    ),
  );
});
