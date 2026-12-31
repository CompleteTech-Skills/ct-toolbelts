import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  comparePublicBeltListCategories,
  formatPublicListCategoryCoverage,
} from "../packages/core/src/public-list-category-coverage.ts";

function makeBeltYaml({
  name,
  version = "1.0.0",
  tasks = ["check a website"],
  category,
  description,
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
    ...(category !== undefined
      ? [`category: ${JSON.stringify(category)}`]
      : []),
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

test("reports a category losing its last belt even when tasks remain covered elsewhere", () => {
  const before = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        category: "security",
        tasks: ["scan dependencies"],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        category: "testing-and-quality",
        tasks: ["scan dependencies"],
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "alpha.yaml",
      text: makeBeltYaml({
        name: "alpha",
        category: "testing-and-quality",
        tasks: ["scan dependencies"],
      }),
    },
    {
      name: "beta.yaml",
      text: makeBeltYaml({
        name: "beta",
        category: "testing-and-quality",
        tasks: ["scan dependencies"],
      }),
    },
  ]);

  const coverage = comparePublicBeltListCategories(before, after);

  assert.deepEqual(coverage.emptied, [
    {
      category: "security",
      beforeFiles: ["belts/alpha.yaml"],
      afterFiles: [],
      entered: [],
      left: ["belts/alpha.yaml"],
      lostLastBelt: true,
    },
  ]);
  assert.deepEqual(coverage.added, []);
  assert.deepEqual(coverage.changed, [
    {
      category: "testing-and-quality",
      beforeFiles: ["belts/beta.yaml"],
      afterFiles: ["belts/alpha.yaml", "belts/beta.yaml"],
      entered: ["belts/alpha.yaml"],
      left: [],
      lostLastBelt: false,
    },
  ]);
  assert.equal(coverage.unchangedCount, 0);
  assert.deepEqual(coverage.uncategorized, {
    beforeFiles: [],
    afterFiles: [],
    entered: [],
    left: [],
  });
  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/alpha.yaml",
      kind: "moved-category",
      beforeCategory: "security",
      afterCategory: "testing-and-quality",
    },
  ]);

  const summary = formatPublicListCategoryCoverage(coverage);
  assert.match(summary, /Categories that lost their last belt \(1\):/);
  assert.match(summary, /security: left belts\/alpha\.yaml/);
  assert.match(summary, /moved from security to testing-and-quality/);
  assert.match(summary, /no approval or endorsement/i);
});

test("detects simultaneous category swaps even when totals are unchanged", () => {
  const before = buildListOrThrow([
    {
      name: "first.yaml",
      text: makeBeltYaml({
        name: "first",
        category: "security",
      }),
    },
    {
      name: "second.yaml",
      text: makeBeltYaml({
        name: "second",
        category: "testing-and-quality",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "first.yaml",
      text: makeBeltYaml({
        name: "first",
        category: "testing-and-quality",
      }),
    },
    {
      name: "second.yaml",
      text: makeBeltYaml({
        name: "second",
        category: "security",
      }),
    },
  ]);

  const coverage = comparePublicBeltListCategories(before, after);

  assert.deepEqual(coverage.emptied, []);
  assert.deepEqual(coverage.added, []);
  assert.deepEqual(coverage.changed, [
    {
      category: "security",
      beforeFiles: ["belts/first.yaml"],
      afterFiles: ["belts/second.yaml"],
      entered: ["belts/second.yaml"],
      left: ["belts/first.yaml"],
      lostLastBelt: false,
    },
    {
      category: "testing-and-quality",
      beforeFiles: ["belts/second.yaml"],
      afterFiles: ["belts/first.yaml"],
      entered: ["belts/first.yaml"],
      left: ["belts/second.yaml"],
      lostLastBelt: false,
    },
  ]);
  assert.equal(coverage.unchangedCount, 0);
  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/first.yaml",
      kind: "moved-category",
      beforeCategory: "security",
      afterCategory: "testing-and-quality",
    },
    {
      file: "belts/second.yaml",
      kind: "moved-category",
      beforeCategory: "testing-and-quality",
      afterCategory: "security",
    },
  ]);
});

