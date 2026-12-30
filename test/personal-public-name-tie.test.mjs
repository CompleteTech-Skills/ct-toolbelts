import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const SHARED_NAME = "release-kit";
const NOW = new Date("2026-12-30T12:00:00.000Z");

const COMMIT_SAVED = "111111111111111111111111111111111111111a";
const COMMIT_IMPORTED = "222222222222222222222222222222222222222b";
const COMMIT_PUBLIC = "333333333333333333333333333333333333333c";

const FINGERPRINT_SAVED = "sha256:" + "1".repeat(64);
const FINGERPRINT_IMPORTED = "sha256:" + "2".repeat(64);
const FINGERPRINT_PUBLIC = "sha256:" + "3".repeat(64);

const SAVED_TASKS = ["audit dependencies", "check license headers"];
const IMPORTED_TASKS = ["audit dependencies", "generate changelog"];
const PUBLIC_TASKS = ["optimize bundle size", "verify image alt text"];

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function beltYaml({
  name = SHARED_NAME,
  version,
  description,
  tasks,
  category = "testing-and-quality",
  skillName,
  repo = "github.com/example-org/sample-skills",
  commit,
  server,
  pkg,
  toolName,
  fingerprint,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${repo}`,
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${server}`,
    `    package: ${pkg}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
    "",
  ].join("\n");
}

function makeSavedYaml() {
  return beltYaml({
    version: "1.4.0",
    description: "Personal saved release audit helpers.",
    tasks: SAVED_TASKS,
    skillName: "saved-dep-audit",
    commit: COMMIT_SAVED,
    server: "saved-audit-tools",
    pkg: "npm:@example-org/saved-audit-tools@1.4.0",
    toolName: "scan_licenses",
    fingerprint: FINGERPRINT_SAVED,
  });
}

function makeImportedYaml() {
  return beltYaml({
    version: "2.1.0",
    description: "Personal imported release notes helpers.",
    tasks: IMPORTED_TASKS,
    skillName: "imported-changelog",
    commit: COMMIT_IMPORTED,
    server: "imported-notes-tools",
    pkg: "npm:@example-org/imported-notes-tools@2.1.0",
    toolName: "build_notes",
    fingerprint: FINGERPRINT_IMPORTED,
  });
}

function makePublicYaml() {
  return beltYaml({
    version: "0.9.0",
    description: "Unrelated public web polish helpers.",
    tasks: PUBLIC_TASKS,
    category: "software-development",
    skillName: "public-bundle-check",
    commit: COMMIT_PUBLIC,
    server: "public-web-tools",
    pkg: "npm:@example-org/public-web-tools@0.9.0",
    toolName: "check_alt_text",
    fingerprint: FINGERPRINT_PUBLIC,
  });
}

function makeMemoryCache(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function buildPublicFixture() {
  const built = buildBeltList([
    { name: `${SHARED_NAME}.yaml`, text: makePublicYaml() },
  ]);
  assert.equal(built.ok, true);
  return built;
}

async function setupFixture(t, { includeImported = false } = {}) {
  const rawTemp = await mkdtemp(path.join(tmpdir(), "ct-name-tie-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root: tempRoot,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });

  const savedPut = await library.put(makeSavedYaml(), "saved");
  assert.equal(savedPut.status, "stored");

  let importedPut;
  if (includeImported) {
    importedPut = await library.put(makeImportedYaml(), "imported");
    assert.equal(importedPut.status, "stored");
  }

  const publicBuilt = buildPublicFixture();
  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      return new Response(publicBuilt.text, { status: 200 });
    },
  });

  const listing = await library.list();
  return {
    library,
    listing,
    publicBuilt,
    publicIndex,
    savedPut,
    importedPut,
    getFetchCalls: () => fetchCalls,
  };
}

function makeOfflinePublicIndex(reason = "network offline") {
  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache("not-json"),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      throw new Error(reason);
    },
  });
  return { publicIndex, getFetchCalls: () => fetchCalls };
}

test("same display name: saved belt covering all needs is recommended and resolves to saved items", async (t) => {
  const { library, listing, publicBuilt, publicIndex, getFetchCalls } =
    await setupFixture(t);

  const result = await discoverBelts({
    needs: SAVED_TASKS,
    library,
    publicIndex,
  });

  assert.equal(getFetchCalls(), 1);
  assert.equal(result.next, "offer-belt");
  assert.equal(result.publicUnavailable, false);
  assert.equal(result.publicData.status, "download");
  assert.equal(result.matches.length, 1);

  const top = result.matches[0];
  assert.equal(top.candidate.source, "saved");
  assert.equal(top.candidate.entry.name, SHARED_NAME);
  assert.equal(top.candidate.entry.version, "1.4.0");
  assert.equal(top.covers, true);
  assert.deepEqual(top.matched, SAVED_TASKS);
  assert.deepEqual(top.missing, []);

  const resolved = resolveBeltMatch({
    match: top,
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.source, "saved");
  assert.equal(resolved.id, localId("saved", SHARED_NAME));
  assert.equal(resolved.version, "1.4.0");
  assert.deepEqual(resolved.belt.items, [
    {
      kind: "skill",
      name: "saved-dep-audit",
      repo: "github.com/example-org/sample-skills",
      path: "skills/saved-dep-audit",
      commit: COMMIT_SAVED,
    },
    {
      kind: "tool",
      server: "saved-audit-tools",
      package: "npm:@example-org/saved-audit-tools@1.4.0",
      tools: [{ name: "scan_licenses", fingerprint: FINGERPRINT_SAVED }],
    },
  ]);
  assert.equal(getFetchCalls(), 1);
});

test("same display name: public full coverage beats saved partial match despite origin", async (t) => {
  const { library, listing, publicBuilt, publicIndex, getFetchCalls } =
    await setupFixture(t);

  // Use a name-level query? No, keep needs strictly in tasks so only the
  // unrelated public belt covers everything while saved covers nothing.
  // First verify saved partial + public full when a saved belt covers 1 of 2
  // needs by putting a fresh library with distinct needs.
  const result = await discoverBelts({
    needs: PUBLIC_TASKS,
    library,
    publicIndex,
  });

  assert.equal(getFetchCalls(), 1);
  assert.equal(result.next, "offer-belt");
  assert.equal(result.matches.length, 1);

  const top = result.matches[0];
  assert.equal(top.candidate.source, "public");
  assert.equal(top.candidate.entry.name, SHARED_NAME);
  assert.equal(top.candidate.entry.version, "0.9.0");
  assert.equal(top.covers, true);
  assert.deepEqual(top.matched, PUBLIC_TASKS);
  assert.deepEqual(top.missing, []);

  const resolved = resolveBeltMatch({
    match: top,
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.source, "public");
  assert.equal(resolved.version, "0.9.0");
  assert.deepEqual(resolved.belt.items, [
    {
      kind: "skill",
      name: "public-bundle-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/public-bundle-check",
      commit: COMMIT_PUBLIC,
    },
    {
      kind: "tool",
      server: "public-web-tools",
      package: "npm:@example-org/public-web-tools@0.9.0",
      tools: [{ name: "check_alt_text", fingerprint: FINGERPRINT_PUBLIC }],
    },
  ]);

  // Also test when saved covers only 1 of 2 needs and public covers both.
  const rawTemp2 = await mkdtemp(path.join(tmpdir(), "ct-name-tie-cov-"));
  const tempRoot2 = await realpath(rawTemp2);
  t.after(() => rm(tempRoot2, { recursive: true, force: true }));

  const library2 = openBeltLibrary({
    root: tempRoot2,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
  await library2.put(makeSavedYaml(), "saved");

  const publicSharedTasks = ["audit dependencies", "verify image alt text"];
  const publicBuilt2 = buildBeltList([
    {
      name: `${SHARED_NAME}.yaml`,
      text: beltYaml({
        version: "0.9.1",
        description: "Public belt covering both requested tasks.",
        tasks: publicSharedTasks,
        category: "software-development",
        skillName: "public-both-check",
        commit: COMMIT_PUBLIC,
        server: "public-both-tools",
        pkg: "npm:@example-org/public-both-tools@0.9.1",
        toolName: "check_both",
        fingerprint: FINGERPRINT_PUBLIC,
      }),
    },
  ]);
  assert.equal(publicBuilt2.ok, true);

  const publicIndex2 = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => new Response(publicBuilt2.text, { status: 200 }),
  });

  const mixed = await discoverBelts({
    needs: publicSharedTasks,
    library: library2,
    publicIndex: publicIndex2,
  });

  assert.equal(mixed.next, "offer-belt");
  assert.deepEqual(
    mixed.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.name,
      m.candidate.entry.version,
      m.covers,
      m.missing,
    ]),
    [
      ["public", SHARED_NAME, "0.9.1", true, []],
      ["saved", SHARED_NAME, "1.4.0", false, ["verify image alt text"]],
    ],
  );

  const listing2 = await library2.list();
  const resolvedPublic = resolveBeltMatch({
    match: mixed.matches[0],
    libraryEntries: listing2.entries,
    publicList: publicBuilt2.text,
  });
  assert.equal(resolvedPublic.status, "resolved");
  assert.equal(resolvedPublic.source, "public");
  assert.equal(resolvedPublic.belt.items[0].name, "public-both-check");
});

test("same display name: saved partial match beats public partial match and reports missing needs", async (t) => {
  const { library, listing, publicBuilt, publicIndex } = await setupFixture(t);
  const needs = ["audit dependencies", "optimize bundle size"];

  const result = await discoverBelts({
    needs,
    library,
    publicIndex,
  });

  assert.equal(result.next, "offer-partial");
  assert.match(result.message, /optimize bundle size/);
  assert.deepEqual(
    result.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.version,
      m.covers,
      m.matched,
      m.missing,
    ]),
    [
      [
        "saved",
        "1.4.0",
        false,
        ["audit dependencies"],
        ["optimize bundle size"],
      ],
      [
        "public",
        "0.9.0",
        false,
        ["optimize bundle size"],
        ["audit dependencies"],
      ],
    ],
  );

  const resolvedSaved = resolveBeltMatch({
    match: result.matches[0],
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(resolvedSaved.status, "resolved");
  assert.equal(resolvedSaved.source, "saved");
  assert.equal(resolvedSaved.belt.items[0].name, "saved-dep-audit");

  const resolvedPublic = resolveBeltMatch({
    match: result.matches[1],
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(resolvedPublic.status, "resolved");
  assert.equal(resolvedPublic.source, "public");
  assert.equal(resolvedPublic.belt.items[0].name, "public-bundle-check");
});

test("same display name: imported personal belt ranks between saved and public and resolves accurately", async (t) => {
  const { library, listing, publicBuilt, publicIndex } = await setupFixture(t, {
    includeImported: true,
  });

  // Imported belt uniquely covers IMPORTED_TASKS; saved covers only "audit dependencies".
  const importedOnly = await discoverBelts({
    needs: IMPORTED_TASKS,
    library,
    publicIndex,
  });
  assert.equal(importedOnly.next, "offer-belt");
  assert.deepEqual(
    importedOnly.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.version,
      m.covers,
      m.missing,
    ]),
    [
      ["imported", "2.1.0", true, []],
      ["saved", "1.4.0", false, ["generate changelog"]],
    ],
  );

  const resolvedImported = resolveBeltMatch({
    match: importedOnly.matches[0],
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(resolvedImported.status, "resolved");
  assert.equal(resolvedImported.source, "imported");
  assert.equal(resolvedImported.id, localId("imported", SHARED_NAME));
  assert.equal(resolvedImported.version, "2.1.0");
  assert.deepEqual(resolvedImported.belt.items, [
    {
      kind: "skill",
      name: "imported-changelog",
      repo: "github.com/example-org/sample-skills",
      path: "skills/imported-changelog",
      commit: COMMIT_IMPORTED,
    },
    {
      kind: "tool",
      server: "imported-notes-tools",
      package: "npm:@example-org/imported-notes-tools@2.1.0",
      tools: [{ name: "build_notes", fingerprint: FINGERPRINT_IMPORTED }],
    },
  ]);

  // When both saved and imported share a partial need alongside public, origin order holds.
  const partialAllThree = await discoverBelts({
    needs: ["audit dependencies", "verify image alt text"],
    library,
    publicIndex,
  });
  assert.equal(partialAllThree.next, "offer-partial");
  assert.equal(partialAllThree.publicData.status, "saved");
  assert.deepEqual(
    partialAllThree.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.version,
      m.covers,
      m.missing,
    ]),
    [
      ["saved", "1.4.0", false, ["verify image alt text"]],
      ["imported", "2.1.0", false, ["verify image alt text"]],
      ["public", "0.9.0", false, ["audit dependencies"]],
    ],
  );
  assert.match(partialAllThree.message, /verify image alt text/);
});

test("same display name: when neither belt covers anything, returns single-items guidance", async (t) => {
  const { library, publicIndex } = await setupFixture(t, {
    includeImported: true,
  });

  const result = await discoverBelts({
    needs: ["translate invoice pdf", "compress video files"],
    library,
    publicIndex,
  });

  assert.equal(result.next, "single-items");
  assert.deepEqual(result.matches, []);
  assert.equal(result.publicUnavailable, false);
  assert.match(result.message, /single items/i);
});

test("same display name: offline public reader keeps saved and imported belts usable and resolvable", async (t) => {
  const { library, listing } = await setupFixture(t, {
    includeImported: true,
  });
  const offline = makeOfflinePublicIndex("public index unreachable");

  // Full coverage by imported belt works offline.
  const importedFull = await discoverBelts({
    needs: IMPORTED_TASKS,
    library,
    publicIndex: offline.publicIndex,
  });
  assert.equal(offline.getFetchCalls(), 1);
  assert.equal(importedFull.next, "offer-belt");
  assert.equal(importedFull.publicUnavailable, true);
  assert.equal(importedFull.publicData.status, "unavailable");
  assert.match(importedFull.publicData.reason, /public index unreachable/);
  assert.deepEqual(
    importedFull.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.version,
      m.covers,
    ]),
    [
      ["imported", "2.1.0", true],
      ["saved", "1.4.0", false],
    ],
  );

  const resolvedImported = resolveBeltMatch({
    match: importedFull.matches[0],
    libraryEntries: listing.entries,
  });
  assert.equal(resolvedImported.status, "resolved");
  assert.equal(resolvedImported.source, "imported");
  assert.equal(resolvedImported.belt.items[0].name, "imported-changelog");

  // Partial coverage offline still reports missing needs and resolves saved belt.
  const savedPartial = await discoverBelts({
    needs: ["audit dependencies", "optimize bundle size"],
    library,
    publicIndex: offline.publicIndex,
  });
  assert.equal(savedPartial.next, "offer-partial");
  assert.equal(savedPartial.publicUnavailable, true);
  assert.match(savedPartial.message, /optimize bundle size/);
  assert.deepEqual(
    savedPartial.matches.map((m) => [m.candidate.source, m.missing]),
    [
      ["saved", ["optimize bundle size"]],
      ["imported", ["optimize bundle size"]],
    ],
  );

  const resolvedSaved = resolveBeltMatch({
    match: savedPartial.matches[0],
    libraryEntries: listing.entries,
  });
  assert.equal(resolvedSaved.status, "resolved");
  assert.equal(resolvedSaved.source, "saved");
  assert.equal(resolvedSaved.belt.items[0].name, "saved-dep-audit");

  // Needs only covered by the public belt fall back to single-items when offline.
  const publicOnlyOffline = await discoverBelts({
    needs: PUBLIC_TASKS,
    library,
  });
  assert.equal(publicOnlyOffline.next, "single-items");
  assert.deepEqual(publicOnlyOffline.matches, []);
  assert.equal(publicOnlyOffline.publicUnavailable, true);
  assert.equal(publicOnlyOffline.publicData.status, "unavailable");
  assert.match(publicOnlyOffline.message, /single items/i);
});
