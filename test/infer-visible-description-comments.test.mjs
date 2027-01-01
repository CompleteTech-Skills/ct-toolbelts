import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:visible-description-comments",
  name: "item",
  kind: marked("skill"),
  sources: marked(["synthetic-fixture"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const pairedFixtures = [
  {
    id: "single-line-comment-before-live-task",
    withComment: "<!-- Draft: audit secrets. --> Check invoices.",
    withoutComment: "Check invoices.",
    expectedTasks: [{ verb: "check", object: "invoices" }],
  },
  {
    id: "multiline-lf-comment-before-live-task",
    withComment:
      "<!--\nDraft: audit secrets.\nWrite release notes.\n-->\nCheck invoices.",
    withoutComment: "Check invoices.",
    expectedTasks: [{ verb: "check", object: "invoices" }],
  },
  {
    id: "multiline-crlf-comment-before-live-task",
    withComment:
      "<!--\r\nDraft: scan repositories.\r\n-->\r\nSummarize totals.",
    withoutComment: "Summarize totals.",
    expectedTasks: [{ verb: "summarize", object: "totals" }],
  },
  {
    id: "single-line-comment-between-words-with-spaces",
    withComment: "Compare <!-- internal note --> monthly reports.",
    withoutComment: "Compare monthly reports.",
    expectedTasks: [{ verb: "compare", object: "monthly reports" }],
  },
  {
    id: "single-line-comment-between-words-without-spaces",
    withComment: "Compare<!-- internal note -->monthly reports.",
    withoutComment: "Compare monthly reports.",
    expectedTasks: [{ verb: "compare", object: "monthly reports" }],
  },
  {
    id: "multiline-comment-between-words",
    withComment: "Extract <!-- line one\nline two --> invoice dates.",
    withoutComment: "Extract invoice dates.",
    expectedTasks: [{ verb: "extract", object: "invoice dates" }],
  },
  {
    id: "commented-out-task-followed-by-live-task",
    withComment:
      "<!-- Analyze old logs. Summarize errors. --> Build release artifacts.",
    withoutComment: "Build release artifacts.",
    expectedTasks: [{ verb: "build", object: "release artifacts" }],
  },
  {
    id: "multiple-comments-and-live-sentences",
    withComment:
      "<!-- draft -->\nCheck report.csv files. <!-- TODO: delete temp files. -->\nSummarize totals.",
    withoutComment: "Check report.csv files.\nSummarize totals.",
    expectedTasks: [
      { verb: "check", object: "report.csv files" },
      { verb: "summarize", object: "totals" },
    ],
  },
  {
    id: "empty-comment-and-internal-dashes",
    withComment: "<!----><!-- a - b -- c -->Convert CSV files.<!-- -->",
    withoutComment: "Convert CSV files.",
    expectedTasks: [{ verb: "convert", object: "CSV files" }],
  },
  {
    id: "comment-only-single-line",
    withComment: "<!-- Draft: audit secrets. -->",
    withoutComment: undefined,
    expectedTasks: undefined,
  },
  {
    id: "comment-only-multiline",
    withComment: "<!--\nDraft: build dashboards.\n-->",
    withoutComment: undefined,
    expectedTasks: undefined,
  },
];

test("paired descriptions with complete HTML comments match visible prose", () => {
  for (const fixture of pairedFixtures) {
    const commentedInput = entry({
      id: `skill:${fixture.id}-commented`,
      description: fixture.withComment,
    });
    const plainInput = entry({
      id: `skill:${fixture.id}-plain`,
      ...(fixture.withoutComment !== undefined
        ? { description: fixture.withoutComment }
        : {}),
    });
    const commentedSnapshot = structuredClone(commentedInput);
    const plainSnapshot = structuredClone(plainInput);

    const commentedResult = inferFields(commentedInput);
    const plainResult = inferFields(plainInput);

    assert.deepEqual(
      commentedResult.tasks,
      plainResult.tasks,
      `mismatch for fixture ${fixture.id}`,
    );
    if (fixture.expectedTasks === undefined) {
      assert.equal(commentedResult.tasks, undefined, fixture.id);
    } else {
      assert.deepEqual(
        commentedResult.tasks,
        marked(fixture.expectedTasks, "worked-out"),
        fixture.id,
      );
    }

    assert.equal(commentedResult.description, fixture.withComment);
    assert.deepEqual(commentedInput, commentedSnapshot);
    assert.deepEqual(plainInput, plainSnapshot);
    assert.doesNotThrow(() => checkIndexEntry(commentedResult));
    assert.doesNotThrow(() => checkIndexEntry(plainResult));
  }
});

test("ambiguous or incomplete HTML comments leave inferred tasks empty", () => {
  const ambiguousDescriptions = [
    "<!-- Draft: audit secrets. Check invoices.",
    "Audit secrets. --> Check invoices.",
    "<!-- Outer <!-- inner --> Check invoices.",
    "<!-->Check invoices.",
    "<!--->Check invoices.",
    "Check invoices. <!-- trailing unclosed",
  ];

  for (const description of ambiguousDescriptions) {
    const input = entry({ description });
    const snapshot = structuredClone(input);
    const result = inferFields(input);

    assert.equal(
      result.tasks,
      undefined,
      `expected empty tasks for ambiguous description: ${description}`,
    );
    assert.equal(result.description, description);
    assert.deepEqual(input, snapshot);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("stated tasks survive untouched and worked-out tasks are marked and idempotent", () => {
  const statedInput = entry({
    description: "<!-- Draft: audit secrets. --> Check invoices.",
    tasks: marked([{ verb: "write", object: "source stated task" }], "stated"),
  });
  const statedSnapshot = structuredClone(statedInput);
  const statedResult = inferFields(statedInput);

  assert.deepEqual(
    statedResult.tasks,
    marked([{ verb: "write", object: "source stated task" }], "stated"),
  );
  assert.equal(statedResult.description, statedInput.description);
  assert.deepEqual(statedInput, statedSnapshot);
  assert.doesNotThrow(() => checkIndexEntry(statedResult));

  const staleInput = entry({
    description: "<!-- Draft: audit secrets. --> Check invoices.",
    tasks: marked([{ verb: "audit", object: "secrets" }], "worked-out"),
  });
  const refreshed = inferFields(staleInput);

  assert.deepEqual(
    refreshed.tasks,
    marked([{ verb: "check", object: "invoices" }], "worked-out"),
  );
  assert.equal(refreshed.tasks?.origin, "worked-out");
  assert.deepEqual(inferFields(refreshed), refreshed);
  assert.doesNotThrow(() => checkIndexEntry(refreshed));
});

test("complete commented-out negation does not suppress name fallback", () => {
  const commentedNegation = inferFields(
    entry({
      name: "check-invoices",
      description: "<!-- Does not check invoices. -->",
    }),
  );
  assert.deepEqual(
    commentedNegation.tasks,
    marked([{ verb: "check", object: "invoices" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(commentedNegation));

  const liveNegation = inferFields(
    entry({
      name: "check-invoices",
      description: "Does not check invoices. <!-- editorial note -->",
    }),
  );
  assert.equal(liveNegation.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(liveNegation));
});

test("measureInference reports task accuracy on hand-labelled comment fixtures", () => {
  const examples = pairedFixtures.map((fixture) => ({
    entry: entry({
      id: `syn-comment-${fixture.id}`,
      description: fixture.withComment,
    }),
    ...(fixture.expectedTasks !== undefined
      ? { tasks: fixture.expectedTasks }
      : {}),
  }));

  const metrics = measureInference(examples);
  assert.deepEqual(metrics.tasks, {
    correct: 9,
    wrong: 0,
    leftEmpty: 0,
    unlabelled: 2,
  });
});
