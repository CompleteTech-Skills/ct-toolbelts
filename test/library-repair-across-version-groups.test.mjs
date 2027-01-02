import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import {
  buildLibraryVersionDirectory,
  readLibraryVersionDirectory,
} from "../packages/core/src/library-version-directory.ts";

const SKILL_A_COMMIT = "a".repeat(40);
const SKILL_B_COMMIT = "b".repeat(40);
const SKILL_A_ALT_COMMIT = "c".repeat(40);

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

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-repair-version-groups-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeSkillA({
  commit = SKILL_A_COMMIT,
  foundOn = ["skills.sh", "catalog.example"],
} = {}) {
  return [
    "  - kind: skill",
    "    name: skill-alpha",
    "    repo: github.com/example-org/alpha-skills",
    "    path: skills/alpha",
    `    commit: ${commit}`,
    "    found_on:",
    ...foundOn.map((site) => `      - ${site}`),
  ].join("\n");
}

function makeSkillB({ foundOn = ["directory.example"] } = {}) {
  return [
    "  - kind: skill",
    "    name: skill-beta",
    "    repo: github.com/example-org/beta-skills",
    "    path: skills/beta",
    `    commit: ${SKILL_B_COMMIT}`,
    "    found_on:",
    ...foundOn.map((site) => `      - ${site}`),
  ].join("\n");
}

function beltYaml({
  name,
  version,
  description = "Synthetic version group fixture",
  tasks = ["build site", "check links"],
  skills = [makeSkillA(), makeSkillB()],
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "category: testing-and-quality",
    "items:",
    ...skills,
    "",
  ].join("\n");
}

function makeFaultyFs(blockedFiles) {
  return {
    async readFile(path, encoding) {
      if (blockedFiles.has(resolve(path))) {
        const error = new Error(`EACCES: permission denied, open '${path}'`);
        error.code = "EACCES";
        throw error;
      }
      return readFile(path, encoding);
    },
  };
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort();
  const entries = [];
  for (const name of names) {
    entries.push([name, await readFile(join(root, name), "utf8")]);
  }
  return entries;
}

