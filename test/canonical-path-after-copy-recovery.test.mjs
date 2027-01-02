import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";
import { createLibrarySelectionRecoveryWindow } from "../packages/core/src/library-selection-recovery-window.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/canonical-path-skills";
const ROOT_FOLDER = ".";
const NESTED_DOT_FOLDER = "skills/.site-check";
const ROOT_SKILL_BYTES = Buffer.from("# Root skill\nroot-dot-fixture\n");
const NESTED_SKILL_BYTES = Buffer.from(
  "# Nested dot skill\nskills-dot-site-check-fixture\n",
);

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeFixtureRepo() {
  const trees = {};
  const addTree = (entries) => {
    const sorted = [...entries].sort((a, b) => {
      const aKey = a[0] === "40000" ? `${a[1]}/` : a[1];
      const bKey = b[0] === "40000" ? `${b[1]}/` : b[1];
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootSkillBlob = gitObjectId("blob", ROOT_SKILL_BYTES);
  const nestedSkillBlob = gitObjectId("blob", NESTED_SKILL_BYTES);
  const nestedTree = addTree([["100644", "SKILL.md", nestedSkillBlob]]);
  const skillsTree = addTree([["40000", ".site-check", nestedTree]]);
  const rootTree = addTree([
    ["100644", "SKILL.md", rootSkillBlob],
    ["40000", "skills", skillsTree],
  ]);

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nCanonical path fixture\n`,
  );
  const commit = gitObjectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const snapshotFor = (folder, entries) => ({
    repository: REPO,
    folder,
    commit,
    complete: true,
    git,
    entries: entries.map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  });

  return {
    commit,
    snapshots: new Map([
      [
        ROOT_FOLDER,
        snapshotFor(ROOT_FOLDER, [
          ["SKILL.md", ROOT_SKILL_BYTES],
          [`${NESTED_DOT_FOLDER}/SKILL.md`, NESTED_SKILL_BYTES],
        ]),
      ],
      [
        NESTED_DOT_FOLDER,
        snapshotFor(NESTED_DOT_FOLDER, [["SKILL.md", NESTED_SKILL_BYTES]]),
      ],
    ]),
  };
}

function beltText(path, description) {
  return `${[
    "format_version: 1",
    "name: canonical-path-belt",
    "version: 1.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "category: testing-and-quality",
    "tasks:",
    "  - verify canonical folder identity",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    `    repo: ${REPO}`,
    `    path: ${JSON.stringify(path)}`,
    `    commit: ${COMMIT_PLACEHOLDER}`,
    "",
  ].join("\n")}`;
}

const COMMIT_PLACEHOLDER = "0000000000000000000000000000000000000000";

function beltTextWithCommit(path, commit, description) {
  return beltText(path, description).replace(COMMIT_PLACEHOLDER, commit);
}

function pinFromEntry(entry, mode) {
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true, `expected valid ${mode} belt`);
  const skill = parsed.belt.items.find((item) => item.kind === "skill");
  assert.ok(skill, "expected a skill item");
  return {
    repository: skill.repo,
    folder: skill.path,
    commit: skill.commit,
  };
}

async function makeTempDir(t, prefix) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), prefix)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("alternative namesake never inherits selected pin availability across missing, reversed, and restored states", async (t) => {
  const fixture = makeFixtureRepo();
  const libraryRoot = await makeTempDir(t, "canonical-path-library-");
  const rootOnlyCache = await makeTempDir(t, "canonical-path-cache-root-");
  const nestedOnlyCache = await makeTempDir(t, "canonical-path-cache-nested-");

  let tick = 0;
  const library = openBeltLibrary({
    root: libraryRoot,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
  });

  const savedText = beltTextWithCommit(
    ROOT_FOLDER,
    fixture.commit,
    "Saved belt pointing at repo root dot",
  );
  const importedText = beltTextWithCommit(
    NESTED_DOT_FOLDER,
    fixture.commit,
    "Imported namesake pointing at nested dot-prefixed folder",
  );

  const savedPut = await library.put(savedText, "saved");
  const importedPut = await library.put(importedText, "imported");
  assert.equal(savedPut.status, "stored");
  assert.equal(importedPut.status, "stored");
  assert.equal(savedPut.entry.name, importedPut.entry.name);
  assert.notEqual(savedPut.entry.id, importedPut.entry.id);

  const savedPin = pinFromEntry(savedPut.entry, "local");
  const importedPin = pinFromEntry(importedPut.entry, "portable");
  assert.equal(savedPin.repository, importedPin.repository);
  assert.equal(savedPin.commit, importedPin.commit);
  assert.equal(savedPin.folder, ROOT_FOLDER);
  assert.equal(importedPin.folder, NESTED_DOT_FOLDER);

  let sourceReads = 0;
  const fillCache = async (cacheRoot, folder) => {
    const snapshot = fixture.snapshots.get(folder);
    assert.ok(snapshot, `missing fixture snapshot for ${folder}`);
    await cacheSkillFolder({
      ...snapshot,
      cacheRoot,
      readSnapshot: async () => {
        sourceReads++;
        return snapshot;
      },
    });
  };

  // Phase 1: cache only root dot (.), both library copies present.
  await fillCache(rootOnlyCache, ROOT_FOLDER);
  assert.equal(sourceReads, 1);

  const window = createLibrarySelectionRecoveryWindow(savedPut.entry);
  const initialCheck = await window.check(library);
  assert.equal(initialCheck.status, "unchanged");
  assert.equal(initialCheck.current.id, savedPut.entry.id);

  const openedFolders = [];
  const initialInventory = await inventoryOfflineFolderPins({
    cacheRoot: rootOnlyCache,
    pins: [savedPin, importedPin],
    onCacheOpen: (identity) => openedFolders.push(identity.folder),
  });
  assert.deepEqual(openedFolders, [ROOT_FOLDER, NESTED_DOT_FOLDER]);
  assert.deepEqual(
    initialInventory.map(({ status }) => status),
    ["available", "missing"],
  );
  assert.equal(initialInventory[0].folder.identity.folder, ROOT_FOLDER);
  assert.deepEqual(
    await readFile(join(initialInventory[0].folder.path, "SKILL.md")),
    ROOT_SKILL_BYTES,
  );
  assert.equal(sourceReads, 1);

  // Phase 2: selected saved belt goes missing; library offers imported namesake.
  const savedFilePath = join(libraryRoot, `${savedPut.entry.id}.json`);
  const savedFileBackup = await readFile(savedFilePath, "utf8");
  await unlink(savedFilePath);

  const alternativeCheck = await window.check(library);
  assert.equal(alternativeCheck.status, "alternative");
  assert.equal(alternativeCheck.alternative.id, importedPut.entry.id);
  assert.equal(alternativeCheck.alternative.origin, "imported");
  assert.equal(alternativeCheck.lastConfirmed.id, savedPut.entry.id);
  assert.equal(alternativeCheck.current, null);
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: savedPut.entry,
    current: null,
    interrupted: false,
  });

  const alternativePin = pinFromEntry(alternativeCheck.alternative, "portable");
  const alternativeInventory = await inventoryOfflineFolderPins({
    cacheRoot: rootOnlyCache,
    pins: [alternativePin, savedPin],
  });
  assert.deepEqual(
    alternativeInventory.map(({ status }) => status),
    ["missing", "available"],
  );
  assert.deepEqual(
    await readFile(join(alternativeInventory[1].folder.path, "SKILL.md")),
    ROOT_SKILL_BYTES,
  );
  assert.equal(sourceReads, 1);

  // Phase 3: reverse which copy is cached (only nested dot-prefixed folder).
  await fillCache(nestedOnlyCache, NESTED_DOT_FOLDER);
  assert.equal(sourceReads, 2);

  const stillAlternative = await window.check(library);
  assert.equal(stillAlternative.status, "alternative");
  assert.equal(stillAlternative.current, null);
  assert.equal(stillAlternative.lastConfirmed.id, savedPut.entry.id);

  const reversedInventory = await inventoryOfflineFolderPins({
    cacheRoot: nestedOnlyCache,
    pins: [savedPin, alternativePin],
  });
  assert.deepEqual(
    reversedInventory.map(({ status }) => status),
    ["missing", "available"],
  );
  assert.equal(reversedInventory[1].folder.identity.folder, NESTED_DOT_FOLDER);
  assert.deepEqual(
    await readFile(join(reversedInventory[1].folder.path, "SKILL.md")),
    NESTED_SKILL_BYTES,
  );
  assert.equal(sourceReads, 2);

  // Phase 4: restore the original saved belt and verify both cache states offline.
  await writeFile(savedFilePath, savedFileBackup, "utf8");

  const restoredCheck = await window.check(library);
  assert.equal(restoredCheck.status, "unchanged");
  assert.equal(restoredCheck.current.id, savedPut.entry.id);
  assert.equal(restoredCheck.lastConfirmed.id, savedPut.entry.id);
  assert.deepEqual(window.snapshot(), {
    lastConfirmed: savedPut.entry,
    current: savedPut.entry,
    interrupted: false,
  });

  const restoredPin = pinFromEntry(restoredCheck.current, "local");
  const restoredRootOnly = await inventoryOfflineFolderPins({
    cacheRoot: rootOnlyCache,
    pins: [restoredPin, alternativePin],
  });
  assert.deepEqual(
    restoredRootOnly.map(({ status }) => status),
    ["available", "missing"],
  );
  assert.deepEqual(
    await readFile(join(restoredRootOnly[0].folder.path, "SKILL.md")),
    ROOT_SKILL_BYTES,
  );

  const restoredNestedOnly = await inventoryOfflineFolderPins({
    cacheRoot: nestedOnlyCache,
    pins: [restoredPin, alternativePin],
  });
  assert.deepEqual(
    restoredNestedOnly.map(({ status }) => status),
    ["missing", "available"],
  );
  assert.deepEqual(
    await readFile(join(restoredNestedOnly[1].folder.path, "SKILL.md")),
    NESTED_SKILL_BYTES,
  );
  assert.equal(sourceReads, 2);
});

test("invalid slash and dot-segment path variants fail belt parsing before inventory", async (t) => {
  const cacheRoot = await makeTempDir(t, "canonical-path-invalid-cache-");
  const validCommit = "0123456789abcdef0123456789abcdef01234567";

  for (const legalPath of [
    ROOT_FOLDER,
    NESTED_DOT_FOLDER,
    ".skills/site-check",
  ]) {
    for (const mode of ["local", "portable"]) {
      const result = readBelt(
        beltTextWithCommit(legalPath, validCommit, "Legal canonical path"),
        mode,
      );
      assert.equal(result.ok, true, `expected ${legalPath} valid in ${mode}`);
      assert.equal(result.belt.items[0].path, legalPath);
    }
  }

  const invalidPaths = [
    "./",
    "skills//x",
    "skills/./x",
    "skills/../x",
    "skills/x/",
    "./skills/x",
    "/skills/x",
    "..",
    "skills/.",
    "skills/..",
    "skills\\x",
  ];

  let inventoryCalls = 0;
  for (const invalidPath of invalidPaths) {
    for (const mode of ["local", "portable"]) {
      const result = readBelt(
        beltTextWithCommit(invalidPath, validCommit, "Invalid path variant"),
        mode,
      );
      assert.equal(
        result.ok,
        false,
        `expected ${JSON.stringify(invalidPath)} to fail ${mode} parsing`,
      );
      assert.ok(
        result.problems.some((problem) => problem.field === "items[0].path"),
        `expected items[0].path problem for ${JSON.stringify(invalidPath)} in ${mode}`,
      );

      if (result.ok) {
        inventoryCalls++;
        await inventoryOfflineFolderPins({
          cacheRoot,
          pins: result.belt.items.map((item) => ({
            repository: item.repo,
            folder: item.path,
            commit: item.commit,
          })),
        });
      }
    }
  }

  assert.equal(inventoryCalls, 0);
});