test("keeps free-text category labels distinct from missing fields", () => {
  const before = buildListOrThrow([
    {
      name: "known-to-free.yaml",
      text: makeBeltYaml({
        name: "known-to-free",
        category: "security",
      }),
    },
    {
      name: "free-to-known.yaml",
      text: makeBeltYaml({
        name: "free-to-known",
        category: "web-development",
      }),
    },
    {
      name: "free-to-free.yaml",
      text: makeBeltYaml({
        name: "free-to-free",
        category: "operations",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "known-to-free.yaml",
      text: makeBeltYaml({
        name: "known-to-free",
        category: "web-development",
      }),
    },
    {
      name: "free-to-known.yaml",
      text: makeBeltYaml({
        name: "free-to-known",
        category: "security",
      }),
    },
    {
      name: "free-to-free.yaml",
      text: makeBeltYaml({
        name: "free-to-free",
        category: "web-development",
      }),
    },
  ]);

  const coverage = comparePublicBeltListCategories(before, after);

  assert.deepEqual(coverage.uncategorized, {
    beforeFiles: [],
    afterFiles: [],
    entered: [],
    left: [],
  });
  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/free-to-free.yaml",
      kind: "changed-label",
      beforeCategory: "operations",
      afterCategory: "web-development",
    },
    {
      file: "belts/free-to-known.yaml",
      kind: "changed-label",
      beforeCategory: "web-development",
      afterCategory: "security",
    },
    {
      file: "belts/known-to-free.yaml",
      kind: "changed-label",
      beforeCategory: "security",
      afterCategory: "web-development",
    },
  ]);

  const summary = formatPublicListCategoryCoverage(coverage);
  assert.match(
    summary,
    /belts\/known-to-free\.yaml: category label changed from security to "web-development"/,
  );
  assert.doesNotMatch(summary, /category field missing/);
  assert.doesNotMatch(summary, /Without stated category:/);
});

test("quotes and escapes free-text labels in every transition line", () => {
  function changedLabelSummary(beforeCategory, afterCategory) {
    const before = buildListOrThrow([
      {
        name: "label.yaml",
        text: makeBeltYaml({ name: "label", category: beforeCategory }),
      },
    ]);
    const after = buildListOrThrow([
      {
        name: "label.yaml",
        text: makeBeltYaml({ name: "label", category: afterCategory }),
      },
    ]);
    return formatPublicListCategoryCoverage(
      comparePublicBeltListCategories(before, after),
    );
  }

  const first = changedLabelSummary("web", "mobile to desktop");
  const second = changedLabelSummary("web to mobile", "desktop");
  assert.notEqual(first, second);
  assert.match(
    first,
    /category label changed from "web" to "mobile to desktop"/,
  );
  assert.match(
    second,
    /category label changed from "web to mobile" to "desktop"/,
  );

  const multiline = changedLabelSummary("web", "mobile\ndesign");
  assert.match(
    multiline,
    /category label changed from "web" to "mobile\\ndesign"/,
  );
  assert.equal(multiline.split("\n").length, 4);
  assert.doesNotMatch(multiline, /^design$/m);

  const escaped = changedLabelSummary("web", 'mobile "desktop"\\screen');
  assert.match(
    escaped,
    /category label changed from "web" to "mobile \\"desktop\\"\\\\screen"/,
  );
});

