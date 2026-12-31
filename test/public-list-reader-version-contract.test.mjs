import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { searchIndex } from "../packages/core/src/index-search.ts";
import { checkPublicBeltIndex } from "../packages/core/src/public-belt-file.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { nodeCacheFile } from "../packages/core/src/search-cache.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const BASE_TIME_MS = Date.parse("2026-12-30T12:00:00.000Z");

function skillBeltFile({
  name,
  formatVersion = 1,
  version = "1.0.0",
  description,
  tasks,
  category = "testing-and-quality",
  commit = COMMIT_A,
}) {
  const lines = [
    `format_version: ${formatVersion}`,
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${name}`,
    `    commit: ${commit}`,
  ];
  return { name: `${name}.yaml`, text: `${lines.join("\n")}\n` };
}

function toolBeltFile({
  name,
  formatVersion = 1,
  version = "1.0.0",
  description,
  tasks,
  category = "software-development",
}) {
  const lines = [
    `format_version: ${formatVersion}`,
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: tool",
    `    server: ${name}-server`,
    `    package: npm:@example-org/${name}-tools@${version}`,
    "    tools:",
    "      - name: check_links",
    `        fingerprint: ${FINGERPRINT}`,
  ];
  return { name: `${name}.yaml`, text: `${lines.join("\n")}\n` };
}

function rev1Files() {
  return [
    skillBeltFile({
      name: "alpha-audit",
      version: "1.0.0",
      description: "Audit release checklists before deployment.",
      tasks: ["audit release checklists"],
      category: "testing-and-quality",
      commit: COMMIT_A,
    }),
    skillBeltFile({
      name: "bravo-docs",
      version: "1.2.0",
      description: "Review documentation clarity and links.",
      tasks: ["review documentation clarity"],
      category: "documentation",
      commit: COMMIT_B,
    }),
    toolBeltFile({
      name: "charlie-links",
      version: "0.4.0",
      description: "Validate static site hyperlinks.",
      tasks: ["validate static hyperlinks"],
      category: "software-development",
    }),
  ];
}

function rev2Files() {
  return [
    skillBeltFile({
      name: "alpha-audit",
      version: "2.0.0",
      description: "Plan staged deployment rollouts safely.",
      tasks: ["plan staged rollouts"],
      category: "testing-and-quality",
      commit: COMMIT_A,
    }),
    toolBeltFile({
      name: "charlie-links",
      version: "0.4.0",
      description: "Validate static site hyperlinks.",
      tasks: ["validate static hyperlinks"],
      category: "software-development",
    }),
    skillBeltFile({
      name: "delta-perf",
      version: "1.0.0",
      description: "Benchmark service startup latency.",
      tasks: ["benchmark startup latency"],
      category: "software-development",
      commit: COMMIT_B,
    }),
  ];
}

function searchNames(entries, query) {
  const result = searchIndex(entries, query);
  const nameById = new Map(entries.map((entry) => [entry.id, entry.name]));
  return result.hits.map((hit) => nameById.get(hit.id)).sort();
}

async function withTempCacheDir(t) {
  const temp = await mkdtemp(
    path.join(os.tmpdir(), "public-list-version-contract-"),
  );
  const root = await realpath(temp);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function fileExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch (error) {
    if (error && error.code === "ENOENT") return false;
    throw error;
  }
}

function makeIndex(cachePath, fetchImpl, nowMsRef, keepMs = 60_000) {
  return createPublicBeltIndex({
    url: INDEX_URL,
    file: nodeCacheFile(cachePath),
    fetch: fetchImpl,
    now: () => new Date(nowMsRef.value),
    keepMs,
    parse: parsePublicBeltList,
  });
}

test("supported version 1 list passes producer, folder check, public index, and offline search", async (t) => {
  const root = await withTempCacheDir(t);
  const cachePath = path.join(root, "public-index-cache.json");
  const nowMs = { value: BASE_TIME_MS };

  const files = rev1Files();
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  assert.equal(built.list.list_version, 1);
  assert.equal(built.list.belts.length, 3);
  assert.ok(built.list.belts.every((entry) => entry.belt.format_version === 1));

  const beltNames = new Set(files.map((file) => file.name));
  assert.equal(checkPublicBeltIndex(built.text, beltNames), true);

  let fetchCount = 0;
  const index = makeIndex(
    cachePath,
    async () => {
      fetchCount += 1;
      return new Response(built.text, { status: 200 });
    },
    nowMs,
  );

  const loaded = await index.get();
  assert.equal(loaded.from, "download");
  assert.equal(loaded.skipped, 0);
  assert.equal(fetchCount, 1);
  assert.deepEqual(loaded.entries.map((entry) => entry.name).sort(), [
    "alpha-audit",
    "bravo-docs",
    "charlie-links",
  ]);

  assert.deepEqual(
    searchNames(loaded.entries, {
      filters: { kind: "belt", task: "audit release checklists" },
    }),
    ["alpha-audit"],
  );
  assert.deepEqual(
    searchNames(loaded.entries, { text: "documentation clarity" }),
    ["bravo-docs"],
  );
  assert.deepEqual(
    searchNames(loaded.entries, {
      filters: { category: "software-development" },
    }),
    ["charlie-links"],
  );

  // Reopen offline on a fresh reader instance and confirm every belt stays searchable.
  let offlineFetches = 0;
  const reopened = makeIndex(
    cachePath,
    async () => {
      offlineFetches += 1;
      throw new Error("network disabled");
    },
    nowMs,
  );
  nowMs.value += 5_000;
  const saved = await reopened.get();
  assert.equal(saved.from, "saved");
  assert.equal(saved.skipped, 0);
  assert.equal(offlineFetches, 0);
  assert.deepEqual(saved.entries, loaded.entries);
  assert.deepEqual(searchNames(saved.entries, { text: "static hyperlinks" }), [
    "charlie-links",
  ]);
});

test("unsupported list_version is rejected with diagnostics and preserves the previous usable snapshot", async (t) => {
  const root = await withTempCacheDir(t);
  const seededCachePath = path.join(root, "seeded-cache.json");
  const emptyCachePath = path.join(root, "empty-cache.json");
  const nowMs = { value: BASE_TIME_MS };

  const files = rev1Files();
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  const beltNames = new Set(files.map((file) => file.name));
  const baseEnvelope = JSON.parse(built.text);

  let body = built.text;
  const seededIndex = makeIndex(
    seededCachePath,
    async () => new Response(body, { status: 200 }),
    nowMs,
  );
  const baseline = await seededIndex.get();
  assert.equal(baseline.from, "download");
  assert.equal(baseline.entries.length, 3);
  const savedBefore = await readFile(seededCachePath, "utf8");

  const cases = [
    {
      label: "future version 2",
      payload: { ...baseEnvelope, list_version: 2 },
      diagnostic: /unsupported public belt list version:\s*2/i,
    },
    {
      label: "zero version",
      payload: { ...baseEnvelope, list_version: 0 },
      diagnostic: /unsupported public belt list version:\s*0/i,
    },
    {
      label: "string version",
      payload: { ...baseEnvelope, list_version: "1" },
      diagnostic: /unsupported public belt list version:\s*1/i,
    },
    {
      label: "null version",
      payload: { ...baseEnvelope, list_version: null },
      diagnostic: /unsupported public belt list version:\s*null/i,
    },
    {
      label: "missing version",
      payload: { belts: baseEnvelope.belts },
      diagnostic: /list_version is required/i,
    },
  ];

  for (const variant of cases) {
    const text = `${JSON.stringify(variant.payload, null, 2)}\n`;

    // Folder index validator rejects every unsupported or missing list_version.
    assert.equal(
      checkPublicBeltIndex(text, beltNames),
      false,
      `checkPublicBeltIndex should reject ${variant.label}`,
    );

    // Direct search-entry parser rejects with a clear diagnostic.
    assert.throws(
      () => parsePublicBeltList(text),
      (error) =>
        error instanceof TypeError && variant.diagnostic.test(error.message),
      `parsePublicBeltList should reject ${variant.label}`,
    );

    // Seeded public index reader preserves the previous snapshot byte-for-byte.
    nowMs.value += 1_000;
    body = text;
    const stale = await seededIndex.get({ refresh: true });
    assert.equal(stale.from, "stale", variant.label);
    assert.equal(stale.fetchedAt, baseline.fetchedAt, variant.label);
    assert.equal(stale.skipped, 0, variant.label);
    assert.deepEqual(stale.entries, baseline.entries, variant.label);
    assert.deepEqual(
      searchNames(stale.entries, { text: "documentation clarity" }),
      ["bravo-docs"],
    );
    assert.equal(
      await readFile(seededCachePath, "utf8"),
      savedBefore,
      `cache file must stay unchanged for ${variant.label}`,
    );

    // Uncached public index reader surfaces the rejection diagnostic and writes nothing.
    const uncached = makeIndex(
      emptyCachePath,
      async () => new Response(text, { status: 200 }),
      nowMs,
    );
    await assert.rejects(
      uncached.get(),
      (error) =>
        error instanceof Error &&
        /Public belt index is unavailable:/i.test(error.message) &&
        variant.diagnostic.test(error.message),
      `uncached reader should reject ${variant.label}`,
    );
    assert.equal(
      await fileExists(emptyCachePath),
      false,
      `uncached failure must not create cache file for ${variant.label}`,
    );
  }
});

test("producer and offline reader both reject unsupported individual belt format_version without partial replacement", async (t) => {
  const root = await withTempCacheDir(t);
  const seededCachePath = path.join(root, "seeded-cache.json");
  const emptyCachePath = path.join(root, "empty-cache.json");
  const nowMs = { value: BASE_TIME_MS };

  // Producer boundary: buildBeltList rejects unsupported belt format_version directly.
  for (const badVersion of [2, 0, '"1"']) {
    const failed = buildBeltList([
      skillBeltFile({
        name: "alpha-audit",
        formatVersion: 1,
        description: "Valid belt.",
        tasks: ["audit release checklists"],
      }),
      skillBeltFile({
        name: "bravo-docs",
        formatVersion: badVersion,
        description: "Unsupported format version belt.",
        tasks: ["review documentation clarity"],
      }),
    ]);
    assert.equal(failed.ok, false);
    assert.ok(
      failed.problems.some(
        (problem) =>
          problem.file === "belts/bravo-docs.yaml" &&
          /format_version/i.test(problem.message),
      ),
      `buildBeltList should report format_version error for ${badVersion}`,
    );
  }

  // Reader boundary: list_version remains 1 while a single belt's format_version varies.
  const files = rev1Files();
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  const beltNames = new Set(files.map((file) => file.name));
  const baseEnvelope = JSON.parse(built.text);

  let body = built.text;
  const seededIndex = makeIndex(
    seededCachePath,
    async () => new Response(body, { status: 200 }),
    nowMs,
  );
  const baseline = await seededIndex.get();
  assert.equal(baseline.from, "download");
  assert.equal(baseline.entries.length, 3);
  const savedBefore = await readFile(seededCachePath, "utf8");

  const makeMutatedList = (mutateBelt) => {
    const belts = structuredClone(baseEnvelope.belts);
    mutateBelt(belts[1].belt);
    return `${JSON.stringify({ list_version: 1, belts }, null, 2)}\n`;
  };

  const cases = [
    {
      label: "belt format_version 2",
      text: makeMutatedList((belt) => {
        belt.format_version = 2;
      }),
      diagnostic: /belts\[1\]\.belt is invalid:.*format_version/i,
    },
    {
      label: "belt format_version 0",
      text: makeMutatedList((belt) => {
        belt.format_version = 0;
      }),
      diagnostic: /belts\[1\]\.belt is invalid:.*format_version/i,
    },
    {
      label: 'belt format_version "1"',
      text: makeMutatedList((belt) => {
        belt.format_version = "1";
      }),
      diagnostic: /belts\[1\]\.belt is invalid:.*format_version/i,
    },
    {
      label: "belt format_version null",
      text: makeMutatedList((belt) => {
        belt.format_version = null;
      }),
      diagnostic: /belts\[1\]\.belt is invalid:.*format_version/i,
    },
    {
      label: "missing belt format_version",
      text: makeMutatedList((belt) => {
        delete belt.format_version;
      }),
      diagnostic: /belts\[1\]\.belt is invalid:.*format_version/i,
    },
  ];

  for (const variant of cases) {
    // checkPublicBeltIndex only checks the envelope and file names, not belt bodies.
    assert.equal(
      checkPublicBeltIndex(variant.text, beltNames),
      true,
      `envelope check should pass when list_version is 1 (${variant.label})`,
    );

    // parsePublicBeltList rejects the whole list rather than dropping the bad belt.
    assert.throws(
      () => parsePublicBeltList(variant.text),
      (error) =>
        error instanceof TypeError && variant.diagnostic.test(error.message),
      `parsePublicBeltList should reject ${variant.label}`,
    );

    // Seeded public index keeps all 3 previous belts instead of storing a 2-belt list.
    nowMs.value += 1_000;
    body = variant.text;
    const stale = await seededIndex.get({ refresh: true });
    assert.equal(stale.from, "stale", variant.label);
    assert.equal(stale.fetchedAt, baseline.fetchedAt, variant.label);
    assert.equal(stale.skipped, 0, variant.label);
    assert.equal(stale.entries.length, 3, variant.label);
    assert.deepEqual(stale.entries, baseline.entries, variant.label);
    assert.deepEqual(
      searchNames(stale.entries, { text: "documentation clarity" }),
      ["bravo-docs"],
    );
    assert.equal(
      await readFile(seededCachePath, "utf8"),
      savedBefore,
      `cache file must stay unchanged for ${variant.label}`,
    );

    // Uncached reader reports the boundary diagnostic and writes no cache file.
    const uncached = makeIndex(
      emptyCachePath,
      async () => new Response(variant.text, { status: 200 }),
      nowMs,
    );
    await assert.rejects(
      uncached.get(),
      (error) =>
        error instanceof Error &&
        /Public belt index is unavailable:/i.test(error.message) &&
        variant.diagnostic.test(error.message),
      `uncached reader should reject ${variant.label}`,
    );
    assert.equal(
      await fileExists(emptyCachePath),
      false,
      `uncached failure must not create cache file for ${variant.label}`,
    );
  }
});

test("reader recovers cleanly with a newer supported revision after version rejections", async (t) => {
  const root = await withTempCacheDir(t);
  const cachePath = path.join(root, "recovery-cache.json");
  const nowMs = { value: BASE_TIME_MS };

  const rev1 = buildBeltList(rev1Files());
  const rev2 = buildBeltList(rev2Files());
  assert.equal(rev1.ok, true);
  assert.equal(rev2.ok, true);

  let body = rev1.text;
  const index = makeIndex(
    cachePath,
    async () => new Response(body, { status: 200 }),
    nowMs,
  );

  const initial = await index.get();
  assert.equal(initial.from, "download");
  assert.deepEqual(initial.entries.map((entry) => entry.name).sort(), [
    "alpha-audit",
    "bravo-docs",
    "charlie-links",
  ]);
  const savedAfterRev1 = await readFile(cachePath, "utf8");

  // Unsupported list_version keeps rev1 intact.
  const badListEnvelope = { ...JSON.parse(rev1.text), list_version: 2 };
  body = `${JSON.stringify(badListEnvelope, null, 2)}\n`;
  nowMs.value += 1_000;
  const afterBadList = await index.get({ refresh: true });
  assert.equal(afterBadList.from, "stale");
  assert.equal(afterBadList.fetchedAt, initial.fetchedAt);
  assert.equal(await readFile(cachePath, "utf8"), savedAfterRev1);

  // Unsupported individual belt format_version keeps rev1 intact.
  const badBeltEnvelope = JSON.parse(rev1.text);
  badBeltEnvelope.belts[1].belt.format_version = 2;
  body = `${JSON.stringify(badBeltEnvelope, null, 2)}\n`;
  nowMs.value += 1_000;
  const afterBadBelt = await index.get({ refresh: true });
  assert.equal(afterBadBelt.from, "stale");
  assert.equal(afterBadBelt.fetchedAt, initial.fetchedAt);
  assert.equal(await readFile(cachePath, "utf8"), savedAfterRev1);

  // Supported revision 2 recovers and replaces the cached snapshot.
  body = rev2.text;
  nowMs.value += 1_000;
  const recovered = await index.get({ refresh: true });
  assert.equal(recovered.from, "download");
  assert.equal(recovered.skipped, 0);
  assert.notEqual(recovered.fetchedAt, initial.fetchedAt);
  assert.deepEqual(recovered.entries.map((entry) => entry.name).sort(), [
    "alpha-audit",
    "charlie-links",
    "delta-perf",
  ]);
  assert.notEqual(await readFile(cachePath, "utf8"), savedAfterRev1);

  // Search reflects the recovered revision completely.
  assert.deepEqual(
    searchNames(recovered.entries, {
      filters: { kind: "belt", task: "audit release checklists" },
    }),
    [],
  );
  assert.deepEqual(
    searchNames(recovered.entries, {
      filters: { kind: "belt", task: "plan staged rollouts" },
    }),
    ["alpha-audit"],
  );
  assert.deepEqual(
    searchNames(recovered.entries, { text: "documentation clarity" }),
    [],
  );
  assert.deepEqual(
    searchNames(recovered.entries, { text: "benchmark startup latency" }),
    ["delta-perf"],
  );
  assert.deepEqual(
    searchNames(recovered.entries, { text: "static hyperlinks" }),
    ["charlie-links"],
  );

  // Offline reopen after recovery serves rev2 without fetching.
  let offlineFetches = 0;
  const reopened = makeIndex(
    cachePath,
    async () => {
      offlineFetches += 1;
      throw new Error("network disabled");
    },
    nowMs,
  );
  nowMs.value += 2_000;
  const savedAfterRecovery = await reopened.get();
  assert.equal(savedAfterRecovery.from, "saved");
  assert.equal(offlineFetches, 0);
  assert.deepEqual(savedAfterRecovery.entries, recovered.entries);
});
