import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const DECOY_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

function makeBeltYaml({
  name,
  version,
  description,
  license,
  category,
  tasks,
  skillName = "sample-skill",
  skillRepo = "github.com/example-org/sample-skills",
  skillPath = "skills/sample-skill",
  commit = COMMIT,
  foundOn,
}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (description !== undefined) {
    lines.push(`description: ${JSON.stringify(description)}`);
  }
  if (license !== undefined) {
    lines.push(`license: ${license}`);
  }
  if (tasks !== undefined) {
    lines.push("tasks:");
    for (const task of tasks) {
      lines.push(`  - ${JSON.stringify(task)}`);
    }
  }
  if (category !== undefined) {
    lines.push(`category: ${category}`);
  }
  lines.push(
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${skillRepo}`,
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  );
  if (foundOn !== undefined) {
    lines.push("    found_on:");
    for (const source of foundOn) {
      lines.push(`      - ${source}`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

async function makeTempRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-meta-deltas-verdir-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotDirectory(root) {
  const names = (await readdir(root)).sort();
  const files = [];
  for (const name of names) {
    files.push([name, await readFile(join(root, name), "utf8")]);
  }
  return files;
}

async function resolveDirectoryCopies(reader, lookup) {
  const resolved = [];
  for (const copy of lookup.copies) {
    const entry = await reader.readOrThrow(copy.id);
    assert.ok(entry, `Expected library entry for ${copy.id}`);
    assert.equal(entry.id, copy.id);
    assert.equal(entry.origin, copy.origin);
    assert.equal(entry.storedAt, copy.storedAt);
    assert.equal(entry.name, copy.name);
    assert.equal(entry.version, copy.version);
    resolved.push(entry);
  }
  return resolved;
}

function deltaMap(result) {
  return new Map(result.differences.map((delta) => [delta.field, delta]));
}

test("tracks origin metadata deltas through version directory across reopened readers", async (t) => {
  const root = await makeTempRoot(t);
  const clock = createClock("2026-12-30T10:00:00.000Z");
  const skillKey = `skills[${JSON.stringify([
    "github.com/example-org/sample-skills",
    "skills/sample-skill",
    COMMIT,
  ])}]`;

  const savedV1Text = makeBeltYaml({
    name: "shared-belt",
    version: "1.0.0",
    description: "Check a site",
    license: "CC-BY-4.0",
    tasks: ["build site", "check links"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const importedV1Text = makeBeltYaml({
    name: "shared-belt",
    version: "1.0.0",
    description: "Check a site",
    license: "CC-BY-4.0",
    category: "testing-and-quality",
    tasks: ["check links", "build site"],
    foundOn: ["skills.sh", "catalog.example"],
  }).replace(/\n/g, "\r\n");

  const decoySavedV1Text = makeBeltYaml({
    name: "decoy-belt",
    version: "1.0.0",
    description: "Unrelated decoy belt",
    category: "other",
    tasks: ["decoy task"],
    skillName: "decoy-skill",
    skillRepo: "github.com/example-org/decoy-skills",
    skillPath: "skills/decoy-skill",
    commit: DECOY_COMMIT,
  });
  const decoyImportedV1Text = makeBeltYaml({
    name: "decoy-belt",
    version: "1.0.0",
    description: "Unrelated decoy imported belt",
    tasks: ["decoy task", "extra decoy"],
    skillName: "decoy-skill",
    skillRepo: "github.com/example-org/decoy-skills",
    skillPath: "skills/decoy-skill",
    commit: DECOY_COMMIT,
  });

  // Stage 1: save and import same name/version with different task order and category presence,
  // alongside a second name sharing the exact same version string.
  const writer1 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const savedV1 = await writer1.put(savedV1Text, "saved");
  const importedV1 = await writer1.put(importedV1Text, "imported");
  const decoySavedV1 = await writer1.put(decoySavedV1Text, "saved");
  const decoyImportedV1 = await writer1.put(decoyImportedV1Text, "imported");
  assert.equal(savedV1.status, "stored");
  assert.equal(importedV1.status, "stored");
  assert.equal(decoySavedV1.status, "stored");
  assert.equal(decoyImportedV1.status, "stored");

  const filesAfterStage1 = await snapshotDirectory(root);
  const reader1 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const dir1 = await readLibraryVersionDirectory(reader1);
  assert.equal(dir1.complete, true);
  assert.deepEqual(dir1.problems, { unreadable: [], rejected: [] });
  assert.deepEqual(
    dir1.names.map((group) => group.name),
    ["decoy-belt", "shared-belt"],
  );

  const sharedV1Lookup = dir1.find("shared-belt", "1.0.0");
  assert.equal(sharedV1Lookup.status, "found");
  assert.deepEqual(
    sharedV1Lookup.copies.map((c) => [c.name, c.version, c.origin]),
    [
      ["shared-belt", "1.0.0", "imported"],
      ["shared-belt", "1.0.0", "saved"],
    ],
  );
  const [importedEntry1, savedEntry1] = await resolveDirectoryCopies(
    reader1,
    sharedV1Lookup,
  );
  assert.equal(savedEntry1.origin, "saved");
  assert.equal(savedEntry1.version, "1.0.0");
  assert.equal(importedEntry1.origin, "imported");
  assert.equal(importedEntry1.version, "1.0.0");

  const delta1 = compareLibraryOriginMetadataDelta(savedEntry1, importedEntry1);
  assert.equal(delta1.status, "different");
  assert.deepEqual(delta1.readable, { saved: true, imported: true });
  assert.deepEqual(delta1.ambiguousSkills, []);
  const map1 = deltaMap(delta1);
  assert.equal(map1.size, 2);
  assert.deepEqual(map1.get("category"), {
    field: "category",
    kind: "added",
    savedPresent: false,
    importedPresent: true,
    imported: "testing-and-quality",
  });
  assert.deepEqual(map1.get("tasks"), {
    field: "tasks",
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["build site", "check links"],
    imported: ["check links", "build site"],
    added: [],
    removed: [],
  });

  // Decoy name shares "1.0.0" but stays isolated from shared-belt.
  const decoyV1Lookup = dir1.find("decoy-belt", "1.0.0");
  assert.equal(decoyV1Lookup.status, "found");
  assert.deepEqual(
    decoyV1Lookup.copies.map((c) => c.id),
    [decoyImportedV1.entry.id, decoySavedV1.entry.id],
  );
  assert.ok(
    decoyV1Lookup.copies.every((c) => c.name === "decoy-belt"),
    "decoy lookup must only contain decoy-belt",
  );
  assert.deepEqual(await snapshotDirectory(root), filesAfterStage1);

  // Stage 2: advance only the saved origin to 2.0.0 while imported stays at 1.0.0.
  const savedV2Text = makeBeltYaml({
    name: "shared-belt",
    version: "2.0.0",
    description: "Check a site thoroughly",
    license: "CC-BY-4.0",
    category: "release-checks",
    tasks: ["build site", "check links"],
    foundOn: ["skills.sh", "catalog.example"],
  });
  const writer2 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const savedV2 = await writer2.replaceIfUnchanged(
    savedV1.entry.id,
    savedV1Text,
    savedV2Text,
    "saved",
  );
  assert.equal(savedV2.status, "stored");

  const filesAfterStage2 = await snapshotDirectory(root);
  const reader2 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const dir2 = await readLibraryVersionDirectory(reader2);
  assert.equal(dir2.complete, true);

  const sharedV1After = dir2.find("shared-belt", "1.0.0");
  const sharedV2After = dir2.find("shared-belt", "2.0.0");
  assert.equal(sharedV1After.status, "found");
  assert.equal(sharedV2After.status, "found");
  assert.deepEqual(
    sharedV1After.copies.map((c) => [c.origin, c.version]),
    [["imported", "1.0.0"]],
  );
  assert.deepEqual(
    sharedV2After.copies.map((c) => [c.origin, c.version]),
    [["saved", "2.0.0"]],
  );

  const [stillImportedV1] = await resolveDirectoryCopies(
    reader2,
    sharedV1After,
  );
  const [advancedSavedV2] = await resolveDirectoryCopies(
    reader2,
    sharedV2After,
  );
  assert.equal(stillImportedV1.origin, "imported");
  assert.equal(stillImportedV1.version, "1.0.0");
  assert.equal(advancedSavedV2.origin, "saved");
  assert.equal(advancedSavedV2.version, "2.0.0");

  const delta2 = compareLibraryOriginMetadataDelta(
    advancedSavedV2,
    stillImportedV1,
  );
  assert.equal(delta2.status, "different");
  const map2 = deltaMap(delta2);
  assert.deepEqual(map2.get("description"), {
    field: "description",
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: "Check a site thoroughly",
    imported: "Check a site",
  });
  assert.deepEqual(map2.get("category"), {
    field: "category",
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: "release-checks",
    imported: "testing-and-quality",
  });
  assert.equal(map2.get("tasks")?.kind, "reordered");
  assert.equal(dir2.find("decoy-belt", "2.0.0").status, "absent");
  assert.equal(dir2.find("decoy-belt", "1.0.0").copies.length, 2);
  assert.deepEqual(await snapshotDirectory(root), filesAfterStage2);

  // Stage 3: bring imported origin to 2.0.0 with different discovery metadata
  // (reordered/changed found_on, omitted category, omitted license, reordered tasks),
  // and advance decoy saved copy to 2.0.0 as well to guard against pairing by version alone.
  const importedV2Text = makeBeltYaml({
    name: "shared-belt",
    version: "2.0.0",
    description: "Check a site thoroughly",
    tasks: ["check links", "build site"],
    foundOn: ["catalog.example", "skills.sh", "mirror.example"],
  });
  const decoySavedV2Text = makeBeltYaml({
    name: "decoy-belt",
    version: "2.0.0",
    description: "Decoy version two",
    category: "other",
    tasks: ["decoy task v2"],
    skillName: "decoy-skill",
    skillRepo: "github.com/example-org/decoy-skills",
    skillPath: "skills/decoy-skill",
    commit: DECOY_COMMIT,
  });

  const writer3 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const importedV2 = await writer3.replaceIfUnchanged(
    importedV1.entry.id,
    importedV1Text,
    importedV2Text,
    "imported",
  );
  const decoySavedV2 = await writer3.replaceIfUnchanged(
    decoySavedV1.entry.id,
    decoySavedV1Text,
    decoySavedV2Text,
    "saved",
  );
  assert.equal(importedV2.status, "stored");
  assert.equal(decoySavedV2.status, "stored");

  const filesAfterStage3 = await snapshotDirectory(root);
  const reader3 = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const dir3 = await readLibraryVersionDirectory(reader3);
  assert.equal(dir3.complete, true);

  assert.equal(dir3.find("shared-belt", "1.0.0").status, "absent");
  const sharedV2Final = dir3.find("shared-belt", "2.0.0");
  assert.equal(sharedV2Final.status, "found");
  assert.deepEqual(
    sharedV2Final.copies.map((c) => [c.name, c.origin, c.version]),
    [
      ["shared-belt", "imported", "2.0.0"],
      ["shared-belt", "saved", "2.0.0"],
    ],
  );
  const decoyV2Final = dir3.find("decoy-belt", "2.0.0");
  assert.equal(decoyV2Final.status, "found");
  assert.deepEqual(
    decoyV2Final.copies.map((c) => [c.name, c.origin, c.version]),
    [["decoy-belt", "saved", "2.0.0"]],
  );

  const [importedEntry2, savedEntry2] = await resolveDirectoryCopies(
    reader3,
    sharedV2Final,
  );
  const delta3 = compareLibraryOriginMetadataDelta(savedEntry2, importedEntry2);
  assert.equal(delta3.status, "different");
  assert.deepEqual(delta3.ambiguousSkills, []);
  const map3 = deltaMap(delta3);

  assert.deepEqual(map3.get("license"), {
    field: "license",
    kind: "removed",
    savedPresent: true,
    importedPresent: false,
    saved: "CC-BY-4.0",
  });
  assert.deepEqual(map3.get("category"), {
    field: "category",
    kind: "removed",
    savedPresent: true,
    importedPresent: false,
    saved: "release-checks",
  });
  assert.deepEqual(map3.get("tasks"), {
    field: "tasks",
    kind: "reordered",
    savedPresent: true,
    importedPresent: true,
    saved: ["build site", "check links"],
    imported: ["check links", "build site"],
    added: [],
    removed: [],
  });
  assert.deepEqual(map3.get(`${skillKey}.found_on`), {
    field: `${skillKey}.found_on`,
    kind: "changed",
    savedPresent: true,
    importedPresent: true,
    saved: ["skills.sh", "catalog.example"],
    imported: ["catalog.example", "skills.sh", "mirror.example"],
    added: ["mirror.example"],
    removed: [],
  });
  assert.equal(map3.has("description"), false);

  // Reading directory entries and comparing deltas must leave stored files untouched.
  assert.deepEqual(await snapshotDirectory(root), filesAfterStage3);
  assert.equal(
    filesAfterStage3.some(([name]) => name.endsWith(".tmp")),
    false,
  );
});

test("keeps discovery metadata omission distinct from reordered presence on the same version", async (t) => {
  const root = await makeTempRoot(t);
  const clock = createClock("2026-12-30T11:00:00.000Z");
  const skillKey = `skills[${JSON.stringify([
    "github.com/example-org/sample-skills",
    "skills/sample-skill",
    COMMIT,
  ])}]`;

  const writer = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const saved = await writer.put(
    makeBeltYaml({
      name: "discovery-belt",
      version: "3.0.0",
      tasks: ["audit", "verify"],
      foundOn: ["skills.sh", "catalog.example"],
    }),
    "saved",
  );
  const imported = await writer.put(
    makeBeltYaml({
      name: "discovery-belt",
      version: "3.0.0",
      tasks: ["verify", "audit"],
    }),
    "imported",
  );
  const other = await writer.put(
    makeBeltYaml({
      name: "other-discovery-belt",
      version: "3.0.0",
      tasks: ["other"],
      foundOn: ["unrelated.example"],
    }),
    "saved",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(other.status, "stored");

  const reader = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const directory = await readLibraryVersionDirectory(reader);
  assert.equal(directory.complete, true);

  const lookup = directory.find("discovery-belt", "3.0.0");
  assert.equal(lookup.status, "found");
  assert.deepEqual(
    lookup.copies.map((c) => [c.name, c.origin, c.version]),
    [
      ["discovery-belt", "imported", "3.0.0"],
      ["discovery-belt", "saved", "3.0.0"],
    ],
  );
  const [importedEntry, savedEntry] = await resolveDirectoryCopies(
    reader,
    lookup,
  );
  const delta = compareLibraryOriginMetadataDelta(savedEntry, importedEntry);
  assert.equal(delta.status, "different");
  const map = deltaMap(delta);
  assert.deepEqual(map.get(`${skillKey}.found_on`), {
    field: `${skillKey}.found_on`,
    kind: "removed",
    savedPresent: true,
    importedPresent: false,
    saved: ["skills.sh", "catalog.example"],
    added: [],
    removed: ["skills.sh", "catalog.example"],
  });
  assert.equal(map.get("tasks")?.kind, "reordered");

  const otherLookup = directory.find("other-discovery-belt", "3.0.0");
  assert.equal(otherLookup.status, "found");
  assert.deepEqual(
    otherLookup.copies.map((c) => c.id),
    [other.entry.id],
  );
});
