import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { readLibraryVersionDirectory } from "../packages/core/src/library-version-directory.ts";

const PIN_ALPHA_SAVED_V1 = "111111111111111111111111111111111111111a";
const PIN_ALPHA_SAVED_V2 = "222222222222222222222222222222222222222b";
const PIN_ALPHA_IMPORTED_V1 = "333333333333333333333333333333333333333c";
const PIN_BETA_SAVED_V1 = "444444444444444444444444444444444444444d";
const PIN_BETA_IMPORTED_V2 = "555555555555555555555555555555555555555e";
const UNREADABLE_FILE = `${"f".repeat(64)}.json`;

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

function openHandle(root, clock) {
  return openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
}

function skillBeltYaml({ name, version, description, commit, task }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${JSON.stringify(commit)}`,
    "",
  ].join("\n");
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function flattenDirectoryIdentities(directory) {
  const identities = [];
  for (const nameGroup of directory.names) {
    for (const versionGroup of nameGroup.versions) {
      assert.equal(versionGroup.name, nameGroup.name);
      for (const copy of versionGroup.copies) {
        assert.equal(copy.name, nameGroup.name);
        assert.equal(copy.version, versionGroup.version);
        identities.push({
          id: copy.id,
          origin: copy.origin,
          name: copy.name,
          version: copy.version,
        });
      }
    }
  }
  return identities.sort(
    (a, b) =>
      compareText(a.name, b.name) ||
      compareText(a.version, b.version) ||
      compareText(a.origin, b.origin) ||
      compareText(a.id, b.id),
  );
}

function flattenSnapshotIdentities(snapshot) {
  return snapshot.candidates
    .map(({ source, entry }) => {
      assert.deepEqual(entry.sources.value, [source]);
      assert.equal(entry.private, true);
      assert.equal(entry.mayBeSaved, false);
      return {
        id: entry.id,
        origin: source,
        name: entry.name,
        version: entry.version,
      };
    })
    .sort(
      (a, b) =>
        compareText(a.name, b.name) ||
        compareText(a.version, b.version) ||
        compareText(a.origin, b.origin) ||
        compareText(a.id, b.id),
    );
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-dir-search-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function snapshotFiles(root) {
  const names = (await readdir(root)).sort(compareText);
  const files = [];
  for (const name of names) {
    files.push([name, await readFile(join(root, name), "utf8")]);
  }
  return files;
}

async function assertOriginOutsideBeltText(root, expectedEntries) {
  for (const expected of expectedEntries) {
    const raw = await readFile(join(root, `${expected.id}.json`), "utf8");
    const record = JSON.parse(raw);
    assert.equal(record.format, 1);
    assert.equal(record.origin, expected.origin);
    assert.equal(typeof record.storedAt, "string");
    assert.equal(typeof record.text, "string");

    const parsed = readByOrigin(record.text, expected.origin);
    assert.equal(parsed.ok, true);
    assert.equal("origin" in parsed.belt, false);
    assert.equal(parsed.belt.name, expected.name);
    assert.equal(parsed.belt.version, expected.version);
    assert.equal(parsed.belt.items[0].commit, expected.commit);
  }
}

async function reconcileViews(root, dirClock, searchClock) {
  const beforeFiles = await snapshotFiles(root);
  const dirHandle = openHandle(root, dirClock);
  const searchHandle = openHandle(root, searchClock);

  const directory = await readLibraryVersionDirectory(dirHandle);
  const snapshot = await readLibrarySearchSnapshot(searchHandle);

  assert.deepEqual(await snapshotFiles(root), beforeFiles);
  assert.deepEqual(
    flattenDirectoryIdentities(directory),
    flattenSnapshotIdentities(snapshot),
  );

  // Check snapshot ordering follows belt-library list(): (name, id).
  const expectedSnapshotOrder = [...snapshot.candidates].sort(
    (a, b) =>
      compareText(a.entry.name, b.entry.name) ||
      compareText(a.entry.id, b.entry.id),
  );
  assert.deepEqual(snapshot.candidates, expectedSnapshotOrder);

  // Check directory grouping is sorted by (name, version, origin, id, storedAt).
  assert.deepEqual(
    directory.names.map((group) => group.name),
    directory.names.map((group) => group.name).sort(compareText),
  );
  for (const nameGroup of directory.names) {
    assert.deepEqual(
      nameGroup.versions.map((group) => group.version),
      nameGroup.versions.map((group) => group.version).sort(compareText),
    );
    for (const versionGroup of nameGroup.versions) {
      const sortedCopies = [...versionGroup.copies].sort(
        (a, b) =>
          compareText(a.origin, b.origin) ||
          compareText(a.id, b.id) ||
          compareText(a.storedAt, b.storedAt),
      );
      assert.deepEqual(versionGroup.copies, sortedCopies);
    }
  }

  return { directory, snapshot };
}

test("reconciles version directory and search snapshot across overlapping copies, replacement, and restore", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock("2026-12-30T10:00:00.000Z");
  const writer = openHandle(root, clock);

  const alphaSavedV1Text = skillBeltYaml({
    name: "alpha-belt",
    version: "1.0.0",
    description: "Alpha saved copy v1",
    commit: PIN_ALPHA_SAVED_V1,
    task: "check alpha saved",
  });
  const alphaSavedV2Text = skillBeltYaml({
    name: "alpha-belt",
    version: "1.1.0",
    description: "Alpha saved copy v2",
    commit: PIN_ALPHA_SAVED_V2,
    task: "check alpha saved updated",
  });
  const alphaImportedV1Text = skillBeltYaml({
    name: "alpha-belt",
    version: "1.0.0",
    description: "Alpha imported copy v1",
    commit: PIN_ALPHA_IMPORTED_V1,
    task: "check alpha imported",
  });
  const betaSavedV1Text = skillBeltYaml({
    name: "beta-belt",
    version: "1.0.0",
    description: "Beta saved copy v1",
    commit: PIN_BETA_SAVED_V1,
    task: "check beta saved",
  });
  const betaImportedV2Text = skillBeltYaml({
    name: "beta-belt",
    version: "2.0.0",
    description: "Beta imported copy v2",
    commit: PIN_BETA_IMPORTED_V2,
    task: "check beta imported",
  });

  const alphaSaved = await writer.put(alphaSavedV1Text, "saved");
  const alphaImported = await writer.put(alphaImportedV1Text, "imported");
  const betaSaved = await writer.put(betaSavedV1Text, "saved");
  const betaImported = await writer.put(betaImportedV2Text, "imported");

  assert.equal(alphaSaved.status, "stored");
  assert.equal(alphaImported.status, "stored");
  assert.equal(betaSaved.status, "stored");
  assert.equal(betaImported.status, "stored");
  assert.notEqual(alphaSaved.entry.id, alphaImported.entry.id);
  assert.notEqual(betaSaved.entry.id, betaImported.entry.id);

  // Phase 1: Initial overlapping saved and imported copies with distinct pins.
  const phase1 = await reconcileViews(root, clock, clock);
  assert.equal(phase1.directory.complete, true);
  assert.deepEqual(phase1.directory.problems, { unreadable: [], rejected: [] });
  assert.deepEqual(phase1.snapshot.unreadable, []);
  assert.equal(phase1.directory.names.length, 2);

  const alphaV1Lookup = phase1.directory.find("alpha-belt", "1.0.0");
  assert.equal(alphaV1Lookup.status, "found");
  assert.deepEqual(
    alphaV1Lookup.copies.map((copy) => [copy.origin, copy.id]),
    [
      ["imported", alphaImported.entry.id],
      ["saved", alphaSaved.entry.id],
    ],
  );
  assert.deepEqual(
    phase1.directory
      .find("beta-belt", "1.0.0")
      .copies.map((copy) => [copy.origin, copy.id]),
    [["saved", betaSaved.entry.id]],
  );
  assert.deepEqual(
    phase1.directory
      .find("beta-belt", "2.0.0")
      .copies.map((copy) => [copy.origin, copy.id]),
    [["imported", betaImported.entry.id]],
  );
  await assertOriginOutsideBeltText(root, [
    {
      id: alphaSaved.entry.id,
      origin: "saved",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_SAVED_V1,
    },
    {
      id: alphaImported.entry.id,
      origin: "imported",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_IMPORTED_V1,
    },
    {
      id: betaSaved.entry.id,
      origin: "saved",
      name: "beta-belt",
      version: "1.0.0",
      commit: PIN_BETA_SAVED_V1,
    },
    {
      id: betaImported.entry.id,
      origin: "imported",
      name: "beta-belt",
      version: "2.0.0",
      commit: PIN_BETA_IMPORTED_V2,
    },
  ]);

  // Phase 2: Replace the saved alpha copy and reopen independent handles.
  const replacer = openHandle(root, clock);
  const replaced = await replacer.replaceIfUnchanged(
    alphaSaved.entry.id,
    alphaSavedV1Text,
    alphaSavedV2Text,
    "saved",
  );
  assert.equal(replaced.status, "stored");
  assert.equal(replaced.entry.id, alphaSaved.entry.id);
  assert.equal(replaced.entry.version, "1.1.0");

  const phase2 = await reconcileViews(root, clock, clock);
  assert.equal(phase2.directory.complete, true);
  assert.deepEqual(phase2.snapshot.unreadable, []);
  assert.deepEqual(
    phase2.directory
      .find("alpha-belt", "1.0.0")
      .copies.map((copy) => [copy.origin, copy.id]),
    [["imported", alphaImported.entry.id]],
  );
  assert.deepEqual(
    phase2.directory
      .find("alpha-belt", "1.1.0")
      .copies.map((copy) => [copy.origin, copy.id, copy.storedAt]),
    [["saved", alphaSaved.entry.id, replaced.entry.storedAt]],
  );
  assert.equal(
    phase2.directory.find("alpha-belt", "1.0.0").copies[0].storedAt,
    alphaImported.entry.storedAt,
  );
  await assertOriginOutsideBeltText(root, [
    {
      id: alphaSaved.entry.id,
      origin: "saved",
      name: "alpha-belt",
      version: "1.1.0",
      commit: PIN_ALPHA_SAVED_V2,
    },
    {
      id: alphaImported.entry.id,
      origin: "imported",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_IMPORTED_V1,
    },
  ]);

  // Earlier directory and snapshot remain pinned to Phase 1.
  assert.equal(phase1.directory.find("alpha-belt", "1.0.0").copies.length, 2);
  assert.equal(phase1.directory.find("alpha-belt", "1.1.0").status, "absent");
  assert.equal(
    phase1.snapshot.candidates.find(
      ({ entry }) => entry.id === alphaSaved.entry.id,
    )?.entry.version,
    "1.0.0",
  );

  // Phase 3: Restore the replaced copy to its earlier contents and reopen.
  const restorer = openHandle(root, clock);
  const restored = await restorer.replaceIfUnchanged(
    alphaSaved.entry.id,
    alphaSavedV2Text,
    alphaSavedV1Text,
    "saved",
  );
  assert.equal(restored.status, "stored");
  assert.equal(restored.entry.id, alphaSaved.entry.id);
  assert.equal(restored.entry.version, "1.0.0");

  const phase3 = await reconcileViews(root, clock, clock);
  assert.equal(phase3.directory.complete, true);
  assert.deepEqual(phase3.snapshot.unreadable, []);
  assert.equal(phase3.directory.find("alpha-belt", "1.1.0").status, "absent");
  assert.deepEqual(
    phase3.directory
      .find("alpha-belt", "1.0.0")
      .copies.map((copy) => [copy.origin, copy.id]),
    [
      ["imported", alphaImported.entry.id],
      ["saved", alphaSaved.entry.id],
    ],
  );
  assert.equal(
    phase3.directory.find("alpha-belt", "1.0.0").copies[1].storedAt,
    restored.entry.storedAt,
  );
  await assertOriginOutsideBeltText(root, [
    {
      id: alphaSaved.entry.id,
      origin: "saved",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_SAVED_V1,
    },
    {
      id: alphaImported.entry.id,
      origin: "imported",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_IMPORTED_V1,
    },
  ]);

  // Phase 2 directory and snapshot remain pinned to the replaced state.
  assert.equal(phase2.directory.find("alpha-belt", "1.1.0").status, "found");
  assert.equal(
    phase2.snapshot.candidates.find(
      ({ entry }) => entry.id === alphaSaved.entry.id,
    )?.entry.version,
    "1.1.0",
  );
});

test("reports the same unreadable file in both views without losing healthy versions", async (t) => {
  const root = await makeRoot(t);
  const clock = createClock("2026-12-30T11:00:00.000Z");
  const writer = openHandle(root, clock);

  const alphaSaved = await writer.put(
    skillBeltYaml({
      name: "alpha-belt",
      version: "1.0.0",
      description: "Healthy saved alpha copy",
      commit: PIN_ALPHA_SAVED_V1,
      task: "check alpha saved",
    }),
    "saved",
  );
  const alphaImported = await writer.put(
    skillBeltYaml({
      name: "alpha-belt",
      version: "1.0.0",
      description: "Healthy imported alpha copy",
      commit: PIN_ALPHA_IMPORTED_V1,
      task: "check alpha imported",
    }),
    "imported",
  );
  const betaImported = await writer.put(
    skillBeltYaml({
      name: "beta-belt",
      version: "2.0.0",
      description: "Healthy imported beta copy",
      commit: PIN_BETA_IMPORTED_V2,
      task: "check beta imported",
    }),
    "imported",
  );
  assert.equal(alphaSaved.status, "stored");
  assert.equal(alphaImported.status, "stored");
  assert.equal(betaImported.status, "stored");

  await writeFile(join(root, UNREADABLE_FILE), "{not valid json", "utf8");

  const { directory, snapshot } = await reconcileViews(root, clock, clock);

  assert.equal(directory.complete, false);
  assert.deepEqual(directory.problems.rejected, []);
  assert.deepEqual(directory.problems.unreadable, [{ file: UNREADABLE_FILE }]);
  assert.deepEqual(snapshot.unreadable, [
    { kind: "library", name: UNREADABLE_FILE },
  ]);

  assert.deepEqual(
    directory.problems.unreadable.map((problem) => problem.file),
    snapshot.unreadable.map((problem) =>
      problem.kind === "library" ? problem.name : problem.id,
    ),
  );

  // Healthy entries stay visible in both views.
  assert.equal(flattenDirectoryIdentities(directory).length, 3);
  assert.equal(flattenSnapshotIdentities(snapshot).length, 3);

  const healthyLookup = directory.find("alpha-belt", "1.0.0");
  assert.equal(healthyLookup.status, "found");
  assert.equal(healthyLookup.complete, false);
  assert.equal(healthyLookup.copies.length, 2);

  const betaLookup = directory.find("beta-belt", "2.0.0");
  assert.equal(betaLookup.status, "found");
  assert.equal(betaLookup.complete, false);
  assert.equal(betaLookup.copies[0].id, betaImported.entry.id);

  const missingLookup = directory.find("missing-belt", "9.9.9");
  assert.equal(missingLookup.status, "incomplete");
  assert.equal(missingLookup.complete, false);
  assert.deepEqual(missingLookup.copies, []);

  await assertOriginOutsideBeltText(root, [
    {
      id: alphaSaved.entry.id,
      origin: "saved",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_SAVED_V1,
    },
    {
      id: alphaImported.entry.id,
      origin: "imported",
      name: "alpha-belt",
      version: "1.0.0",
      commit: PIN_ALPHA_IMPORTED_V1,
    },
    {
      id: betaImported.entry.id,
      origin: "imported",
      name: "beta-belt",
      version: "2.0.0",
      commit: PIN_BETA_IMPORTED_V2,
    },
  ]);
});
