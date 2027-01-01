import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { taskText } from "../packages/core/src/index-entry.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import {
  comparePublicBeltListTasks,
  formatPublicListTaskImpact,
} from "../packages/core/src/public-list-task-retirement.ts";
import { reviewPublicListVersionReuse } from "../packages/core/src/public-list-version-reuse.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";

function makeBeltYaml({ name, version = "1.0.0", tasks = [], eol = "\n" }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    `    commit: ${COMMIT_A}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function buildOrThrow(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built;
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

function taskSummaryByFile(entries) {
  const byFile = new Map();
  for (const entry of entries) {
    const parsedId = JSON.parse(entry.id.slice("belt:".length));
    const file = parsedId[1];
    const tasks = (entry.tasks?.value ?? []).map(taskText);
    byFile.set(file, { name: entry.name, version: entry.version, tasks });
  }
  return byFile;
}

function countTaskOccurrences(entries) {
  let total = 0;
  const unique = new Set();
  for (const entry of entries) {
    for (const task of entry.tasks?.value ?? []) {
      total += 1;
      unique.add(taskText(task));
    }
  }
  return { files: entries.length, total, unique: unique.size };
}

test("task transfer without version bumps is flagged consistently across reuse, task impact, and search entries", () => {
  const beforeFiles = [
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        version: "1.0.0",
        tasks: ["check a website"],
        eol: "\r\n",
      }),
    },
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        version: "1.0.0",
        tasks: ["audit accessibility", "check a website"],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        version: "1.0.0",
        tasks: ["lint markdown"],
      }),
    },
  ];

  const afterFiles = [
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        version: "1.0.0",
        tasks: ["audit accessibility", "lint markdown"],
        eol: "\r\n",
      }),
    },
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        version: "1.0.0",
        tasks: ["check a website"],
      }),
    },
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        version: "1.0.0",
        tasks: ["check a website"],
      }),
    },
  ];

  const before = buildOrThrow(beforeFiles);
  const after = buildOrThrow(afterFiles);
  deepFreeze(before.list);
  deepFreeze(after.list);

  // Parsed search entries reflect identical file, total task, and unique task counts.
  const beforeEntries = parsePublicBeltList(before.text);
  const afterEntries = parsePublicBeltList(after.text);
  assert.deepEqual(countTaskOccurrences(beforeEntries), {
    files: 3,
    total: 4,
    unique: 3,
  });
  assert.deepEqual(countTaskOccurrences(afterEntries), {
    files: 3,
    total: 4,
    unique: 3,
  });

  // Freshness check still rejects the earlier output even when counts match.
  assert.equal(isListCurrent(before.text, after.text), false);
  assert.equal(
    isListCurrent(before.text.replaceAll("\n", "\r\n"), after.text),
    false,
  );
  // Different input order and line endings for the same logical state stay current.
  const beforeReordered = buildOrThrow([...beforeFiles].reverse());
  assert.equal(isListCurrent(before.text, beforeReordered.text), true);

  // Search entries show the task moved from alpha-belt to beta-belt while gamma-belt is unchanged.
  const beforeByFile = taskSummaryByFile(beforeEntries);
  const afterByFile = taskSummaryByFile(afterEntries);
  assert.deepEqual(beforeByFile.get("belts/alpha-belt.yaml"), {
    name: "alpha-belt",
    version: "1.0.0",
    tasks: ["audit accessibility", "check a website"],
  });
  assert.deepEqual(afterByFile.get("belts/alpha-belt.yaml"), {
    name: "alpha-belt",
    version: "1.0.0",
    tasks: ["check a website"],
  });
  assert.deepEqual(beforeByFile.get("belts/beta-belt.yaml"), {
    name: "beta-belt",
    version: "1.0.0",
    tasks: ["lint markdown"],
  });
  assert.deepEqual(afterByFile.get("belts/beta-belt.yaml"), {
    name: "beta-belt",
    version: "1.0.0",
    tasks: ["audit accessibility", "lint markdown"],
  });
  assert.deepEqual(
    afterByFile.get("belts/gamma-belt.yaml"),
    beforeByFile.get("belts/gamma-belt.yaml"),
  );

  // Version reuse report names only the two affected files and leaves gamma-belt out.
  const reuse = reviewPublicListVersionReuse(before.list, after.list);
  assert.deepEqual(reuse.sourceOnlyChanges, []);
  assert.equal(reuse.reusedVersions.length, 2);
  assert.deepEqual(
    reuse.reusedVersions.map((finding) => ({
      file: finding.file,
      previousFile: finding.previousFile,
      name: finding.name,
      version: finding.version,
      changedGroups: finding.changedGroups,
      shaChanged: finding.previousSha256 !== finding.nextSha256,
    })),
    [
      {
        file: "belts/alpha-belt.yaml",
        previousFile: "belts/alpha-belt.yaml",
        name: "alpha-belt",
        version: "1.0.0",
        changedGroups: ["discovery_metadata"],
        shaChanged: true,
      },
      {
        file: "belts/beta-belt.yaml",
        previousFile: "belts/beta-belt.yaml",
        name: "beta-belt",
        version: "1.0.0",
        changedGroups: ["discovery_metadata"],
        shaChanged: true,
      },
    ],
  );

  // Task comparison classifies the move as shifted, not lost, and matches affected files.
  const impact = comparePublicBeltListTasks(before.text, after.text);
  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.equal(impact.unchangedCount, 2);
  assert.deepEqual(impact.shifted, [
    {
      task: "audit accessibility",
      beforeFiles: ["belts/alpha-belt.yaml"],
      afterFiles: ["belts/beta-belt.yaml"],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: ["belts/beta-belt.yaml"],
    },
  ]);

  const affectedFromReuse = reuse.reusedVersions.map((f) => f.file).sort();
  const affectedFromImpact = [
    ...new Set([
      ...impact.shifted.flatMap((c) => [...c.removedFrom, ...c.addedTo]),
    ]),
  ].sort();
  assert.deepEqual(affectedFromImpact, affectedFromReuse);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /Moved between belts \(1\):/);
  assert.doesNotMatch(summary, /Lost tasks/);
  assert.match(summary, /audit accessibility/);
  assert.match(summary, /removed from belts\/alpha-belt\.yaml/);
  assert.match(summary, /added to belts\/beta-belt\.yaml/);
  assert.match(summary, /Unchanged tasks: 2\./);
  assert.match(summary, /no approval or endorsement/i);
});

test("distinguishes transferred task coverage from a task lost everywhere", () => {
  const before = buildOrThrow([
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        tasks: ["check a website"],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: ["lint markdown"],
      }),
    },
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        tasks: ["audit accessibility", "check a website", "verify headers"],
      }),
    },
  ]);

  const after = buildOrThrow([
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        tasks: ["check a website"],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: ["audit accessibility", "lint markdown"],
      }),
    },
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        tasks: ["check a website"],
      }),
    },
  ]);

  assert.equal(isListCurrent(before.text, after.text), false);

  const reuse = reviewPublicListVersionReuse(before.list, after.list);
  assert.deepEqual(
    reuse.reusedVersions.map((finding) => finding.file),
    ["belts/alpha-belt.yaml", "belts/beta-belt.yaml"],
  );
  assert.deepEqual(reuse.sourceOnlyChanges, []);

  const impact = comparePublicBeltListTasks(before.text, after.text);
  assert.deepEqual(impact.shifted, [
    {
      task: "audit accessibility",
      beforeFiles: ["belts/alpha-belt.yaml"],
      afterFiles: ["belts/beta-belt.yaml"],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: ["belts/beta-belt.yaml"],
    },
  ]);
  assert.deepEqual(impact.lost, [
    {
      task: "verify headers",
      beforeFiles: ["belts/alpha-belt.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.equal(impact.unchangedCount, 2);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /Lost tasks \(1\):/);
  assert.match(summary, /verify headers: removed from belts\/alpha-belt\.yaml/);
  assert.match(summary, /Moved between belts \(1\):/);
  assert.match(
    summary,
    /audit accessibility: removed from belts\/alpha-belt\.yaml; added to belts\/beta-belt\.yaml/,
  );

  const afterEntries = parsePublicBeltList(after.text);
  const afterTasks = new Set(
    afterEntries.flatMap((entry) => (entry.tasks?.value ?? []).map(taskText)),
  );
  assert.equal(afterTasks.has("audit accessibility"), true);
  assert.equal(afterTasks.has("verify headers"), false);
  assert.equal(afterTasks.has("check a website"), true);
});

test("repeating the transfer with proper version bumps clears version reuse while preserving task impact and freshness checks", () => {
  const before = buildOrThrow([
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        version: "1.0.0",
        tasks: ["check a website"],
      }),
    },
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        version: "1.0.0",
        tasks: ["audit accessibility", "check a website"],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        version: "1.0.0",
        tasks: ["lint markdown"],
      }),
    },
  ]);

  const bumpedAfter = buildOrThrow([
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        version: "1.1.0",
        tasks: ["audit accessibility", "lint markdown"],
      }),
    },
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        version: "1.1.0",
        tasks: ["check a website"],
      }),
    },
    {
      name: "gamma-belt.yaml",
      text: makeBeltYaml({
        name: "gamma-belt",
        version: "1.0.0",
        tasks: ["check a website"],
      }),
    },
  ]);

  // Total counts still match, and freshness still rejects the earlier output.
  const beforeEntries = parsePublicBeltList(before.text);
  const afterEntries = parsePublicBeltList(bumpedAfter.text);
  assert.deepEqual(
    countTaskOccurrences(afterEntries),
    countTaskOccurrences(beforeEntries),
  );
  assert.equal(isListCurrent(before.text, bumpedAfter.text), false);

  // Version bumps clear the version reuse findings completely.
  const reuse = reviewPublicListVersionReuse(before.list, bumpedAfter.list);
  assert.deepEqual(reuse, { reusedVersions: [], sourceOnlyChanges: [] });

  // Search entries show bumped versions on the two edited belts and unchanged version on gamma-belt.
  const afterByFile = taskSummaryByFile(afterEntries);
  assert.equal(afterByFile.get("belts/alpha-belt.yaml")?.version, "1.1.0");
  assert.equal(afterByFile.get("belts/beta-belt.yaml")?.version, "1.1.0");
  assert.equal(afterByFile.get("belts/gamma-belt.yaml")?.version, "1.0.0");

  // Task impact still reports the transferred task and affected files identically.
  const impact = comparePublicBeltListTasks(before.text, bumpedAfter.text);
  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.equal(impact.unchangedCount, 2);
  assert.deepEqual(impact.shifted, [
    {
      task: "audit accessibility",
      beforeFiles: ["belts/alpha-belt.yaml"],
      afterFiles: ["belts/beta-belt.yaml"],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: ["belts/beta-belt.yaml"],
    },
  ]);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /Moved between belts \(1\):/);
  assert.match(summary, /belts\/alpha-belt\.yaml/);
  assert.match(summary, /belts\/beta-belt\.yaml/);
});
