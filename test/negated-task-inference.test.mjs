import assert from "node:assert/strict";
import test from "node:test";
import {
  inferFields,
  measureInference,
} from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:negated-task-example",
  name: "scan-dependencies",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

const pairedCases = [
  {
    name: "scan-dependencies",
    expectedTask: { verb: "scan", object: "dependencies" },
    negatedDescription: "This skill does not scan dependencies.",
    positiveDescription: "A helpful utility for local workflows.",
    otherNegationDescription: "This skill does not edit dependencies.",
  },
  {
    name: "convert-pdf-to-text",
    expectedTask: { verb: "convert", object: "pdf to text" },
    negatedDescription: "This tool doesn't convert a PDF to text.",
    positiveDescription: "A compact utility for office documents.",
    otherNegationDescription: "This tool doesn't convert audio to text.",
  },
  {
    name: "audit-security-config",
    expectedTask: { verb: "audit", object: "security config" },
    negatedDescription: "Never audits security config.",
    positiveDescription: "A local helper for review checklists.",
    otherNegationDescription: "Never audits billing config.",
  },
  {
    name: "check-website-links",
    expectedTask: { verb: "check", object: "website links" },
    negatedDescription: "Cannot check website links when offline.",
    positiveDescription: "A small helper for release reviews.",
    otherNegationDescription: "Cannot check email headers when offline.",
  },
  {
    name: "extract-pdf-tables",
    expectedTask: { verb: "extract", object: "pdf tables" },
    negatedDescription: "Can’t extract PDF tables.",
    positiveDescription: "A local helper for document preparation.",
    otherNegationDescription: "Can’t extract video frames.",
  },
  {
    name: "write-release-notes",
    expectedTask: { verb: "write", object: "release notes" },
    negatedDescription: "Do not write release notes.",
    positiveDescription: "A small helper for team updates.",
    otherNegationDescription: "Do not write marketing copy.",
  },
  {
    name: "summarize-meeting-notes",
    expectedTask: { verb: "summarize", object: "meeting notes" },
    negatedDescription: "It won't summarize the meeting notes.",
    positiveDescription: "A quiet utility for shared workspaces.",
    otherNegationDescription: "It won't summarize financial reports.",
  },
  {
    name: "edit-markdown-files",
    expectedTask: { verb: "edit", object: "markdown files" },
    negatedDescription: "This helper doesn’t edit markdown files.",
    positiveDescription: "A small helper for repository docs.",
    otherNegationDescription: "This helper doesn’t organize markdown files.",
  },
];

test("suppresses name-fallback tasks when description explicitly negates the same task", () => {
  for (const fixture of pairedCases) {
    const negated = inferFields(
      entry({ name: fixture.name, description: fixture.negatedDescription }),
    );
    assert.equal(
      negated.tasks,
      undefined,
      `expected no task for "${fixture.name}" with "${fixture.negatedDescription}"`,
    );
    assert.doesNotThrow(() => checkIndexEntry(negated));
  }
});

test("keeps positive examples and descriptions denying a different operation working", () => {
  for (const fixture of pairedCases) {
    const positive = inferFields(
      entry({ name: fixture.name, description: fixture.positiveDescription }),
    );
    assert.deepEqual(
      positive.tasks,
      marked([fixture.expectedTask], "worked-out"),
    );
    assert.doesNotThrow(() => checkIndexEntry(positive));

    const otherNegation = inferFields(
      entry({
        name: fixture.name,
        description: fixture.otherNegationDescription,
      }),
    );
    assert.deepEqual(
      otherNegation.tasks,
      marked([fixture.expectedTask], "worked-out"),
    );
    assert.doesNotThrow(() => checkIndexEntry(otherNegation));
  }
});

test("does not suppress when negated object is only a prefix of the name object", () => {
  const result = inferFields(
    entry({
      name: "convert-pdf-to-text",
      description: "Does not convert PDF.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "convert", object: "pdf to text" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps the name task when the negated object extends it", () => {
  const result = inferFields(
    entry({
      name: "convert-pdf",
      description: "Does not convert PDF to images.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "convert", object: "pdf" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("matches conjunctions inside the full object without suppressing a shorter object", () => {
  const fullObject = inferFields(
    entry({
      name: "scan-files-and-folders",
      description: "This skill does not scan files and folders.",
    }),
  );
  assert.equal(fullObject.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(fullObject));

  const shorterObject = inferFields(
    entry({
      name: "scan-files",
      description: "This skill does not scan files and folders.",
    }),
  );
  assert.deepEqual(
    shorterObject.tasks,
    marked([{ verb: "scan", object: "files" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(shorterObject));
});

test("checks a later negation after an earlier different task in the sentence", () => {
  const result = inferFields(
    entry({
      name: "scan-dependencies",
      description:
        "This skill does not edit files and does not scan dependencies.",
    }),
  );
  assert.equal(result.tasks, undefined);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("checks both negated tasks when clauses are joined by a conjunction", () => {
  for (const [name, description] of [
    [
      "scan-dependencies",
      "This skill does not scan dependencies and does not edit files.",
    ],
    [
      "edit-files",
      "This skill does not edit files and does not scan dependencies.",
    ],
  ]) {
    const result = inferFields(entry({ name, description }));
    assert.equal(result.tasks, undefined, `${name}: ${description}`);
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("preserves source-stated tasks even when description negates the listing name", () => {
  const input = entry({
    name: "scan-dependencies",
    description: "This skill does not scan dependencies.",
    tasks: marked([{ verb: "check", object: "dependency licences" }]),
  });
  const before = structuredClone(input);
  const result = inferFields(input);
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "dependency licences" }]),
  );
  assert.deepEqual(input, before);
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves unrelated category and use-case evidence when a task is suppressed", () => {
  const result = inferFields(
    entry({
      name: "audit-security-config",
      description:
        "This skill does not audit security config. Use this skill when reviewing permissions. Do not use when editing code.",
      sourceTags: ["security"],
    }),
  );
  assert.equal(result.tasks, undefined);
  assert.deepEqual(result.category, marked("security", "worked-out"));
  assert.deepEqual(
    result.useCases,
    marked(["reviewing permissions"], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("is idempotent across repeated inference and drops stale worked-out tasks", () => {
  const input = entry({
    name: "scan-dependencies",
    description: "This skill does not scan dependencies.",
    tasks: marked([{ verb: "scan", object: "dependencies" }], "worked-out"),
  });
  const before = structuredClone(input);
  const once = inferFields(input);
  const twice = inferFields(once);
  assert.equal(once.tasks, undefined);
  assert.deepEqual(twice, once);
  assert.deepEqual(input, before);
  assert.doesNotThrow(() => checkIndexEntry(twice));
});

test("keeps direct affirmative descriptions ahead of name negation checks", () => {
  const result = inferFields(
    entry({
      name: "scan-dependencies",
      description: "Checks repository licences. Does not scan dependencies.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "repository licences" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("measureInference records suppressed negated tasks as leftEmpty", () => {
  const counts = measureInference([
    {
      entry: entry({
        name: "scan-dependencies",
        description: "This skill does not scan dependencies.",
      }),
      tasks: [{ verb: "scan", object: "dependencies" }],
    },
    {
      entry: entry({
        name: "scan-dependencies",
        description: "This skill does not edit dependencies.",
      }),
      tasks: [{ verb: "scan", object: "dependencies" }],
    },
  ]);
  assert.equal(counts.tasks.leftEmpty, 1);
  assert.equal(counts.tasks.correct, 1);
  assert.equal(counts.tasks.wrong, 0);
});
