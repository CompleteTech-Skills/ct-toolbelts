import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicListAuthorChange,
  formatPublicListAuthorChange,
} from "../packages/core/src/public-list-author-change.ts";

function makeBeltYaml({
  name,
  version = "1.0.0",
  description,
  tasks = [],
  category = "testing-and-quality",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    ...(description ? [`description: ${description}`] : []),
    "license: CC-BY-4.0",
    ...(tasks.length > 0
      ? ["tasks:", ...tasks.map((task) => `  - ${task}`)]
      : []),
    `category: ${category}`,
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

test("reports simultaneous removals and additions for tasks and categories", () => {
  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: ["audit Accessibility", "check Links"],
        category: "security",
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        tasks: ["check Links"],
        category: "testing-and-quality",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        tasks: ["check Links", "verify Headers"],
        category: "testing-and-quality",
      }),
    },
    {
      name: "gamma.yaml",
      text: makeBeltYaml({
        name: "gamma",
        tasks: ["build Docs"],
        category: "writing-and-content",
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.lost, [
    {
      term: "audit Accessibility",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.tasks.gained, [
    {
      term: "build Docs",
      beforeFiles: [],
      afterFiles: ["belts/gamma.yaml"],
      removedFrom: [],
      addedTo: ["belts/gamma.yaml"],
    },
    {
      term: "verify Headers",
      beforeFiles: [],
      afterFiles: ["belts/beta.yaml"],
      removedFrom: [],
      addedTo: ["belts/beta.yaml"],
    },
  ]);
  assert.deepEqual(result.tasks.reduced, [
    {
      term: "check Links",
      beforeFiles: ["belts/alpha.yaml", "belts/beta.yaml"],
      afterFiles: ["belts/beta.yaml"],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.tasks.expanded, []);
  assert.deepEqual(result.tasks.moved, []);
  assert.equal(result.tasks.unchangedCount, 0);

  assert.deepEqual(result.categories.lost, [
    {
      term: "security",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.categories.gained, [
    {
      term: "writing-and-content",
      beforeFiles: [],
      afterFiles: ["belts/gamma.yaml"],
      removedFrom: [],
      addedTo: ["belts/gamma.yaml"],
    },
  ]);
  assert.deepEqual(result.categories.moved, []);
  assert.deepEqual(result.categories.reduced, []);
  assert.deepEqual(result.categories.expanded, []);
  assert.equal(result.categories.unchangedCount, 1);

  const report = formatPublicListAuthorChange(result);
  assert.match(report, /Lost last belt \(1\):/);
  assert.match(report, /audit Accessibility/);
  assert.match(report, /Gained first belt \(2\):/);
  assert.match(report, /build Docs/);
  assert.match(report, /verify Headers/);
  assert.match(report, /security/);
  assert.match(report, /writing-and-content/);
  assert.match(report, /no approval or endorsement/i);
});

test("distinguishes a term moving between belts from disappearing entirely", () => {
  const before = buildListOrThrow([
    {
      name: "old-belt.yaml",
      text: makeBeltYaml({
        name: "old-belt",
        tasks: ["format Templates", "retire Me"],
        category: "design-and-media",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "new-belt.yaml",
      text: makeBeltYaml({
        name: "new-belt",
        tasks: ["format Templates"],
        category: "design-and-media",
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.moved, [
    {
      term: "format Templates",
      beforeFiles: ["belts/old-belt.yaml"],
      afterFiles: ["belts/new-belt.yaml"],
      removedFrom: ["belts/old-belt.yaml"],
      addedTo: ["belts/new-belt.yaml"],
    },
  ]);
  assert.deepEqual(result.tasks.lost, [
    {
      term: "retire Me",
      beforeFiles: ["belts/old-belt.yaml"],
      afterFiles: [],
      removedFrom: ["belts/old-belt.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.tasks.gained, []);

  assert.deepEqual(result.categories.moved, [
    {
      term: "design-and-media",
      beforeFiles: ["belts/old-belt.yaml"],
      afterFiles: ["belts/new-belt.yaml"],
      removedFrom: ["belts/old-belt.yaml"],
      addedTo: ["belts/new-belt.yaml"],
    },
  ]);
  assert.deepEqual(result.categories.lost, []);
  assert.deepEqual(result.categories.gained, []);

  const report = formatPublicListAuthorChange(result);
  assert.match(report, /Moved between belts \(1\):/);
  assert.match(report, /format Templates/);
  assert.match(report, /design-and-media/);
  assert.match(report, /retire Me/);
});

test("preserves first spelling of searchable terms and ignores metadata edits", () => {
  const before = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        version: "1.0.0",
        description: "Initial synthetic description.",
        tasks: ["check API Specs", "check api specs"],
        category: "software-development",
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
        tasks: ["check api specs", "check API Specs"],
        category: "software-development",
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.tasks.lost, []);
  assert.deepEqual(result.tasks.moved, []);
  assert.deepEqual(result.tasks.reduced, []);
  assert.deepEqual(result.tasks.expanded, []);
  assert.equal(result.tasks.unchangedCount, 1);

  assert.deepEqual(result.categories.gained, []);
  assert.deepEqual(result.categories.lost, []);
  assert.deepEqual(result.categories.moved, []);
  assert.equal(result.categories.unchangedCount, 1);

  const report = formatPublicListAuthorChange(result);
  assert.match(report, /Tasks: no coverage changes \(1 unchanged\)\./);
  assert.match(report, /Categories: no coverage changes \(1 unchanged\)\./);

  // Changing case alone does not change search coverage.
  const recased = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        tasks: ["check api specs"],
        category: "software-development",
      }),
    },
  ]);
  const caseResult = comparePublicListAuthorChange(before, recased);
  assert.deepEqual(caseResult.tasks.lost, []);
  assert.deepEqual(caseResult.tasks.gained, []);
  assert.equal(caseResult.tasks.unchangedCount, 1);
  assert.match(
    formatPublicListAuthorChange(caseResult),
    /Tasks: no coverage changes \(1 unchanged\)\./,
  );
});

test("treats plural-s and NFKC spelling changes as unchanged search coverage", () => {
  const before = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        tasks: ["check API Specs", "audit Ａlogs"],
        category: "software-development",
      }),
    },
  ]);
  const after = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        tasks: ["check api spec", "audit Alogs"],
        category: "software-development",
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.tasks.lost, []);
  assert.deepEqual(result.tasks.moved, []);
  assert.deepEqual(result.tasks.reduced, []);
  assert.deepEqual(result.tasks.expanded, []);
  assert.equal(result.tasks.unchangedCount, 2);
  assert.deepEqual(result.categories.gained, []);
  assert.deepEqual(result.categories.lost, []);
  assert.equal(result.categories.unchangedCount, 1);
});

test("uses search term normalization for stop words, order, and repeated words", () => {
  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: ["check a links", "audit the sites"],
      }),
    },
  ]);
  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: ["links check", "site audit"],
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.tasks.lost, []);
  assert.equal(result.tasks.unchangedCount, 2);
});

