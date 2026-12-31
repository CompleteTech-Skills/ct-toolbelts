import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";
const otherCommit = "abcdef0123456789abcdef0123456789abcdef01";
const fingerprint = `sha256:${"a".repeat(64)}`;
const otherFingerprint = `sha256:${"b".repeat(64)}`;

function lineOf(text, needle, occurrence = 1) {
  const lines = text.split(/\r?\n/);
  let seen = 0;
  for (let index = 0; index < lines.length; index++) {
    if (lines[index].includes(needle) && ++seen === occurrence)
      return index + 1;
  }
  assert.fail(`Could not find occurrence ${occurrence} of ${needle}`);
}

function expectDuplicate(
  problems,
  message,
  field,
  line,
  firstField,
  firstLine,
) {
  const matches = problems.filter((problem) => problem.message === message);
  assert.equal(matches.length, 2, message);
  for (const problem of matches) {
    assert.match(
      problem.fix,
      new RegExp(firstField.replace(/[.[\]]/g, "\\$&")),
    );
    assert.match(problem.fix, new RegExp(`line ${firstLine}\\b`));
  }
  assert.equal(matches[0].field, field);
  assert.equal(matches[0].line, line);
}

test("duplicate diagnostics point to the first of three conflicting entries", () => {
  const text = [
    "format_version: 1",
    "name: duplicate-diagnostics",
    'version: "1.0.0"',
    'tasks: ["audit", "ship", "audit"]',
    "items:",
    "  - kind: skill",
    "    name: first-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/audit",
    `    commit: ${commit}`,
    "  - kind: skill",
    "    name: second-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/audit",
    `    commit: ${otherCommit}`,
    "  - kind: skill",
    "    name: third-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/audit",
    `    commit: ${commit}`,
    "  - kind: tool",
    "    server: shared",
    "    package: npm:example/shared@1.0.0",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
    "      - name: inspect",
    `        fingerprint: ${otherFingerprint}`,
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
    "  - kind: tool",
    "    server: shared",
    "    package: npm:example/shared@1.0.0",
    "    tools:",
    "      - name: other",
    `        fingerprint: ${fingerprint}`,
    "  - kind: tool",
    "    server: shared",
    "    package: npm:example/shared@1.0.0",
    "    tools:",
    "      - name: other",
    `        fingerprint: ${otherFingerprint}`,
    "  - kind: tool",
    "    server: separate",
    "    package: npm:example/separate@1.0.0",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${fingerprint}`,
  ].join("\n");

  const result = readBelt(text, "local");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const p = result.problems;
  expectDuplicate(
    p,
    "Skill repository and path are repeated.",
    "items[1]",
    lineOf(text, "  - kind: skill", 2),
    "items[0]",
    lineOf(text, "  - kind: skill", 1),
  );
  expectDuplicate(
    p,
    "Server name is repeated.",
    "items[4].server",
    lineOf(text, "    server: shared", 2),
    "items[3].server",
    lineOf(text, "    server: shared", 1),
  );
  const toolDuplicates = p.filter(
    (problem) => problem.message === "Tool name is repeated on this server.",
  );
  assert.equal(toolDuplicates.length, 2);
  assert.deepEqual(
    toolDuplicates.map(({ field, line }) => [field, line]),
    [
      ["items[3].tools[1].name", lineOf(text, "      - name: inspect", 2)],
      ["items[3].tools[2].name", lineOf(text, "      - name: inspect", 3)],
    ],
  );
  for (const problem of toolDuplicates) {
    assert.match(problem.fix, /items\[3\]\.tools\[0\]\.name/);
    assert.match(
      problem.fix,
      new RegExp(`line ${lineOf(text, "      - name: inspect", 1)}\\b`),
    );
  }
  const taskDuplicate = p.find(
    (problem) => problem.message === "Duplicate entry.",
  );
  assert.ok(taskDuplicate);
  assert.equal(taskDuplicate.field, "tasks[2]");
  assert.equal(
    taskDuplicate.line,
    lineOf(text, 'tasks: ["audit", "ship", "audit"]'),
  );
  assert.match(taskDuplicate.fix, /tasks\[0\]/);
  assert.match(
    taskDuplicate.fix,
    new RegExp(`line ${lineOf(text, 'tasks: ["audit", "ship", "audit"]')}\\b`),
  );
  assert.equal(
    p.some(
      (problem) =>
        problem.message === "Tool name is repeated on this server." &&
        problem.field === "items[6].tools[0].name",
    ),
    false,
    "same tool names on a different server are legal",
  );
});

test("compact JSON duplicate locations survive reordered keys and shared lines", () => {
  const skill = (name, pinnedCommit) => ({
    path: "skills/audit",
    commit: pinnedCommit,
    name,
    repo: "github.com/example-org/skills",
    kind: "skill",
  });
  const doc = {
    version: "1.0.0",
    items: [
      skill("first", commit),
      skill("second", otherCommit),
      skill("third", commit),
    ],
    name: "compact-duplicates",
    format_version: 1,
    tasks: ["audit", "ship", "audit"],
  };
  const text = JSON.stringify(doc);
  const result = readBelt(text, "portable");
  assert.equal(result.ok, false);
  assert.equal(Object.hasOwn(result, "belt"), false);
  const duplicates = result.problems.filter(
    (problem) => problem.message === "Skill repository and path are repeated.",
  );
  assert.equal(duplicates.length, 2);
  assert.deepEqual(
    duplicates.map(({ field, line }) => [field, line]),
    [
      ["items[1]", 1],
      ["items[2]", 1],
    ],
  );
  for (const problem of duplicates) {
    assert.match(problem.fix, /items\[0\]/);
    assert.match(problem.fix, /line 1\b/);
  }
  const taskDuplicate = result.problems.find(
    (problem) => problem.field === "tasks[2]",
  );
  assert.ok(taskDuplicate);
  assert.match(taskDuplicate.fix, /tasks\[0\]/);
  assert.match(taskDuplicate.fix, /line 1\b/);
});

test("keeps legal tool namesakes on separate servers valid in both modes", () => {
  const doc = {
    format_version: 1,
    name: "separate-server-namesakes",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "first-server",
        package: "npm:@example-org/first@1.0.0",
        tools: [{ name: "lookup", fingerprint }],
      },
      {
        kind: "tool",
        server: "second-server",
        package: "npm:@example-org/second@1.0.0",
        tools: [{ name: "lookup", fingerprint: otherFingerprint }],
      },
    ],
  };
  for (const mode of ["local", "portable"]) {
    const result = readBelt(JSON.stringify(doc), mode);
    assert.equal(result.ok, true, `${mode}: ${JSON.stringify(result)}`);
    assert.deepEqual(result.belt, doc);
  }
});