test("keeps explicit other category separate from missing category and distinguishes newly missing field", () => {
  const before = buildListOrThrow([
    {
      name: "moved-to-other.yaml",
      text: makeBeltYaml({
        name: "moved-to-other",
        category: "security",
      }),
    },
    {
      name: "dropped-field.yaml",
      text: makeBeltYaml({
        name: "dropped-field",
        category: "other",
      }),
    },
    {
      name: "already-missing.yaml",
      text: makeBeltYaml({
        name: "already-missing",
        category: undefined,
      }),
    },
    {
      name: "newly-assigned.yaml",
      text: makeBeltYaml({
        name: "newly-assigned",
        category: undefined,
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "moved-to-other.yaml",
      text: makeBeltYaml({
        name: "moved-to-other",
        category: "other",
      }),
    },
    {
      name: "dropped-field.yaml",
      text: makeBeltYaml({
        name: "dropped-field",
        category: undefined,
      }),
    },
    {
      name: "already-missing.yaml",
      text: makeBeltYaml({
        name: "already-missing",
        category: undefined,
      }),
    },
    {
      name: "newly-assigned.yaml",
      text: makeBeltYaml({
        name: "newly-assigned",
        category: "infrastructure",
      }),
    },
  ]);

  const coverage = comparePublicBeltListCategories(before, after);

  assert.deepEqual(coverage.emptied, [
    {
      category: "security",
      beforeFiles: ["belts/moved-to-other.yaml"],
      afterFiles: [],
      entered: [],
      left: ["belts/moved-to-other.yaml"],
      lostLastBelt: true,
    },
  ]);
  assert.deepEqual(coverage.added, [
    {
      category: "infrastructure",
      beforeFiles: [],
      afterFiles: ["belts/newly-assigned.yaml"],
      entered: ["belts/newly-assigned.yaml"],
      left: [],
      lostLastBelt: false,
    },
  ]);
  assert.deepEqual(coverage.changed, [
    {
      category: "other",
      beforeFiles: ["belts/dropped-field.yaml"],
      afterFiles: ["belts/moved-to-other.yaml"],
      entered: ["belts/moved-to-other.yaml"],
      left: ["belts/dropped-field.yaml"],
      lostLastBelt: false,
    },
  ]);
  assert.deepEqual(coverage.uncategorized, {
    beforeFiles: ["belts/already-missing.yaml", "belts/newly-assigned.yaml"],
    afterFiles: ["belts/already-missing.yaml", "belts/dropped-field.yaml"],
    entered: ["belts/dropped-field.yaml"],
    left: ["belts/newly-assigned.yaml"],
  });
  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/dropped-field.yaml",
      kind: "became-missing",
      beforeCategory: "other",
      afterCategory: null,
    },
    {
      file: "belts/moved-to-other.yaml",
      kind: "moved-category",
      beforeCategory: "security",
      afterCategory: "other",
    },
    {
      file: "belts/newly-assigned.yaml",
      kind: "assigned-category",
      beforeCategory: null,
      afterCategory: "infrastructure",
    },
  ]);

  const summary = formatPublicListCategoryCoverage(coverage);
  assert.match(summary, /Without stated category:/);
  assert.match(summary, /category field missing \(was other\)/);
  assert.match(summary, /moved from security to other/);
  assert.match(summary, /assigned infrastructure \(was missing\)/);
});

test("tracks removed and added files separately from missing category field", () => {
  const before = buildListOrThrow([
    {
      name: "kept.yaml",
      text: makeBeltYaml({
        name: "kept",
        category: "data-and-analysis",
      }),
    },
    {
      name: "gone-categorized.yaml",
      text: makeBeltYaml({
        name: "gone-categorized",
        category: "communication",
      }),
    },
    {
      name: "gone-missing.yaml",
      text: makeBeltYaml({
        name: "gone-missing",
        category: undefined,
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "kept.yaml",
      text: makeBeltYaml({
        name: "kept",
        category: "data-and-analysis",
      }),
    },
    {
      name: "new-missing.yaml",
      text: makeBeltYaml({
        name: "new-missing",
        category: undefined,
      }),
    },
  ]);

  const coverage = comparePublicBeltListCategories(before, after);

  assert.deepEqual(coverage.emptied, [
    {
      category: "communication",
      beforeFiles: ["belts/gone-categorized.yaml"],
      afterFiles: [],
      entered: [],
      left: ["belts/gone-categorized.yaml"],
      lostLastBelt: true,
    },
  ]);
  assert.deepEqual(coverage.added, []);
  assert.deepEqual(coverage.changed, []);
  assert.equal(coverage.unchangedCount, 1);
  assert.deepEqual(coverage.uncategorized, {
    beforeFiles: ["belts/gone-missing.yaml"],
    afterFiles: ["belts/new-missing.yaml"],
    entered: ["belts/new-missing.yaml"],
    left: ["belts/gone-missing.yaml"],
  });
  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/gone-categorized.yaml",
      kind: "removed",
      beforeCategory: "communication",
      afterCategory: null,
    },
    {
      file: "belts/gone-missing.yaml",
      kind: "removed",
      beforeCategory: null,
      afterCategory: null,
    },
    {
      file: "belts/new-missing.yaml",
      kind: "added",
      beforeCategory: null,
      afterCategory: null,
    },
  ]);

  const summary = formatPublicListCategoryCoverage(coverage);
  assert.match(
    summary,
    /belts\/gone-categorized\.yaml: removed \(was communication\)/,
  );
  assert.match(summary, /belts\/gone-missing\.yaml: removed \(was missing\)/);
  assert.match(summary, /belts\/new-missing\.yaml: added \(category missing\)/);
});