test("partial library repair preserves snapshots, flags incomplete lookups, and compares exact skill pins", async (t) => {
  const root = await makeRoot(t);
  const blockedFiles = new Set();
  const clock = createClock("2026-12-30T12:00:00.000Z");

  const firstHandle = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });

  const savedText = beltYaml({
    name: "shared-belt",
    version: "1.2.0",
    tasks: ["build site", "check links"],
    skills: [
      makeSkillA({ foundOn: ["skills.sh", "catalog.example"] }),
      makeSkillB({ foundOn: ["directory.example"] }),
    ],
  });
  const importedText = beltYaml({
    name: "shared-belt",
    version: "1.2.0",
    tasks: ["check links", "build site"],
    skills: [
      makeSkillA({ foundOn: ["catalog.example", "mirror.example"] }),
      makeSkillB({ foundOn: ["directory.example"] }),
    ],
  });
  const controlText = beltYaml({
    name: "control-belt",
    version: "1.0.0",
    tasks: ["run control check"],
    skills: [makeSkillB()],
  });
  const otherVersionText = beltYaml({
    name: "shared-belt",
    version: "2.0.0",
    tasks: ["build site", "check links"],
    skills: [makeSkillA()],
  });

  const saved = await firstHandle.put(savedText, "saved");
  const imported = await firstHandle.put(importedText, "imported");
  const control = await firstHandle.put(controlText, "saved");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(control.status, "stored");

  // Single-copy-per-(origin, name) rule: adding another version of the same name and origin does not overwrite.
  const duplicateOriginVersion = await firstHandle.put(
    otherVersionText,
    "saved",
  );
  assert.equal(duplicateOriginVersion.status, "exists");
  assert.equal(duplicateOriginVersion.entry.id, saved.entry.id);
  assert.equal(duplicateOriginVersion.entry.version, "1.2.0");

  // Initial complete directory snapshot and metadata comparison.
  const beforeDirectory = await readLibraryVersionDirectory(firstHandle);
  assert.equal(beforeDirectory.complete, true);
  assert.deepEqual(beforeDirectory.problems, { unreadable: [], rejected: [] });
  assert.equal(beforeDirectory.find("shared-belt", "1.2.0").status, "found");
  assert.deepEqual(
    beforeDirectory.find("shared-belt", "1.2.0").copies.map((c) => c.origin),
    ["imported", "saved"],
  );
  assert.equal(beforeDirectory.find("control-belt", "1.0.0").status, "found");
  assert.equal(beforeDirectory.find("shared-belt", "2.0.0").status, "absent");

  const initialDelta = compareLibraryOriginMetadataDelta(
    saved.entry,
    imported.entry,
  );
  assert.equal(initialDelta.status, "different");
  assert.deepEqual(initialDelta.ambiguousSkills, []);
  const initialByField = new Map(
    initialDelta.differences.map((entry) => [entry.field, entry]),
  );
  assert.equal(initialByField.get("tasks")?.kind, "reordered");
  const skillAKey = JSON.stringify([
    "github.com/example-org/alpha-skills",
    "skills/alpha",
    SKILL_A_COMMIT,
  ]);
  const initialFoundOn = initialByField.get(`skills[${skillAKey}].found_on`);
  assert.equal(initialFoundOn?.kind, "changed");
  assert.deepEqual(initialFoundOn?.removed, ["skills.sh"]);
  assert.deepEqual(initialFoundOn?.added, ["mirror.example"]);

  // Make the imported copy unreadable via the injected filesystem and reopen from a second handle.
  const importedPath = resolve(join(root, `${imported.entry.id}.json`));
  blockedFiles.add(importedPath);
  const secondHandle = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
    fs: makeFaultyFs(blockedFiles),
  });

  await assert.rejects(() => secondHandle.get(imported.entry.id), {
    code: "EACCES",
  });
  const savedFromSecond = await secondHandle.get(saved.entry.id);
  assert.equal(savedFromSecond?.version, "1.2.0");

  const filesBeforeBrokenRead = await snapshotFiles(root);
  const brokenDirectory = await readLibraryVersionDirectory(secondHandle);
  assert.deepEqual(await snapshotFiles(root), filesBeforeBrokenRead);

  assert.equal(brokenDirectory.complete, false);
  assert.deepEqual(brokenDirectory.problems.unreadable, [
    { file: `${imported.entry.id}.json` },
  ]);
  assert.deepEqual(brokenDirectory.problems.rejected, []);

  // Present groups remain found (with complete: false), while absent lookups become incomplete.
  const sharedWhileBroken = brokenDirectory.find("shared-belt", "1.2.0");
  assert.equal(sharedWhileBroken.status, "found");
  assert.equal(sharedWhileBroken.complete, false);
  assert.deepEqual(
    sharedWhileBroken.copies.map((c) => c.origin),
    ["saved"],
  );
  const controlWhileBroken = brokenDirectory.find("control-belt", "1.0.0");
  assert.equal(controlWhileBroken.status, "found");
  assert.equal(controlWhileBroken.complete, false);
  const otherVersionWhileBroken = brokenDirectory.find("shared-belt", "2.0.0");
  assert.equal(otherVersionWhileBroken.status, "incomplete");
  assert.equal(otherVersionWhileBroken.complete, false);
  assert.deepEqual(otherVersionWhileBroken.copies, []);

  // Restore readability and replace the imported copy with reordered skills and updated discovery metadata.
  blockedFiles.delete(importedPath);
  const repairedImportedText = beltYaml({
    name: "shared-belt",
    version: "1.2.0",
    tasks: ["check links", "build site"],
    skills: [
      makeSkillB({ foundOn: ["directory.example", "alt-dir.example"] }),
      makeSkillA({ foundOn: ["mirror.example", "catalog.example"] }),
    ],
  });
  const repaired = await secondHandle.put(repairedImportedText, "imported", {
    replace: true,
  });
  assert.equal(repaired.status, "stored");
  assert.equal(repaired.entry.id, imported.entry.id);
  assert.notEqual(repaired.entry.storedAt, imported.entry.storedAt);

  const repairedDirectory = await readLibraryVersionDirectory(secondHandle);
  assert.equal(repairedDirectory.complete, true);
  assert.deepEqual(repairedDirectory.problems, {
    unreadable: [],
    rejected: [],
  });

  const sharedAfterRepair = repairedDirectory.find("shared-belt", "1.2.0");
  assert.equal(sharedAfterRepair.status, "found");
  assert.equal(sharedAfterRepair.complete, true);
  assert.deepEqual(
    sharedAfterRepair.copies.map((c) => ({
      origin: c.origin,
      storedAt: c.storedAt,
    })),
    [
      { origin: "imported", storedAt: repaired.entry.storedAt },
      { origin: "saved", storedAt: saved.entry.storedAt },
    ],
  );
  assert.deepEqual(repairedDirectory.find("control-belt", "1.0.0").copies, [
    {
      id: control.entry.id,
      origin: "saved",
      storedAt: control.entry.storedAt,
      name: "control-belt",
      version: "1.0.0",
    },
  ]);
  assert.equal(repairedDirectory.find("shared-belt", "2.0.0").status, "absent");

  // Compare saved vs repaired imported copy: exact skill pins stay matched, order and discovery metadata are reported.
  const repairedDelta = compareLibraryOriginMetadataDelta(
    saved.entry,
    repaired.entry,
  );
  assert.equal(repairedDelta.status, "different");
  assert.deepEqual(repairedDelta.ambiguousSkills, []);
  const repairedByField = new Map(
    repairedDelta.differences.map((entry) => [entry.field, entry]),
  );
  assert.equal(repairedByField.get("tasks")?.kind, "reordered");
  assert.equal(repairedByField.get("skills.order")?.kind, "reordered");
  assert.equal(
    repairedDelta.differences.some(
      (entry) => entry.kind === "added" || entry.kind === "removed",
    ),
    false,
  );
  const skillBKey = JSON.stringify([
    "github.com/example-org/beta-skills",
    "skills/beta",
    SKILL_B_COMMIT,
  ]);
  assert.deepEqual(
    repairedByField.get(`skills[${skillBKey}].found_on`)?.added,
    ["alt-dir.example"],
  );
  assert.equal(
    repairedByField.get(`skills[${skillAKey}].found_on`)?.kind,
    "changed",
  );

  // Earlier directory snapshots remain unchanged after the repair.
  assert.equal(beforeDirectory.complete, true);
  assert.equal(
    beforeDirectory.find("shared-belt", "1.2.0").copies[0].storedAt,
    imported.entry.storedAt,
  );
  assert.equal(brokenDirectory.complete, false);
  assert.equal(brokenDirectory.find("shared-belt", "1.2.0").copies.length, 1);
  assert.equal(
    brokenDirectory.find("shared-belt", "2.0.0").status,
    "incomplete",
  );

  // Mutating returned snapshot arrays does not alter stored snapshot state.
  sharedAfterRepair.copies.pop();
  assert.equal(repairedDirectory.find("shared-belt", "1.2.0").copies.length, 2);
});

