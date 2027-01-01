import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { explainPublicListTaskVerbMoves } from "../packages/core/src/public-list-task-verb-moves.ts";

function beltYaml({ name, tasks = [] }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${name} belt for offline checks.`,
    "license: CC-BY-4.0",
    ...(tasks.length === 0
      ? []
      : ["tasks:", ...tasks.map((task) => `  - ${JSON.stringify(task)}`)]),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${JSON.stringify("0".repeat(40))}`,
    "",
  ].join("\n");
}

function file(name, tasks) {
  return { name: `${name}.yaml`, text: beltYaml({ name, tasks }) };
}

function list(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok ? "" : built.problems.map((problem) => problem.message).join("\n"),
  );
  return built.text;
}

test("reports a changed verb with the original and current task strings", () => {
  const previous = list([file("convert", ["convert reports"])]);
  const current = list([file("convert", ["inspect reports"])]);

  assert.deepEqual(explainPublicListTaskVerbMoves(previous, current), [
    {
      task: "convert reports",
      beforeFiles: ["belts/convert.yaml"],
      files: [
        {
          file: "belts/convert.yaml",
          kind: "changed-task",
          currentTasks: ["inspect reports"],
        },
      ],
    },
  ]);
});

test("keeps every new verb for the same object without calling them synonyms", () => {
  const previous = list([file("one", ["convert reports"])]);
  const current = list([
    file("one", ["inspect reports", "summarize reports", "validate reports"]),
  ]);

  const result = explainPublicListTaskVerbMoves(previous, current);
  assert.deepEqual(result[0].files, [
    {
      file: "belts/one.yaml",
      kind: "changed-task",
      currentTasks: [
        "inspect reports",
        "summarize reports",
        "validate reports",
      ],
    },
  ]);
});

test("does not attribute a same-object task on an unrelated belt", () => {
  const previous = list([
    file("one", ["convert reports"]),
    file("two", ["review reports"]),
  ]);
  const current = list([file("one", []), file("two", ["review reports"])]);

  assert.deepEqual(explainPublicListTaskVerbMoves(previous, current), [
    {
      task: "convert reports",
      beforeFiles: ["belts/one.yaml"],
      files: [{ file: "belts/one.yaml", kind: "object-dropped" }],
    },
  ]);
});

test("distinguishes a removed belt and ignores an intact task moved elsewhere", () => {
  const previous = list([
    file("removed", ["convert reports"]),
    file("old", ["inspect tables"]),
  ]);
  const current = list([file("new", ["inspect tables"])]);

  assert.deepEqual(explainPublicListTaskVerbMoves(previous, current), [
    {
      task: "convert reports",
      beforeFiles: ["belts/removed.yaml"],
      files: [{ file: "belts/removed.yaml", kind: "belt-removed" }],
    },
  ]);
});

test("returns no moves when list order changes without content changes", () => {
  const first = file("first", ["convert reports", "inspect tables"]);
  const second = file("second", ["review plans"]);

  assert.deepEqual(
    explainPublicListTaskVerbMoves(
      list([first, second]),
      list([second, first]),
    ),
    [],
  );
});
