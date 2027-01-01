import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { CATEGORIES } from "../packages/core/src/index-entry.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import {
  comparePublicBeltListCategories,
  formatPublicListCategoryCoverage,
} from "../packages/core/src/public-list-category-coverage.ts";
import { explainPublicListChanges } from "../packages/core/src/public-list-change-explanation.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { comparePublicBeltListTaskCategoryIntersections } from "../packages/core/src/public-task-category-intersections.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const SHARED_TASK = "check links";
const SHARED_VERSION = "1.0.0";
const SHARED_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const CATEGORY_SET = new Set(CATEGORIES);

const ROTATION_CATEGORIES = [
  "documents-and-files",
  "security",
  "testing-and-quality",
];

function entryIdFor(file) {
  return `belt:${JSON.stringify(["public-list", file])}`;
}

function makeBeltYaml({ name, category, tasks = [SHARED_TASK] }) {
  assert.equal(
    CATEGORY_SET.has(category),
    true,
    `Expected valid existing category, got ${category}`,
  );
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${SHARED_VERSION}`,
    `description: Synthetic ${name} belt for category rotation check.`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}-skill`,
    "    repo: github.com/example-org/category-exchange",
    `    path: skills/${name}`,
    `    commit: ${SHARED_COMMIT}`,
    "",
  ].join("\n");
}

function makeFiles(specList) {
  return specList.map(({ name, category }) => ({
    name: `${name}.yaml`,
    text: makeBeltYaml({ name, category }),
  }));
}

function buildOrThrow(files) {
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok
      ? ""
      : result.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return result;
}

function memoryCache() {
  let saved;
  return {
    async read() {
      return saved;
    },
    async replace(text) {
      saved = text;
    },
  };
}

async function readBackEntries(serialized) {
  const parsed = parsePublicBeltList(serialized);
  const index = createPublicBeltIndex({
    url: INDEX_URL,
    file: memoryCache(),
    fetch: async () => new Response(serialized, { status: 200 }),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    parse: parsePublicBeltList,
  });
  const loaded = await index.get();
  assert.equal(loaded.from, "download");
  assert.equal(loaded.skipped, 0);
  assert.deepEqual(loaded.entries, parsed);
  return loaded.entries;
}