test("metadata comparison marks changed skill pins ambiguous instead of guessing matches", async (t) => {
  const root = await makeRoot(t);
  const library = openBeltLibrary({
    root,
    read: readByOrigin,
    now: createClock("2026-12-30T13:00:00.000Z"),
  });

  const saved = await library.put(
    beltYaml({
      name: "pinned-belt",
      version: "1.2.0",
      skills: [makeSkillA({ commit: SKILL_A_COMMIT })],
    }),
    "saved",
  );
  const imported = await library.put(
    beltYaml({
      name: "pinned-belt",
      version: "1.2.0",
      skills: [
        makeSkillA({
          commit: SKILL_A_ALT_COMMIT,
          foundOn: ["mirror.example"],
        }),
      ],
    }),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const delta = compareLibraryOriginMetadataDelta(saved.entry, imported.entry);
  assert.equal(delta.status, "ambiguous");
  assert.deepEqual(delta.ambiguousSkills, [
    JSON.stringify(["github.com/example-org/alpha-skills", "skills/alpha"]),
  ]);
  assert.deepEqual(delta.differences, []);
});

test("neighboring versions of the same name stay unchanged and isolated across directory snapshots", async (t) => {
  const root = await makeRoot(t);
  const neighborRoot = await makeRoot(t);
  const blockedFiles = new Set();
  const clock = createClock("2026-12-30T14:00:00.000Z");

  const library = openBeltLibrary({ root, read: readByOrigin, now: clock });
  const neighborLibrary = openBeltLibrary({
    root: neighborRoot,
    read: readByOrigin,
    now: clock,
  });

  const saved = await library.put(
    beltYaml({ name: "shared-belt", version: "1.2.0" }),
    "saved",
  );
  const imported = await library.put(
    beltYaml({
      name: "shared-belt",
      version: "1.2.0",
      tasks: ["check links", "build site"],
    }),
    "imported",
  );
  const control = await library.put(
    beltYaml({ name: "control-belt", version: "1.0.0" }),
    "saved",
  );
  const neighbor = await neighborLibrary.put(
    beltYaml({ name: "shared-belt", version: "2.0.0" }),
    "saved",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(control.status, "stored");
  assert.equal(neighbor.status, "stored");

  const combine = async (reader) => {
    const [mainListing, neighborListing] = await Promise.all([
      reader.listDetailed(),
      neighborLibrary.listDetailed(),
    ]);
    return buildLibraryVersionDirectory({
      entries: [...mainListing.entries, ...neighborListing.entries],
      unreadable: mainListing.unreadable,
      rejected: mainListing.rejected,
    });
  };

  const beforeDir = await combine(library);
  const importedPath = resolve(join(root, `${imported.entry.id}.json`));
  blockedFiles.add(importedPath);
  const secondHandle = openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
    fs: makeFaultyFs(blockedFiles),
  });
  const brokenDir = await combine(secondHandle);

  blockedFiles.delete(importedPath);
  const repaired = await secondHandle.put(
    beltYaml({
      name: "shared-belt",
      version: "1.2.0",
      tasks: ["check links", "build site"],
      skills: [makeSkillB(), makeSkillA()],
    }),
    "imported",
    { replace: true },
  );
  assert.equal(repaired.status, "stored");
  const afterDir = await combine(secondHandle);

  const expectedNeighbor = [
    {
      id: neighbor.entry.id,
      origin: "saved",
      storedAt: neighbor.entry.storedAt,
      name: "shared-belt",
      version: "2.0.0",
    },
  ];
  assert.deepEqual(
    beforeDir.find("shared-belt", "2.0.0").copies,
    expectedNeighbor,
  );
  assert.deepEqual(
    brokenDir.find("shared-belt", "2.0.0").copies,
    expectedNeighbor,
  );
  assert.deepEqual(
    afterDir.find("shared-belt", "2.0.0").copies,
    expectedNeighbor,
  );
  assert.equal(beforeDir.find("shared-belt", "9.9.9").status, "absent");
  assert.equal(brokenDir.find("shared-belt", "9.9.9").status, "incomplete");
  assert.equal(afterDir.find("shared-belt", "9.9.9").status, "absent");
  assert.deepEqual(
    afterDir.find("control-belt", "1.0.0").copies,
    beforeDir.find("control-belt", "1.0.0").copies,
  );
  assert.notEqual(
    afterDir.find("shared-belt", "1.2.0").copies[0].storedAt,
    beforeDir.find("shared-belt", "1.2.0").copies[0].storedAt,
  );
});
