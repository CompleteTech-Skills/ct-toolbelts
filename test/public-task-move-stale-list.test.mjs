import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { explainPublicListChanges } from "../packages/core/src/public-list-change-explanation.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import {
  comparePublicBeltListTasks,
  formatPublicListTaskImpact,
} from "../packages/core/src/public-list-task-retirement.ts";

const SHARED_TASK = "check links";
const MOVED_TASK = "audit accessibility";
const RETIRED_TASK = "review legacy markup";
const NEW_TASK = "validate sitemap";

const FORMER_FILE = "belts/alpha-belt.yaml";
const CURRENT_FILE = "belts/beta-belt.yaml";

function makeBeltYaml({ name, tasks }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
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
  ].join("\n");
}

function buildList(files) {
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok
      ? ""
      : result.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return result.text;
}

function taskOwnership(listText) {
  const entries = parsePublicBeltList(listText);
  const byFile = new Map();
  const distinctTasks = new Set();

  for (const entry of entries) {
    const [, file] = JSON.parse(entry.id.slice("belt:".length));
    const tasks = (entry.tasks?.value ?? []).map(taskText).sort();
    byFile.set(file, tasks);
    for (const task of tasks) {
      distinctTasks.add(task);
    }
  }

  return { byFile, distinctTasks };
}

function makeFixtureFiles() {
  const beforeFiles = [
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        tasks: [SHARED_TASK, MOVED_TASK, RETIRED_TASK],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: [SHARED_TASK],
      }),
    },
  ];

  const afterFiles = [
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        tasks: [SHARED_TASK],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: [SHARED_TASK, MOVED_TASK, NEW_TASK],
      }),
    },
  ];

  return { beforeFiles, afterFiles };
}

test("explains stale list and task move while searchable task count stays constant", () => {
  const { beforeFiles, afterFiles } = makeFixtureFiles();

  const beforeText = buildList(beforeFiles);
  const afterText = buildList(afterFiles);

  const beforeOwnership = taskOwnership(beforeText);
  const afterOwnership = taskOwnership(afterText);
  assert.equal(beforeOwnership.distinctTasks.size, 3);
  assert.equal(afterOwnership.distinctTasks.size, 3);

  const stale = explainPublicListChanges(beforeText, afterFiles);
  assert.equal(stale.status, "changed");
  assert.deepEqual(stale.added, []);
  assert.deepEqual(stale.removed, []);
  assert.deepEqual(
    stale.changed.map((entry) => entry.file),
    [FORMER_FILE, CURRENT_FILE],
  );
  for (const entry of stale.changed) {
    assert.equal(entry.sourceDigestChanged, true);
    assert.equal(entry.beltChange, "metadata");
    assert.equal(entry.sameVersion, true);
    assert.equal(entry.pinChanged, false);
  }

  const impact = comparePublicBeltListTasks(beforeText, afterText);
  assert.equal(impact.unchangedCount, 1);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.deepEqual(impact.shifted, [
    {
      task: MOVED_TASK,
      beforeFiles: [FORMER_FILE],
      afterFiles: [CURRENT_FILE],
      removedFrom: [FORMER_FILE],
      addedTo: [CURRENT_FILE],
    },
  ]);
  assert.deepEqual(impact.lost, [
    {
      task: RETIRED_TASK,
      beforeFiles: [FORMER_FILE],
      afterFiles: [],
      removedFrom: [FORMER_FILE],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.gained, [
    {
      task: NEW_TASK,
      beforeFiles: [],
      afterFiles: [CURRENT_FILE],
      removedFrom: [],
      addedTo: [CURRENT_FILE],
    },
  ]);

  const report = formatPublicListTaskImpact(impact);
  assert.match(report, /Moved between belts \(1\):/);
  assert.match(
    report,
    new RegExp(
      `- ${MOVED_TASK}: removed from ${FORMER_FILE}; added to ${CURRENT_FILE}`,
    ),
  );
  assert.match(report, /Lost tasks \(1\):/);
  assert.match(
    report,
    new RegExp(`- ${RETIRED_TASK}: removed from ${FORMER_FILE}`),
  );
  assert.match(report, /Newly advertised tasks \(1\):/);
  assert.match(report, new RegExp(`- ${NEW_TASK}: added to ${CURRENT_FILE}`));
  assert.match(report, /Unchanged tasks: 1\./);
  assert.match(report, /no approval or endorsement/i);
});

test("rebuilding with reversed file input is byte-stable and preserves exact task ownership", () => {
  const { beforeFiles, afterFiles } = makeFixtureFiles();

  const beforeForward = buildList(beforeFiles);
  const beforeReverse = buildList([...beforeFiles].reverse());
  assert.equal(beforeReverse, beforeForward);

  const afterForward = buildList(afterFiles);
  const afterReverse = buildList([...afterFiles].reverse());
  assert.equal(afterReverse, afterForward);

  assert.deepEqual(
    explainPublicListChanges(beforeReverse, [...afterFiles].reverse()),
    explainPublicListChanges(beforeForward, afterFiles),
  );

  assert.deepEqual(
    comparePublicBeltListTasks(beforeReverse, afterReverse),
    comparePublicBeltListTasks(beforeForward, afterForward),
  );

  const { byFile, distinctTasks } = taskOwnership(afterForward);
  assert.deepEqual(
    [...distinctTasks].sort(),
    [MOVED_TASK, NEW_TASK, SHARED_TASK].sort(),
  );
  assert.deepEqual([...byFile.keys()].sort(), [FORMER_FILE, CURRENT_FILE]);
  assert.deepEqual(byFile.get(FORMER_FILE), [SHARED_TASK]);
  assert.deepEqual(byFile.get(CURRENT_FILE), [
    MOVED_TASK,
    SHARED_TASK,
    NEW_TASK,
  ]);
  assert.equal(distinctTasks.has(RETIRED_TASK), false);
});
