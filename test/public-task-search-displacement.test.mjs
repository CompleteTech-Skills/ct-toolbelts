import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { diagnosePublicListTaskRoundtrip } from "../packages/core/src/public-list-task-roundtrip.ts";

const SHARED_TASK = "check synthetic reports";
const MOVED_TASK = "audit sample records";
const ALPHA_FILE = "alpha.yaml";
const BETA_FILE = "beta.yaml";

function beltFile(name, tasks) {
  return {
    name: `${name}.yaml`,
    text: [
      "format_version: 1",
      `name: ${name}`,
      "version: 1.0.0",
      `description: Synthetic ${name} belt for task search tests.`,
      "license: CC-BY-4.0",
      "tasks:",
      ...tasks.map((task) => `  - ${task}`),
      "category: testing-and-quality",
      "items:",
      "  - kind: skill",
      `    name: ${name}-skill`,
      "    repo: github.com/example-org/synthetic-skills",
      `    path: skills/${name}`,
      "    commit: 0123456789abcdef0123456789abcdef01234567",
      "",
    ].join("\n"),
  };
}

function successfulBuild(files) {
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok
      ? ""
      : result.problems
          .map(({ file, message }) => `${file}: ${message}`)
          .join("\n"),
  );
  return result;
}

function fileTaskOwnership(entries) {
  return new Map(
    entries.map((entry) => {
      const [, file] = JSON.parse(entry.id.slice("belt:".length));
      return [file, (entry.tasks?.value ?? []).map(taskText).sort()];
    }),
  );
}

function taskFilteredNames(entries, task) {
  const namesById = new Map(entries.map(({ id, name }) => [id, name]));
  return searchIndex(entries, { filters: { kind: "belt", task } }).hits.map(
    ({ id }) => namesById.get(id),
  );
}

test("public list and local task search follow a task's belt reassignment", () => {
  const beforeFiles = [
    beltFile("alpha", [SHARED_TASK, MOVED_TASK]),
    beltFile("beta", [SHARED_TASK]),
  ];
  const afterFiles = [
    beltFile("alpha", [SHARED_TASK]),
    beltFile("beta", [SHARED_TASK, MOVED_TASK]),
  ];

  const beforeDiagnostic = diagnosePublicListTaskRoundtrip(beforeFiles);
  const afterDiagnostic = diagnosePublicListTaskRoundtrip(afterFiles);
  assert.deepEqual(beforeDiagnostic.diagnostics, []);
  assert.deepEqual(afterDiagnostic.diagnostics, []);
  assert.deepEqual(
    beforeDiagnostic.entries.map((entry) => entry.name),
    ["alpha", "beta"],
  );
  assert.deepEqual(
    afterDiagnostic.entries.map((entry) => entry.name),
    ["alpha", "beta"],
  );

  const committed = successfulBuild(beforeFiles);
  const updated = successfulBuild(afterFiles);
  assert.equal(isListCurrent(committed.text, updated.text), false);

  const committedEntries = parsePublicBeltList(committed.text);
  const updatedEntries = parsePublicBeltList(updated.text);
  assert.deepEqual(
    fileTaskOwnership(committedEntries),
    new Map([
      ["belts/alpha.yaml", [MOVED_TASK, SHARED_TASK].sort()],
      ["belts/beta.yaml", [SHARED_TASK]],
    ]),
  );
  assert.deepEqual(
    fileTaskOwnership(updatedEntries),
    new Map([
      ["belts/alpha.yaml", [SHARED_TASK]],
      ["belts/beta.yaml", [MOVED_TASK, SHARED_TASK].sort()],
    ]),
  );
  assert.deepEqual(taskFilteredNames(updatedEntries, MOVED_TASK), ["beta"]);
  assert.deepEqual(taskFilteredNames(updatedEntries, SHARED_TASK), [
    "alpha",
    "beta",
  ]);

  const reversed = successfulBuild([...afterFiles].reverse());
  assert.equal(reversed.text, updated.text);
  assert.deepEqual(parsePublicBeltList(reversed.text), updatedEntries);
  assert.deepEqual(
    diagnosePublicListTaskRoundtrip([...afterFiles].reverse()),
    afterDiagnostic,
  );
});
