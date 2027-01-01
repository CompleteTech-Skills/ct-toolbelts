import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "github.com/example-org/library-pin-reuse";
const canonicalRepo = "example-org/library-pin-reuse";
const primaryFolder = "skills/primary-skill";
const sharedFolder = "skills/shared-skill";
const primaryFiles = ["SKILL.md", "data/payload.bin", "scripts/noop.sh"];
const sharedFiles = ["SKILL.md", "notes.txt"];
const toolFingerprint = `sha256:${"0".repeat(64)}`;

const gitObjectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

const compareNames = (left, right) =>
  left < right ? -1 : left > right ? 1 : 0;

function buildSnapshot(folder, files, message) {
  const root = new Map();
  let folderNode = root;
  for (const segment of folder.split("/")) {
    const next = new Map();
    folderNode.set(segment, next);
    folderNode = next;
  }
  for (const [path, entry] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = folderNode;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), {
      executable: entry.executable,
      bytes: Buffer.from(entry.bytes),
    });
  }

  const trees = {};
  const buildTree = (directory) => {
    const treeEntries = [...directory]
      .sort(([left], [right]) => compareNames(left, right))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        const mode = value.executable ? "100755" : "100644";
        return [mode, name, gitObjectId("blob", value.bytes)];
      });
    const body = Buffer.concat(
      treeEntries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = gitObjectId("commit", commitBody);
  const entries = Object.entries(files)
    .sort(([left], [right]) => compareNames(left, right))
    .map(([path, entry]) => ({
      path,
      kind: "file",
      executable: entry.executable,
      bytes: Buffer.from(entry.bytes),
    }));

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function mixedBeltYaml({
  name,
  version,
  description,
  primaryCommit,
  sharedCommit,
}) {
  return [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: primary-skill",
    `    repo: ${repository}`,
    `    path: ${primaryFolder}`,
    `    commit: ${primaryCommit}`,
    "  - kind: skill",
    "    name: shared-skill",
    `    repo: ${repository}`,
    `    path: ${sharedFolder}`,
    `    commit: ${sharedCommit}`,
    "  - kind: tool",
    "    server: fixture-tools",
    "    package: npm:@example-org/fixture-tools@1.0.0",
    "    tools:",
    "      - name: check_items",
    `        fingerprint: ${toolFingerprint}`,
    "",
  ].join("\n");
}

function readLibraryBelt(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function extractRequests(belt) {
  const skills = belt.items.filter((item) => item.kind === "skill");
  return skills.map((item) => ({
    repository: item.repo,
    folder: item.path,
    commit: item.commit,
    files: item.path === primaryFolder ? primaryFiles : sharedFiles,
  }));
}

function assertToolPreserved(belt) {
  const tools = belt.items.filter((item) => item.kind === "tool");
  assert.equal(tools.length, 1);
  assert.equal(tools[0].server, "fixture-tools");
  assert.equal(tools[0].package, "npm:@example-org/fixture-tools@1.0.0");
  assert.deepEqual(tools[0].tools, [
    { name: "check_items", fingerprint: toolFingerprint },
  ]);
}

function assertFolderBytes(results, requestIndex, expectedFiles) {
  const matched = results.filter(
    (entry) => entry.requestIndex === requestIndex,
  );
  const paths = Object.keys(expectedFiles);
  assert.equal(matched.length, paths.length);
  for (const entry of matched) {
    assert.equal(entry.status, "read");
    assert.deepEqual(Buffer.from(entry.bytes), expectedFiles[entry.path].bytes);
  }
}

test("reuses exact cached pins across library revision while isolating the new commit", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-library-rev-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const libRoot = join(root, "library");
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const primaryV1Files = {
    "SKILL.md": {
      bytes: Buffer.from("# primary skill v1\n"),
      executable: false,
    },
    "data/payload.bin": {
      bytes: Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]),
      executable: false,
    },
    "scripts/noop.sh": {
      bytes: Buffer.from("#!/bin/sh\necho never-run-v1\n"),
      executable: true,
    },
  };
  const primaryV2Files = {
    "SKILL.md": {
      bytes: Buffer.from("# primary skill v2\n"),
      executable: false,
    },
    "data/payload.bin": {
      bytes: Buffer.from([0x00, 0x01, 0x03, 0xfd, 0xff]),
      executable: false,
    },
    "scripts/noop.sh": {
      bytes: Buffer.from("#!/bin/sh\necho never-run-v2\n"),
      executable: true,
    },
  };
  const sharedV1Files = {
    "SKILL.md": {
      bytes: Buffer.from("# shared skill v1\n"),
      executable: false,
    },
    "notes.txt": {
      bytes: Buffer.from("unchanged shared notes\n"),
      executable: false,
    },
  };

  const primaryV1 = buildSnapshot(primaryFolder, primaryV1Files, "primary v1");
  const primaryV2 = buildSnapshot(primaryFolder, primaryV2Files, "primary v2");
  const sharedV1 = buildSnapshot(sharedFolder, sharedV1Files, "shared v1");
  assert.notEqual(primaryV1.commit, primaryV2.commit);

  const snapshots = new Map([
    [`${primaryFolder}@${primaryV1.commit}`, primaryV1],
    [`${primaryFolder}@${primaryV2.commit}`, primaryV2],
    [`${sharedFolder}@${sharedV1.commit}`, sharedV1],
  ]);

  const openLibrary = () =>
    openBeltLibrary({
      root: libRoot,
      read: readLibraryBelt,
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    });

  const initialLibrary = openLibrary();
  const activeV1Text = mixedBeltYaml({
    name: "active-belt",
    version: "1.0.0",
    description: "Mixed belt before single-commit revision",
    primaryCommit: primaryV1.commit,
    sharedCommit: sharedV1.commit,
  });
  const retainedV1Text = mixedBeltYaml({
    name: "retained-belt",
    version: "1.0.0",
    description: "Saved copy that keeps referencing the first commit",
    primaryCommit: primaryV1.commit,
    sharedCommit: sharedV1.commit,
  });

  const activePut = await initialLibrary.put(activeV1Text, "saved");
  const retainedPut = await initialLibrary.put(retainedV1Text, "saved");
  assert.equal(activePut.status, "stored");
  assert.equal(retainedPut.status, "stored");

  const activeV1Parsed = readLibraryBelt(activePut.entry.text, "saved");
  assert.equal(activeV1Parsed.ok, true);
  assertToolPreserved(activeV1Parsed.belt);

  const initialCalls = [];
  const populated = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: extractRequests(activeV1Parsed.belt),
    readSnapshotOnMiss: async (identity) => {
      initialCalls.push(`${identity.folder}@${identity.commit}`);
      const snapshot = snapshots.get(`${identity.folder}@${identity.commit}`);
      if (!snapshot) throw new Error(`unexpected pin ${identity.commit}`);
      return snapshot;
    },
  });
  assert.deepEqual(initialCalls, [
    `${primaryFolder}@${primaryV1.commit}`,
    `${sharedFolder}@${sharedV1.commit}`,
  ]);
  assertFolderBytes(populated.results, 0, primaryV1Files);
  assertFolderBytes(populated.results, 1, sharedV1Files);

  const activeV2Text = mixedBeltYaml({
    name: "active-belt",
    version: "1.1.0",
    description: "Mixed belt after replacing one commit",
    primaryCommit: primaryV2.commit,
    sharedCommit: sharedV1.commit,
  });
  const replaced = await initialLibrary.replaceIfUnchanged(
    activePut.entry.id,
    activeV1Text,
    activeV2Text,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  // Reopen the library and check offline copy behavior with an unavailable reader.
  const reopenedFirst = openLibrary();
  const retainedEntry = await reopenedFirst.get(retainedPut.entry.id);
  const revisedEntry = await reopenedFirst.get(activePut.entry.id);
  assert.ok(retainedEntry);
  assert.ok(revisedEntry);

  const retainedParsed = readLibraryBelt(retainedEntry.text, "saved");
  const revisedParsed = readLibraryBelt(revisedEntry.text, "saved");
  assert.equal(retainedParsed.ok, true);
  assert.equal(revisedParsed.ok, true);
  assertToolPreserved(retainedParsed.belt);
  assertToolPreserved(revisedParsed.belt);

  const unavailableCalls = [];
  const offlineCheck = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      ...extractRequests(retainedParsed.belt),
      ...extractRequests(revisedParsed.belt),
    ],
    readSnapshotOnMiss: async (identity) => {
      unavailableCalls.push({ ...identity });
      throw new Error("snapshot reader unavailable");
    },
  });
  assert.deepEqual(unavailableCalls, [
    {
      repository: canonicalRepo,
      folder: primaryFolder,
      commit: primaryV2.commit,
    },
  ]);

  // Retained copy remains completely readable offline.
  assertFolderBytes(offlineCheck.results, 0, primaryV1Files);
  assertFolderBytes(offlineCheck.results, 1, sharedV1Files);

  // Revised copy reports missing-pin only for the new commit, even with identical filenames.
  const revisedPrimaryResults = offlineCheck.results.filter(
    (entry) => entry.requestIndex === 2,
  );
  assert.deepEqual(
    revisedPrimaryResults.map(({ path, status, identity }) => ({
      path,
      status,
      commit: identity.commit,
    })),
    primaryFiles.map((path) => ({
      path,
      status: "missing-pin",
      commit: primaryV2.commit,
    })),
  );
  assertFolderBytes(offlineCheck.results, 3, sharedV1Files);

  // Populate only the missing commit pin.
  const singlePinCalls = [];
  const singlePinFill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      {
        repository,
        folder: primaryFolder,
        commit: primaryV2.commit,
        files: primaryFiles,
      },
    ],
    readSnapshotOnMiss: async (identity) => {
      singlePinCalls.push(`${identity.folder}@${identity.commit}`);
      if (
        identity.folder !== primaryFolder ||
        identity.commit !== primaryV2.commit
      ) {
        throw new Error(`unexpected refill pin ${identity.commit}`);
      }
      return primaryV2;
    },
  });
  assert.deepEqual(singlePinCalls, [`${primaryFolder}@${primaryV2.commit}`]);
  assertFolderBytes(singlePinFill.results, 0, primaryV2Files);

  // Reopen the library again and verify both copies byte for byte with zero snapshot calls.
  const reopenedSecond = openLibrary();
  const retainedFinal = await reopenedSecond.get(retainedPut.entry.id);
  const revisedFinal = await reopenedSecond.get(activePut.entry.id);
  assert.ok(retainedFinal);
  assert.ok(revisedFinal);

  const retainedFinalParsed = readLibraryBelt(retainedFinal.text, "saved");
  const revisedFinalParsed = readLibraryBelt(revisedFinal.text, "saved");
  assert.equal(retainedFinalParsed.ok, true);
  assert.equal(revisedFinalParsed.ok, true);
  assertToolPreserved(retainedFinalParsed.belt);
  assertToolPreserved(revisedFinalParsed.belt);

  let finalCalls = 0;
  const finalCheck = await copyOfflineSkillFolderFiles({
    cacheRoot,
    requests: [
      ...extractRequests(retainedFinalParsed.belt),
      ...extractRequests(revisedFinalParsed.belt),
    ],
    readSnapshotOnMiss: async () => {
      finalCalls += 1;
      throw new Error("final offline read must not invoke reader");
    },
  });
  assert.equal(finalCalls, 0);
  assertFolderBytes(finalCheck.results, 0, primaryV1Files);
  assertFolderBytes(finalCheck.results, 1, sharedV1Files);
  assertFolderBytes(finalCheck.results, 2, primaryV2Files);
  assertFolderBytes(finalCheck.results, 3, sharedV1Files);
});