test("produces stable results under reordered input files and reordered list arrays", () => {
  const fileA = {
    name: "a-belt.yaml",
    text: makeBeltYaml({
      name: "a-belt",
      category: "security",
    }),
  };
  const fileB = {
    name: "b-belt.yaml",
    text: makeBeltYaml({
      name: "b-belt",
      category: "other",
    }),
  };
  const fileC = {
    name: "c-belt.yaml",
    text: makeBeltYaml({
      name: "c-belt",
      category: undefined,
    }),
  };

  const beforeForward = buildListOrThrow([fileA, fileB]);
  const beforeReverse = buildListOrThrow([fileB, fileA]);
  const afterForward = buildListOrThrow([fileB, fileC]);

  const reorderedAfterObj = JSON.parse(afterForward);
  reorderedAfterObj.belts = [...reorderedAfterObj.belts].reverse();
  const afterManualReverse = `${JSON.stringify(reorderedAfterObj, null, 2)}\n`;

  const forward = comparePublicBeltListCategories(beforeForward, afterForward);
  const reverse = comparePublicBeltListCategories(
    beforeReverse,
    afterManualReverse,
  );

  assert.deepEqual(reverse, forward);
  assert.equal(
    formatPublicListCategoryCoverage(reverse),
    formatPublicListCategoryCoverage(forward),
  );
});

test("reports no changes for a metadata-only update and keeps inputs unchanged", async () => {
  const before = buildListOrThrow([
    {
      name: "steady.yaml",
      text: makeBeltYaml({
        name: "steady",
        version: "1.0.0",
        description: "First synthetic description.",
        category: "writing-and-content",
      }),
    },
  ]);

  const after = buildListOrThrow([
    {
      name: "steady.yaml",
      text: makeBeltYaml({
        name: "steady",
        version: "1.2.0",
        description: "Updated synthetic description.",
        category: "writing-and-content",
      }),
    },
  ]);

  const tempDir = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "ct-cat-cov-")),
  );
  try {
    const beforeSnapshot = before;
    const afterSnapshot = after;
    const coverage = comparePublicBeltListCategories(before, after);

    assert.equal(before, beforeSnapshot);
    assert.equal(after, afterSnapshot);
    assert.deepEqual(coverage.emptied, []);
    assert.deepEqual(coverage.added, []);
    assert.deepEqual(coverage.changed, []);
    assert.equal(coverage.unchangedCount, 1);
    assert.deepEqual(coverage.transitions, []);
    assert.deepEqual(await readdir(tempDir), []);

    const summary = formatPublicListCategoryCoverage(coverage);
    assert.match(summary, /No category coverage changes \(1 unchanged\)\./);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("rejects invalid public belt lists without returning partial results", () => {
  const valid = buildListOrThrow([
    {
      name: "ok.yaml",
      text: makeBeltYaml({
        name: "ok",
        category: "security",
      }),
    },
  ]);

  assert.throws(() => comparePublicBeltListCategories("not json", valid));
  assert.throws(() => comparePublicBeltListCategories(valid, "not json"));
  assert.throws(
    () =>
      comparePublicBeltListCategories(
        JSON.stringify({ list_version: 2, belts: [] }),
        valid,
      ),
    /unsupported public belt list version/i,
  );
  assert.throws(() => comparePublicBeltListCategories(null, valid));
  assert.throws(() => comparePublicBeltListCategories(valid, undefined));

  const duplicate = JSON.parse(valid);
  duplicate.belts = [
    duplicate.belts[0],
    {
      ...duplicate.belts[0],
      file: "belts/OK.yaml",
    },
  ];
  assert.throws(
    () => comparePublicBeltListCategories(valid, JSON.stringify(duplicate)),
    /duplicates another belt ignoring case/i,
  );
});