function categoryCounts(entries) {
  const counts = new Map();
  for (const entry of entries) {
    const category = entry.category?.value ?? null;
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  return Object.fromEntries(
    [...counts.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

function hitIds(entries, query) {
  return searchIndex(entries, { ...query, limit: 50 }).hits.map(
    (hit) => hit.id,
  );
}

function digestByFile(list) {
  return new Map(list.belts.map((entry) => [entry.file, entry.sha256]));
}

test("three-belt category rotation keeps totals stable while exposing exact membership and digest drift", async () => {
  for (const category of ROTATION_CATEGORIES) {
    assert.equal(CATEGORY_SET.has(category), true);
  }

  const beforeSpecs = [
    { name: "alpha-belt", category: "security" },
    { name: "beta-belt", category: "testing-and-quality" },
    { name: "gamma-belt", category: "documents-and-files" },
    { name: "delta-belt", category: "security" },
  ];

  // Rotate alpha, beta, and gamma through a 3-cycle while delta stays untouched
  // in "security" and shares the exact same task text, version, and skill pin.
  const afterSpecs = [
    { name: "alpha-belt", category: "testing-and-quality" },
    { name: "beta-belt", category: "documents-and-files" },
    { name: "gamma-belt", category: "security" },
    { name: "delta-belt", category: "security" },
  ];

  const beforeFiles = makeFiles(beforeSpecs);
  const afterFiles = makeFiles(afterSpecs);

  const beforeBuilt = buildOrThrow(beforeFiles);
  const afterBuilt = buildOrThrow(afterFiles);

  // Previous committed list is stale even though totals and task/version/pin stay identical.
  assert.equal(isListCurrent(beforeBuilt.text, afterBuilt.text), false);

  const beforeEntries = await readBackEntries(beforeBuilt.text);
  const afterEntries = await readBackEntries(afterBuilt.text);

  // Overall category counts remain unchanged.
  const expectedCounts = {
    "documents-and-files": 1,
    security: 2,
    "testing-and-quality": 1,
  };
  assert.deepEqual(categoryCounts(beforeEntries), expectedCounts);
  assert.deepEqual(categoryCounts(afterEntries), expectedCounts);

  // Category coverage report reflects the 3-cycle without reporting emptied/added categories.
  const coverage = comparePublicBeltListCategories(
    beforeBuilt.text,
    afterBuilt.text,
  );
  assert.deepEqual(coverage.emptied, []);
  assert.deepEqual(coverage.added, []);
  assert.equal(coverage.unchangedCount, 0);
  assert.deepEqual(coverage.uncategorized, {
    beforeFiles: [],
    afterFiles: [],
    entered: [],
    left: [],
  });

  const expectedChanged = [
    {
      category: "documents-and-files",
      beforeFiles: ["belts/gamma-belt.yaml"],
      afterFiles: ["belts/beta-belt.yaml"],
      entered: ["belts/beta-belt.yaml"],
      left: ["belts/gamma-belt.yaml"],
      lostLastBelt: false,
    },
    {
      category: "security",
      beforeFiles: ["belts/alpha-belt.yaml", "belts/delta-belt.yaml"],
      afterFiles: ["belts/delta-belt.yaml", "belts/gamma-belt.yaml"],
      entered: ["belts/gamma-belt.yaml"],
      left: ["belts/alpha-belt.yaml"],
      lostLastBelt: false,
    },
    {
      category: "testing-and-quality",
      beforeFiles: ["belts/beta-belt.yaml"],
      afterFiles: ["belts/alpha-belt.yaml"],
      entered: ["belts/alpha-belt.yaml"],
      left: ["belts/beta-belt.yaml"],
      lostLastBelt: false,
    },
  ];
  assert.deepEqual(coverage.changed, expectedChanged);

  assert.deepEqual(coverage.transitions, [
    {
      file: "belts/alpha-belt.yaml",
      kind: "moved-category",
      beforeCategory: "security",
      afterCategory: "testing-and-quality",
    },
    {
      file: "belts/beta-belt.yaml",
      kind: "moved-category",
      beforeCategory: "testing-and-quality",
      afterCategory: "documents-and-files",
    },
    {
      file: "belts/gamma-belt.yaml",
      kind: "moved-category",
      beforeCategory: "documents-and-files",
      afterCategory: "security",
    },
  ]);

  const summary = formatPublicListCategoryCoverage(coverage);
  assert.match(summary, /Changed categories \(3\):/);
  assert.match(summary, /moved from security to testing-and-quality/);
  assert.match(
    summary,
    /moved from testing-and-quality to documents-and-files/,
  );
  assert.match(summary, /moved from documents-and-files to security/);
  assert.doesNotMatch(summary, /belts\/delta-belt\.yaml/);
  assert.match(summary, /no approval or endorsement/i);

  // Task/category intersection report matches the same per-category file shifts.
  const intersections = comparePublicBeltListTaskCategoryIntersections(
    beforeBuilt.text,
    afterBuilt.text,
  );
  const expectedIntersections = expectedChanged.map((change) => ({
    task: SHARED_TASK,
    category: change.category,
    beforeFiles: change.beforeFiles,
    afterFiles: change.afterFiles,
    removedFrom: change.left,
    addedTo: change.entered,
  }));
  assert.deepEqual(intersections.removed, expectedIntersections);
  assert.deepEqual(intersections.added, expectedIntersections);

  // Compare both reports directly against actual searchable entries after serialization and readback.
  for (const change of expectedChanged) {
    const beforeExpectedIds = change.beforeFiles.map(entryIdFor).sort();
    const afterExpectedIds = change.afterFiles.map(entryIdFor).sort();

    assert.deepEqual(
      hitIds(beforeEntries, { filters: { category: change.category } }),
      beforeExpectedIds,
    );
    assert.deepEqual(
      hitIds(afterEntries, { filters: { category: change.category } }),
      afterExpectedIds,
    );
    assert.deepEqual(
      hitIds(beforeEntries, {
        text: SHARED_TASK,
        filters: { category: change.category },
      }),
      beforeExpectedIds,
    );
    assert.deepEqual(
      hitIds(afterEntries, {
        text: SHARED_TASK,
        filters: { category: change.category },
      }),
      afterExpectedIds,
    );
  }

  // Verify individual file digests and staleness explanation.
  const beforeDigests = digestByFile(beforeBuilt.list);
  const afterDigests = digestByFile(afterBuilt.list);

  for (const rotated of [
    "belts/alpha-belt.yaml",
    "belts/beta-belt.yaml",
    "belts/gamma-belt.yaml",
  ]) {
    assert.notEqual(beforeDigests.get(rotated), afterDigests.get(rotated));
  }
  assert.equal(
    beforeDigests.get("belts/delta-belt.yaml"),
    afterDigests.get("belts/delta-belt.yaml"),
  );

  const explanation = explainPublicListChanges(beforeBuilt.text, afterFiles);
  assert.equal(explanation.status, "changed");
  assert.deepEqual(explanation.added, []);
  assert.deepEqual(explanation.removed, []);
  assert.deepEqual(explanation.changed, [
    {
      file: "belts/alpha-belt.yaml",
      previousSha256: beforeDigests.get("belts/alpha-belt.yaml"),
      currentSha256: afterDigests.get("belts/alpha-belt.yaml"),
      sourceDigestChanged: true,
      beltChange: "metadata",
      previousVersion: SHARED_VERSION,
      currentVersion: SHARED_VERSION,
      sameVersion: true,
      pinChanged: false,
    },
    {
      file: "belts/beta-belt.yaml",
      previousSha256: beforeDigests.get("belts/beta-belt.yaml"),
      currentSha256: afterDigests.get("belts/beta-belt.yaml"),
      sourceDigestChanged: true,
      beltChange: "metadata",
      previousVersion: SHARED_VERSION,
      currentVersion: SHARED_VERSION,
      sameVersion: true,
      pinChanged: false,
    },
    {
      file: "belts/gamma-belt.yaml",
      previousSha256: beforeDigests.get("belts/gamma-belt.yaml"),
      currentSha256: afterDigests.get("belts/gamma-belt.yaml"),
      sourceDigestChanged: true,
      beltChange: "metadata",
      previousVersion: SHARED_VERSION,
      currentVersion: SHARED_VERSION,
      sameVersion: true,
      pinChanged: false,
    },
  ]);

  // Rebuild with reversed input file order to verify determinism.
  const beforeReversed = buildOrThrow([...beforeFiles].reverse());
  const afterReversed = buildOrThrow([...afterFiles].reverse());

  assert.equal(beforeReversed.text, beforeBuilt.text);
  assert.equal(afterReversed.text, afterBuilt.text);
  assert.equal(isListCurrent(beforeBuilt.text, beforeReversed.text), true);
  assert.equal(isListCurrent(afterBuilt.text, afterReversed.text), true);

  assert.deepEqual(
    comparePublicBeltListCategories(beforeReversed.text, afterReversed.text),
    coverage,
  );
  assert.equal(
    formatPublicListCategoryCoverage(
      comparePublicBeltListCategories(beforeReversed.text, afterReversed.text),
    ),
    summary,
  );
  assert.deepEqual(
    comparePublicBeltListTaskCategoryIntersections(
      beforeReversed.text,
      afterReversed.text,
    ),
    intersections,
  );
  assert.deepEqual(
    explainPublicListChanges(beforeReversed.text, [...afterFiles].reverse()),
    explanation,
  );
});

test("rejects malformed or unsupported list inputs without partial output", () => {
  const valid = buildOrThrow(
    makeFiles([{ name: "alpha-belt", category: "security" }]),
  ).text;
  const unsupported = JSON.stringify({ list_version: 2, belts: [] });

  assert.throws(
    () => comparePublicBeltListCategories(unsupported, valid),
    /unsupported public belt list version/i,
  );
  assert.throws(
    () => comparePublicBeltListTaskCategoryIntersections(unsupported, valid),
    /unsupported public belt list version/i,
  );
  assert.deepEqual(
    explainPublicListChanges(
      unsupported,
      makeFiles([{ name: "alpha-belt", category: "security" }]),
    ),
    {
      status: "invalid",
      message:
        "Previous public list is invalid: unsupported public belt list version: 2",
    },
  );
});
