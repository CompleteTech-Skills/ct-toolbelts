import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const makeEntry = (id, name, description, extra = {}) => ({
  id,
  name,
  description,
  kind: marked("skill"),
  sources: marked(["synthetic-release-note-fixture"]),
  private: false,
  mayBeSaved: true,
  ...extra,
});

// Explicitly synthetic paired plain and Markdown fixtures only; not hand-labelled listings.
const pairedFixtures = [
  {
    id: "tasks-before-changelog",
    name: "dataset helper",
    plain:
      "Analyze CSV datasets.\nSummarize survey results.\n\nChangelog:\nv1.2.0:\n- Edit documentation.\n- Check unit tests.",
    markdown:
      "Capabilities:\n- Analyze CSV datasets.\n- Summarize survey results.\n\n## Changelog\n### v1.2.0\n- Edit documentation.\n- Check unit tests.",
    expectedTasks: [
      { verb: "analyze", object: "CSV datasets" },
      { verb: "summarize", object: "survey results" },
    ],
  },
  {
    id: "tasks-under-following-capabilities-heading",
    name: "pdf helper",
    plain:
      "Release Notes:\n- Build faster parser.\n- Check unit tests.\n\nCapabilities:\n- Convert PDFs to text\n- Extract tables from reports",
    markdown:
      "## Release Notes\n### 2.0.0\n- Build faster parser.\n- Check unit tests.\n\n## Capabilities\n- Convert PDFs to text\n- Extract tables from reports",
    expectedTasks: [
      { verb: "convert", object: "PDFs to text" },
      { verb: "extract", object: "tables from reports" },
    ],
  },
  {
    id: "inline-plain-and-bold-markdown-changelog",
    name: "schema helper",
    plain:
      "Compare API schemas. Changelog: Edit documentation. Generate migration notes.",
    markdown:
      "Compare API schemas.\n\n**Changelog**\n- v1.1.0: Edit documentation.\n- Generate migration notes.",
    expectedTasks: [{ verb: "compare", object: "API schemas" }],
  },
  {
    id: "release-notes-generator-preserved",
    name: "notes helper",
    plain: "Generate release notes from git commits. Summarize pull requests.",
    markdown:
      "## Release Notes Generator\nGenerate release notes from git commits.\nSummarize pull requests.",
    expectedTasks: [
      { verb: "generate", object: "release notes from git commits" },
      { verb: "summarize", object: "pull requests" },
    ],
  },
  {
    id: "release-notes-with-colon-purpose-preserved",
    name: "formatter helper",
    plain: "Generate release notes: format git commits into markdown.",
    markdown: "Generate release notes: format git commits into markdown.",
    expectedTasks: [
      {
        verb: "generate",
        object: "release notes: format git commits into markdown",
      },
    ],
  },
  {
    id: "same-level-version-subheadings-stay-excluded",
    name: "audit helper",
    plain:
      "Audit security settings.\n\nVersion History:\nv2.0.0 - Edit README.\nv1.0.0 - Check tests.",
    markdown:
      "Audit security settings.\n\n## Version History\n## v2.0.0\n- Edit README.\n## v1.0.0\n- Check tests.",
    expectedTasks: [{ verb: "audit", object: "security settings" }],
  },
];

test("paired plain and Markdown fixtures report zero false additions and zero lost correct tasks through measureInference", () => {
  const plainExamples = pairedFixtures.map((fixture) => ({
    entry: makeEntry(`${fixture.id}:plain`, fixture.name, fixture.plain),
    tasks: fixture.expectedTasks,
  }));
  const markdownExamples = pairedFixtures.map((fixture) => ({
    entry: makeEntry(`${fixture.id}:markdown`, fixture.name, fixture.markdown),
    tasks: fixture.expectedTasks,
  }));

  const plainStats = measureInference(plainExamples);
  const markdownStats = measureInference(markdownExamples);

  assert.deepEqual(plainStats.tasks, {
    correct: pairedFixtures.length,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
  assert.deepEqual(markdownStats.tasks, {
    correct: pairedFixtures.length,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 0,
  });
});

test("abstains when description contains only release history and name has no task verb", () => {
  const markdownOnly = makeEntry(
    "only-changelog:markdown",
    "generic helper",
    "## Changelog\n### 1.0.0\n- Edit documentation.\n- Check unit tests.",
  );
  const plainOnly = makeEntry(
    "only-changelog:plain",
    "generic helper",
    "Changelog:\nEdit documentation. Check unit tests.",
  );

  for (const input of [markdownOnly, plainOnly]) {
    const result = inferFields(input);
    assert.equal(result.tasks, undefined, input.id);
  }
});

test("keeps tasks before changelog and under an explicit following capabilities heading with CRLF", () => {
  const description = [
    "- Scan container images",
    "",
    "## Changelog",
    "### Unreleased",
    "- Edit documentation.",
    "- Write test fixtures.",
    "",
    "## Capabilities",
    "- Monitor cluster health",
    "",
    "### Additional notes",
    "Ignore trailing release details.",
  ].join("\r\n");

  const result = inferFields(
    makeEntry("crlf-mixed", "cluster helper", description),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "scan", object: "container images" },
        { verb: "monitor", object: "cluster health" },
      ],
      "worked-out",
    ),
  );
});

test("does not exclude release-note generation tools", () => {
  const direct = inferFields(
    makeEntry(
      "tool:release-notes",
      "release-notes",
      "Creates release notes and changelogs for tagged versions.",
    ),
  );
  assert.deepEqual(
    direct.tasks,
    marked(
      [
        {
          verb: "create",
          object: "release notes and changelogs for tagged versions",
        },
      ],
      "worked-out",
    ),
  );
});

test("handles non-version equal-level heading after changelog by exiting history mode", () => {
  const description = [
    "## Changelog",
    "### 1.3.0",
    "- Check unit tests.",
    "- Edit documentation.",
    "",
    "## Overview",
    "Summarize incident logs.",
  ].join("\n");

  const result = inferFields(
    makeEntry("exit-history-overview", "incident helper", description),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "summarize", object: "incident logs" }], "worked-out"),
  );
});

test("preserves stated fields without mutating input and remains idempotent", () => {
  const input = makeEntry(
    "stated-control",
    "dataset helper",
    "## Changelog\n- Edit documentation.\n\n## Capabilities\n- Analyze datasets.",
    {
      category: marked("data-and-analysis"),
      tasks: marked([{ verb: "audit", object: "stated task" }]),
      useCases: marked(["a stated use case"]),
    },
  );
  const snapshot = structuredClone(input);

  const once = inferFields(input);
  const twice = inferFields(once);

  assert.deepEqual(input, snapshot);
  assert.deepEqual(once.category, snapshot.category);
  assert.deepEqual(once.tasks, snapshot.tasks);
  assert.deepEqual(once.useCases, snapshot.useCases);
  assert.deepEqual(twice, once);
});

test("ignores trailing blank lines and nested release history bullets", () => {
  const description = [
    "Build static reports.",
    "",
    "## Recent Changes",
    "- 2026-01-10:",
    "  - Edit documentation.",
    "  - Check integration tests.",
    "",
    "",
  ].join("\n");

  const result = inferFields(
    makeEntry("nested-bullets", "report helper", description),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "build", object: "static reports" }], "worked-out"),
  );
});
