import test from "node:test";
import assert from "node:assert/strict";
import {
  groupBeltRepairRangeProblems,
  readBeltRepairRangeInterference,
} from "../packages/core/src/belt-repair-range-interference.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";

function fixture({ lineEnding = "\n", prefix = [] } = {}) {
  return [
    ...prefix,
    "format_version: 1",
    'name: "range-review"',
    'version: "1.0.0"',
    "items:",
    `  - kind: skill`,
    `    name: sample-skill`,
    `    repo: github.com/example-org/sample-skills`,
    `    path: skills/sample-skill`,
    `    commit: ${VALID_COMMIT}`,
  ].join(lineEnding);
}

test("returns only a belt for a successful complete read", () => {
  const source = fixture();
  const result = readBeltRepairRangeInterference(source, "portable");
  assert.equal(result.ok, true);
  assert.deepEqual(result.belt.items[0].name, "sample-skill");
  assert.equal(Object.hasOwn(result, "groups"), false);
  assert.equal(Object.hasOwn(result, "unlocated"), false);
});

test("groups intersecting selections and keeps adjacent spans independent", () => {
  const source = fixture()
    .replace('name: "range-review"', 'name: "BAD NAME"')
    .replace('version: "1.0.0"', 'version: "not a version"');
  const result = readBeltRepairRangeInterference(source, "portable");
  assert.equal(result.ok, false);
  assert.deepEqual(result.unlocated, []);

  const problems = result.groups.flatMap((group) => group.problems);
  const byField = new Map(problems.map((problem) => [problem.field, problem]));
  for (const field of ["name", "version"]) {
    const problem = byField.get(field);
    assert.ok(problem);
    assert.equal(problem.line, field === "name" ? 2 : 3);
    assert.ok(problem.fix.length > 0);
    assert.equal(
      source.slice(problem.selection.start, problem.selection.end),
      field === "name" ? '"BAD NAME"' : '"not a version"',
    );
  }
  assert.equal(result.groups.length, 2, "adjacent line spans stay separate");
});

test("uses half-open ranges and retains diagnostics without selections", () => {
  const problem = (field, start, end) => ({
    line: 1,
    field,
    message: "invalid",
    fix: `fix ${field}`,
    selection: { start, end, kind: "value" },
  });
  const unlocated = {
    line: 2,
    field: "missing",
    message: "missing source location",
    fix: "review manually",
  };
  const grouped = groupBeltRepairRangeProblems([
    problem("left", 0, 4),
    problem("adjacent", 4, 7),
    problem("overlap", 6, 9),
    unlocated,
  ]);
  assert.deepEqual(
    grouped.groups.map((group) => group.problems.map(({ field }) => field)),
    [["left"], ["adjacent", "overlap"]],
  );
  assert.deepEqual(grouped.unlocated, [unlocated]);
  assert.deepEqual(grouped.groups[1].problems[1], problem("overlap", 6, 9));
});

test("groups a whole-line fallback with narrower nested flow diagnostics", () => {
  const source = [
    "format_version: 1",
    'name: "overlap-review"',
    'version: "1.0.0"',
    "items: [{kind: tool, server: test-tools, tools: [{name: broken-tool, fingerprint: short}]}, {kind: tool, server: test-tools, tools: [{name: broken-tool, fingerprint: short}]}]",
  ].join("\n");
  const result = readBeltRepairRangeInterference(source, "portable");
  assert.equal(result.ok, false);
  const overlap = result.groups.find((group) => group.problems.length > 1);
  assert.ok(
    overlap,
    "fallback containing narrower ranges should form one group",
  );
  assert.ok(
    overlap.problems.some((problem) => problem.selection.kind === "line"),
  );
  assert.ok(
    overlap.problems.some((problem) =>
      problem.field.endsWith("tools[0].fingerprint"),
    ),
  );
  for (const problem of overlap.problems) {
    assert.ok(problem.field);
    assert.ok(problem.line > 0);
    assert.ok(problem.fix.length > 0);
    assert.ok(problem.selection.start >= 0);
    assert.ok(problem.selection.end <= source.length);
    assert.ok(problem.selection.start < problem.selection.end);
    assert.equal(
      typeof source.slice(problem.selection.start, problem.selection.end),
      "string",
    );
  }
});

test("keeps repeated same-line values distinct and offsets source-relative", () => {
  const source = fixture({ lineEnding: "\r\n" }).replace(
    "items:",
    'tasks: ["duplicate task", "duplicate task"]\r\nitems:',
  );
  const result = readBeltRepairRangeInterference(source, "portable");
  assert.equal(result.ok, false);
  const duplicates = result.groups.flatMap((group) => group.problems);
  const task = duplicates.find((problem) => problem.field === "tasks[1]");
  assert.ok(task);
  assert.equal(
    source.slice(task.selection.start, task.selection.end),
    '"duplicate task"',
  );
  assert.equal(task.selection.kind, "value");
});

test("recomputes offsets after an earlier field is shortened and handles supplementary characters", () => {
  const before = [
    "format_version: 1",
    'name: "🚀 BAD NAME"',
    'version: "not a version"',
    "items: []",
  ].join("\r\n");
  const first = readBeltRepairRangeInterference(before, "portable");
  assert.equal(first.ok, false);
  const emojiDiagnostic = first.groups
    .flatMap((group) => group.problems)
    .find((problem) => problem.field === "name");
  assert.ok(emojiDiagnostic);
  assert.equal(
    before.slice(
      emojiDiagnostic.selection.start,
      emojiDiagnostic.selection.end,
    ),
    '"🚀 BAD NAME"',
  );
  const oldDiagnostic = first.groups
    .flatMap((group) => group.problems)
    .find((problem) => problem.field === "version");
  assert.ok(oldDiagnostic);
  const after = before.replace('name: "🚀 BAD NAME"', 'name: "fixed"');
  const reparsed = readBeltRepairRangeInterference(after, "portable");
  assert.equal(reparsed.ok, false);
  const diagnostic = reparsed.groups
    .flatMap((group) => group.problems)
    .find((problem) => problem.field === "version");
  assert.ok(diagnostic);
  assert.equal(
    after.slice(diagnostic.selection.start, diagnostic.selection.end),
    '"not a version"',
  );
  assert.notEqual(diagnostic.selection.start, oldDiagnostic.selection.start);
});