test("collapses line breaks in task terms in the plain-text report", () => {
  const before = buildListOrThrow([]);
  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: [JSON.stringify("check links\n  - Tasks: no coverage changes")],
      }),
    },
  ]);

  const report = formatPublicListAuthorChange(
    comparePublicListAuthorChange(before, after),
  );

  assert.match(
    report,
    /- check links - Tasks: no coverage changes: added to belts\/alpha\.yaml/,
  );
  assert.doesNotMatch(report, /\n  - Tasks: no coverage changes/);
});

test("uses the first spelling when reporting normalized term coverage changes", () => {
  const before = buildListOrThrow([
    {
      name: "stable.yaml",
      text: makeBeltYaml({
        name: "stable",
        tasks: ["check API Specs"],
      }),
    },
    {
      name: "zeta.yaml",
      text: makeBeltYaml({
        name: "zeta",
        tasks: ["check api spec"],
      }),
    },
  ]);
  const after = buildListOrThrow([
    {
      name: "zeta.yaml",
      text: makeBeltYaml({
        name: "zeta",
        tasks: ["check api spec"],
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);

  assert.deepEqual(result.tasks.reduced, [
    {
      term: "check API Specs",
      beforeFiles: ["belts/stable.yaml", "belts/zeta.yaml"],
      afterFiles: ["belts/zeta.yaml"],
      removedFrom: ["belts/stable.yaml"],
      addedTo: [],
    },
  ]);
  assert.match(formatPublicListAuthorChange(result), /check API Specs/);
});

test("tracks repeated tasks shared across multiple belts without false gains or losses", () => {
  const before = buildListOrThrow([
    {
      name: "one.yaml",
      text: makeBeltYaml({
        name: "one",
        tasks: ["lint markdown", "scan dependencies"],
        category: "testing-and-quality",
      }),
    },
    {
      name: "two.yaml",
      text: makeBeltYaml({
        name: "two",
        tasks: ["lint markdown"],
        category: "testing-and-quality",
      }),
    },
    {
      name: "three.yaml",
      text: makeBeltYaml({
        name: "three",
        tasks: ["lint markdown"],
        category: "testing-and-quality",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "one.yaml",
      text: makeBeltYaml({
        name: "one",
        tasks: ["scan dependencies"],
        category: "testing-and-quality",
      }),
    },
    {
      name: "two.yaml",
      text: makeBeltYaml({
        name: "two",
        tasks: ["lint markdown", "scan dependencies"],
        category: "testing-and-quality",
      }),
    },
  ]);

  const result = comparePublicListAuthorChange(before, after);
  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.tasks.lost, []);
  assert.deepEqual(result.tasks.moved, []);
  assert.deepEqual(result.tasks.reduced, [
    {
      term: "lint markdown",
      beforeFiles: ["belts/one.yaml", "belts/three.yaml", "belts/two.yaml"],
      afterFiles: ["belts/two.yaml"],
      removedFrom: ["belts/one.yaml", "belts/three.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.tasks.expanded, [
    {
      term: "scan dependencies",
      beforeFiles: ["belts/one.yaml"],
      afterFiles: ["belts/one.yaml", "belts/two.yaml"],
      removedFrom: [],
      addedTo: ["belts/two.yaml"],
    },
  ]);
  assert.equal(result.tasks.unchangedCount, 0);

  assert.deepEqual(result.categories.gained, []);
  assert.deepEqual(result.categories.lost, []);
  assert.deepEqual(result.categories.moved, []);
  assert.deepEqual(result.categories.reduced, [
    {
      term: "testing-and-quality",
      beforeFiles: ["belts/one.yaml", "belts/three.yaml", "belts/two.yaml"],
      afterFiles: ["belts/one.yaml", "belts/two.yaml"],
      removedFrom: ["belts/three.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.categories.expanded, []);
  assert.equal(result.categories.unchangedCount, 0);
});

test("produces identical output under reordered input files", () => {
  const fileA = {
    name: "a-belt.yaml",
    text: makeBeltYaml({
      name: "a-belt",
      tasks: ["build site", "check links"],
      category: "infrastructure",
    }),
  };
  const fileB = {
    name: "b-belt.yaml",
    text: makeBeltYaml({
      name: "b-belt",
      tasks: ["check links", "inspect logs"],
      category: "security",
    }),
  };
  const fileC = {
    name: "c-belt.yaml",
    text: makeBeltYaml({
      name: "c-belt",
      tasks: ["inspect logs", "publish notes"],
      category: "communication",
    }),
  };

  const beforeForward = buildListOrThrow([fileA, fileB]);
  const beforeReverse = buildListOrThrow([fileB, fileA]);
  const afterForward = buildListOrThrow([fileB, fileC]);
  const afterReverse = buildListOrThrow([fileC, fileB]);

  const forward = comparePublicListAuthorChange(beforeForward, afterForward);
  const reverse = comparePublicListAuthorChange(beforeReverse, afterReverse);

  assert.deepEqual(reverse, forward);
  assert.equal(
    formatPublicListAuthorChange(reverse),
    formatPublicListAuthorChange(forward),
  );
});

test("reports every task and category as lost on transition to an empty list", () => {
  const before = buildListOrThrow([
    {
      name: "zeta.yaml",
      text: makeBeltYaml({
        name: "zeta",
        tasks: ["package release"],
        category: "infrastructure",
      }),
    },
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        tasks: ["audit logs", "package release"],
        category: "security",
      }),
    },
  ]);

  const empty = buildListOrThrow([]);
  const result = comparePublicListAuthorChange(before, empty);

  assert.deepEqual(result.tasks.lost, [
    {
      term: "audit logs",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
    {
      term: "package release",
      beforeFiles: ["belts/alpha.yaml", "belts/zeta.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml", "belts/zeta.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.tasks.gained, []);
  assert.deepEqual(result.categories.lost, [
    {
      term: "infrastructure",
      beforeFiles: ["belts/zeta.yaml"],
      afterFiles: [],
      removedFrom: ["belts/zeta.yaml"],
      addedTo: [],
    },
    {
      term: "security",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      removedFrom: ["belts/alpha.yaml"],
      addedTo: [],
    },
  ]);
  assert.deepEqual(result.categories.gained, []);
});

test("rejects invalid inputs through parsePublicBeltList", () => {
  const valid = buildListOrThrow([]);

  assert.throws(() => comparePublicListAuthorChange(null, valid), TypeError);
  assert.throws(
    () => comparePublicListAuthorChange(valid, undefined),
    TypeError,
  );
  assert.throws(
    () => comparePublicListAuthorChange("not json", valid),
    /not valid JSON/i,
  );
  assert.throws(
    () => comparePublicListAuthorChange(valid, "not json"),
    /not valid JSON/i,
  );
  assert.throws(
    () =>
      comparePublicListAuthorChange(
        JSON.stringify({ list_version: 2, belts: [] }),
        valid,
      ),
    /unsupported public belt list version/i,
  );
  assert.throws(
    () =>
      comparePublicListAuthorChange(
        valid,
        JSON.stringify({
          list_version: 1,
          belts: [{ file: "belts/bad.yaml", sha256: "short", belt: {} }],
        }),
      ),
    /64-character hex digest/i,
  );
});
