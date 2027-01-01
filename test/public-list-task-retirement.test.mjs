import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicBeltListTasks,
  formatPublicListTaskImpact,
} from "../packages/core/src/public-list-task-retirement.ts";

function makeBeltYaml({ name, version = "1.0.0", tasks = [], description }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    ...(tasks.length > 0
      ? ["tasks:", ...tasks.map((task) => `  - ${task}`)]
      : []),
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/synthetic-skills",
    `    path: skills/${name}`,
    "    commit: 0123456789abcdef0123456789abcdef01234567",
  ];
  return `${lines.join("\n")}\n`;
}

function buildListOrThrow(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built.text;
}

test("reports complete loss when the last belt advertising a task disappears", () => {
  const before = buildListOrThrow([
    {
      name: "alpha-belt.yaml",
      text: makeBeltYaml({
        name: "alpha-belt",
        tasks: ["check a website", "audit accessibility"],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: ["check a website"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "beta-belt.yaml",
      text: makeBeltYaml({
        name: "beta-belt",
        tasks: ["check a website"],
      }),
    },
  ]);

  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, [
    {
      task: "audit accessibility",
      beforeFiles: ["belts/alpha-belt.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, [
    {
      task: "check a website",
      beforeFiles: ["belts/alpha-belt.yaml", "belts/beta-belt.yaml"],
      afterFiles: ["belts/beta-belt.yaml"],
      removedFrom: ["belts/alpha-belt.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.expanded, []);
  assert.deepEqual(impact.shifted, []);
  assert.equal(impact.unchangedCount, 0);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /Lost tasks \(1\):/);
  assert.match(summary, /audit accessibility/);
  assert.match(summary, /belts\/alpha-belt\.yaml/);
  assert.match(summary, /Reduced coverage \(1\):/);
  assert.match(summary, /check a website/);
  assert.match(summary, /no approval or endorsement/i);
});

test("keeps shared tasks out of lost and distinguishes reduced and expanded coverage", () => {
  const before = buildListOrThrow([
    {
      name: "one.yaml",
      text: makeBeltYaml({
        name: "one",
        tasks: ["lint markdown", "scan dependencies"],
      }),
    },
    {
      name: "two.yaml",
      text: makeBeltYaml({
        name: "two",
        tasks: ["lint markdown"],
      }),
    },
    {
      name: "three.yaml",
      text: makeBeltYaml({
        name: "three",
        tasks: ["lint markdown"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "one.yaml",
      text: makeBeltYaml({
        name: "one",
        tasks: ["scan dependencies"],
      }),
    },
    {
      name: "two.yaml",
      text: makeBeltYaml({
        name: "two",
        tasks: ["lint markdown", "scan dependencies"],
      }),
    },
  ]);

  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, [
    {
      task: "lint markdown",
      beforeFiles: ["belts/one.yaml", "belts/three.yaml", "belts/two.yaml"],
      afterFiles: ["belts/two.yaml"],
      removedFrom: ["belts/one.yaml", "belts/three.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.expanded, [
    {
      task: "scan dependencies",
      beforeFiles: ["belts/one.yaml"],
      afterFiles: ["belts/one.yaml", "belts/two.yaml"],
      removedFrom: [],
      addedTo: ["belts/two.yaml"],
    },
  ]);
  assert.deepEqual(impact.shifted, []);
  assert.equal(impact.unchangedCount, 0);
});

test("handles a rename or task move between belts without reporting a false disappearance", () => {
  const before = buildListOrThrow([
    {
      name: "old-name.yaml",
      text: makeBeltYaml({
        name: "old-name",
        tasks: ["format templates"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "new-name.yaml",
      text: makeBeltYaml({
        name: "new-name",
        tasks: ["format templates"],
      }),
    },
  ]);

  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.deepEqual(impact.shifted, [
    {
      task: "format templates",
      beforeFiles: ["belts/old-name.yaml"],
      afterFiles: ["belts/new-name.yaml"],
      removedFrom: ["belts/old-name.yaml"],
      addedTo: ["belts/new-name.yaml"],
    },
  ]);
  assert.equal(impact.unchangedCount, 0);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /Moved between belts \(1\):/);
  assert.doesNotMatch(summary, /Lost tasks/);
});

test("reports newly advertised tasks and contributing filenames", () => {
  const before = buildListOrThrow([
    {
      name: "base.yaml",
      text: makeBeltYaml({
        name: "base",
        tasks: ["check links"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "base.yaml",
      text: makeBeltYaml({
        name: "base",
        tasks: ["check links", "verify headers"],
      }),
    },
    {
      name: "extra.yaml",
      text: makeBeltYaml({
        name: "extra",
        tasks: ["verify headers", "validate schema"],
      }),
    },
  ]);

  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, [
    {
      task: "validate schema",
      beforeFiles: [],
      afterFiles: ["belts/extra.yaml"],
      removedFrom: [],
      addedTo: ["belts/extra.yaml"],
    },
    {
      task: "verify headers",
      beforeFiles: [],
      afterFiles: ["belts/base.yaml", "belts/extra.yaml"],
      removedFrom: [],
      addedTo: ["belts/base.yaml", "belts/extra.yaml"],
    },
  ]);
  assert.equal(impact.unchangedCount, 1);
});

test("reports no task changes for a metadata-only version bump", () => {
  const before = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        version: "1.0.0",
        description: "First synthetic description.",
        tasks: ["review pull requests", "check formatting"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        version: "1.1.0",
        description: "Updated synthetic description.",
        tasks: ["check formatting", "review pull requests"],
      }),
    },
  ]);

  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, []);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.deepEqual(impact.shifted, []);
  assert.equal(impact.unchangedCount, 2);

  const summary = formatPublicListTaskImpact(impact);
  assert.match(summary, /No task coverage changes/);
});

test("reports all previously advertised tasks as lost when the next list is empty", () => {
  const before = buildListOrThrow([
    {
      name: "zeta.yaml",
      text: makeBeltYaml({
        name: "zeta",
        tasks: ["package release"],
      }),
    },
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: ["audit logs", "package release"],
      }),
    },
  ]);

  const after = buildListOrThrow([]);
  const impact = comparePublicBeltListTasks(before, after);

  assert.deepEqual(impact.lost, [
    {
      task: "audit logs",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
    {
      task: "package release",
      beforeFiles: ["belts/alpha.yaml", "belts/zeta.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml", "belts/zeta.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(impact.gained, []);
  assert.deepEqual(impact.reduced, []);
  assert.deepEqual(impact.expanded, []);
  assert.deepEqual(impact.shifted, []);
  assert.equal(impact.unchangedCount, 0);
});

test("produces stable output under reordered files and rejects invalid lists", () => {
  const fileA = {
    name: "a-belt.yaml",
    text: makeBeltYaml({
      name: "a-belt",
      tasks: ["build site", "check links"],
    }),
  };
  const fileB = {
    name: "b-belt.yaml",
    text: makeBeltYaml({
      name: "b-belt",
      tasks: ["check links", "inspect logs"],
    }),
  };
  const fileC = {
    name: "c-belt.yaml",
    text: makeBeltYaml({
      name: "c-belt",
      tasks: ["inspect logs", "publish notes"],
    }),
  };

  const beforeForward = buildListOrThrow([fileA, fileB]);
  const beforeReverse = buildListOrThrow([fileB, fileA]);
  const afterForward = buildListOrThrow([fileB, fileC]);
  const afterReverse = buildListOrThrow([fileC, fileB]);

  const impactForward = comparePublicBeltListTasks(beforeForward, afterForward);
  const impactReverse = comparePublicBeltListTasks(beforeReverse, afterReverse);

  assert.deepEqual(impactReverse, impactForward);
  assert.equal(
    formatPublicListTaskImpact(impactReverse),
    formatPublicListTaskImpact(impactForward),
  );

  // Invalid inputs must fail without returning partial results
  assert.throws(() => comparePublicBeltListTasks("not json", afterForward));
  assert.throws(() => comparePublicBeltListTasks(beforeForward, "not json"));
  assert.throws(
    () =>
      comparePublicBeltListTasks(
        JSON.stringify({ list_version: 2, belts: [] }),
        afterForward,
      ),
    /unsupported public belt list version/i,
  );
  assert.throws(() => comparePublicBeltListTasks(null, afterForward));
});
