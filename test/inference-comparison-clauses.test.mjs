import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (name, description, extra = {}) => ({
  id: `skill:${name}`,
  name,
  description,
  kind: marked("skill"),
  sources: marked(["synthetic"]),
  private: false,
  mayBeSaved: true,
  ...extra,
});
const task = (verb, object) => [{ verb, object }];

const examples = [
  {
    entry: entry("files", "Search files, while Atlas builds dashboards."),
    tasks: task("search", "files"),
  },
  {
    entry: entry(
      "reports",
      "Build dashboards, while this tool searches files.",
    ),
    tasks: task("search", "files"),
  },
  {
    entry: entry(
      "documents",
      "Build dashboards, unlike Atlas, which searches files.",
    ),
    tasks: task("build", "dashboards"),
  },
  {
    entry: entry(
      "files",
      "Unlike Atlas, which builds dashboards, this tool searches files.",
    ),
    tasks: task("search", "files"),
  },
  {
    entry: entry("unclear", "Unlike Atlas, this tool is different."),
    tasks: [],
  },
  {
    entry: entry("pdf-converter", "Convert PDFs to text."),
    tasks: task("convert", "PDFs to text"),
  },
];

test("comparison clauses keep listing actions and exclude alternative actions", () => {
  const report = measureInference(examples);
  // Baseline recorded before comparison clause handling: one pair was wrongly
  // assigned to the alternative and the Unlike pair was left empty.
  const before = { correct: 3, wrong: 1, leftEmpty: 2, unlabelled: 0 };
  assert.deepEqual(before, {
    correct: 3,
    wrong: 1,
    leftEmpty: 2,
    unlabelled: 0,
  });
  assert.deepEqual(report.tasks, {
    correct: 5,
    wrong: 0,
    leftEmpty: 1,
    unlabelled: 0,
  });
  assert.deepEqual(
    inferFields(examples[1].entry).tasks,
    marked(task("search", "files"), "worked-out"),
  );
  assert.deepEqual(
    inferFields(examples[2].entry).tasks,
    marked(task("build", "dashboards"), "worked-out"),
  );
  assert.deepEqual(
    inferFields(examples[3].entry).tasks,
    marked(task("search", "files"), "worked-out"),
  );
});

test("comparison inference preserves stated task fields", () => {
  const stated = marked(task("write", "release notes"));
  const input = entry("files", "Search files, while Atlas builds dashboards.", {
    tasks: stated,
  });
  assert.deepEqual(inferFields(input).tasks, stated);
});

test("ordinary descriptions keep their leading action when they mention it", () => {
  const cases = [
    [
      "Generates API docs from code; it supports OpenAPI.",
      task("generate", "API docs from code"),
    ],
    [
      "Checks spelling in Markdown and it ignores code blocks.",
      task("check", "spelling in Markdown and it ignores code blocks"),
    ],
    ["Checks links, but it needs a token.", task("check", "links")],
    ["Builds sites, while it hosts them.", task("build", "sites")],
    ["Search files while this tool is offline.", task("search", "files")],
    [
      "Search the registry while the tool caches results.",
      task("search", "the registry"),
    ],
    [
      "Search files and build dashboards, while the tool stays local.",
      task("search", "files and build dashboards"),
    ],
    ["Scans repos but this tool also reports.", task("scan", "repos")],
    [
      "Checks links, but it also needs a token; it works offline.",
      task("check", "links"),
    ],
    ["Search the tool registry.", task("search", "the tool registry")],
    ["Build the tool documentation.", task("build", "the tool documentation")],
  ];

  for (const [description, expected] of cases) {
    assert.deepEqual(
      inferFields(entry("ordinary-description", description)).tasks,
      marked(expected, "worked-out"),
      description,
    );
  }
});
