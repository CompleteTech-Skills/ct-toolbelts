import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/interrupted-publication";
const folder = "skills/demo";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${bytes.length}\0`), bytes]))
    .digest("hex");
}

function makeSnapshot({ message, files }) {
  const root = new Map();
  for (const [path, value] of Object.entries(files)) {
    const file = typeof value === "string" ? { text: value } : value;
    const bytes = Buffer.isBuffer(file.bytes)
      ? Buffer.from(file.bytes)
      : Buffer.from(file.text);
    const entry = { bytes, executable: file.executable ?? false };
    const segments = path.split("/");
    let parent = root;
    for (const segment of segments.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(segments.at(-1), entry);
  }

  const trees = {};
  const buildTree = (directory) => {
    const ordered = [...directory.entries()].sort(
      ([leftName, leftValue], [rightName, rightValue]) => {
        const left = leftValue instanceof Map ? `${leftName}/` : leftName;
        const right = rightValue instanceof Map ? `${rightName}/` : rightName;
        return left < right ? -1 : left > right ? 1 : 0;
      },
    );
    const body = Buffer.concat(
      ordered.flatMap(([name, value]) => {
        if (value instanceof Map) {
          return [
            Buffer.from(`40000 ${name}\0`),
            Buffer.from(buildTree(value), "hex"),
          ];
        }
        const mode = value.executable ? "100755" : "100644";
        return [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(objectId("blob", value.bytes), "hex"),
        ];
      }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  let treeId = buildTree(root);
  for (const segment of folder.split("/").toReversed()) {
    const body = Buffer.concat([
      Buffer.from(`40000 ${segment}\0`),
      Buffer.from(treeId, "hex"),
    ]);
    treeId = objectId("tree", body);
    trees[treeId] = body.toString("base64");
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBytes);
  const identity = { repository, folder, commit };
  const entries = Object.entries(files).map(([path, value]) => {
    const file = typeof value === "string" ? { text: value } : value;
    const bytes = Buffer.isBuffer(file.bytes)
      ? Buffer.from(file.bytes)
      : Buffer.from(file.text);
    return {
      path,
      kind: "file",
      executable: file.executable ?? false,
      bytes,
    };
  });

  return {
    identity,
    snapshot: {
      ...identity,
      complete: true,
      git: { commit: commitBytes.toString("base64"), trees },
      entries,
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function projectResults(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    identity,
    path,
    status,
  }));
}

test("reuses exact folder pin safely across an interrupted cache publication", async (t) => {
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-interrupted-pub-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const cacheRoot = join(sandbox, "cache");
  await mkdir(cacheRoot);

  const sharedSkillBytes = Buffer.from(
    "# Demo skill\nFollow the companion data for this exact revision.\n",
  );
  const siblingCompanion = Buffer.from([1, 2, 3, 4, 5]);
  const targetCompanion = Buffer.from([9, 8, 7, 6, 5, 4]);
  const siblingNote = Buffer.from("sibling revision note\n");
  const targetNote = Buffer.from("target revision note\n");
  const targetScript = Buffer.from("#!/bin/sh\necho synthetic-not-executed\n");

  const sibling = makeSnapshot({
    message: "previously published sibling revision",
    files: {
      "SKILL.md": { bytes: sharedSkillBytes },
      "companions/data.bin": { bytes: siblingCompanion },
      "companions/note.txt": { bytes: siblingNote },
    },
  });
  const target = makeSnapshot({
    message: "requested revision interrupted mid-publication",
    files: {
      "SKILL.md": { bytes: sharedSkillBytes },
      "companions/data.bin": { bytes: targetCompanion },
      "companions/note.txt": { bytes: targetNote },
      "companions/helper.sh": { bytes: targetScript, executable: true },
    },
  });
  assert.notEqual(sibling.identity.commit, target.identity.commit);

  // Publish the sibling revision first.
  await cacheSkillFolder({
    ...sibling.identity,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, sibling.identity);
      return sibling.snapshot;
    },
  });
  const entriesAfterSibling = (await readdir(cacheRoot))
    .filter((name) => name.startsWith(".entry-"))
    .sort();
  assert.equal(entriesAfterSibling.length, 1);

  // Start filling the target revision and pause after writing SKILL.md,
  // before finishing its companions.
  const enteredCompanion = deferred();
  const releaseCompanion = deferred();
  const writtenPaths = [];
  let failingFillReads = 0;

  const failingFill = cacheSkillFolder({
    ...target.identity,
    cacheRoot,
    readSnapshot: async (identity) => {
      failingFillReads += 1;
      assert.deepEqual(identity, target.identity);
      return target.snapshot;
    },
    writeFile: async (path, bytes) => {
      const name = basename(path);
      writtenPaths.push(name);
      if (name === "SKILL.md") {
        await writeFile(path, bytes, { flag: "wx" });
        return;
      }
      enteredCompanion.resolve();
      await releaseCompanion.promise;
      throw new Error("simulated interruption while writing companion");
    },
  });

  await enteredCompanion.promise;
  assert.equal(failingFillReads, 1);
  assert.equal(writtenPaths[0], "SKILL.md");

  // Confirm the staging entry exists with SKILL.md written, while publication
  // has not occurred yet.
  const entriesDuringPause = (await readdir(cacheRoot))
    .filter((name) => name.startsWith(".entry-"))
    .sort();
  assert.equal(entriesDuringPause.length, 2);
  const stagingEntry = entriesDuringPause.find(
    (name) => !entriesAfterSibling.includes(name),
  );
  assert.ok(stagingEntry);
  assert.deepEqual(
    await readFile(join(cacheRoot, stagingEntry, "payload", "SKILL.md")),
    sharedSkillBytes,
  );
  await assert.rejects(
    stat(join(cacheRoot, stagingEntry, "payload", "companions", "data.bin")),
    { code: "ENOENT" },
  );

  // While the writer is paused, a second reader asks for the requested pin
  // alongside the sibling revision through the offline copy API.
  const duringPauseMisses = [];
  const requestedFiles = [
    "companions/data.bin",
    "SKILL.md",
    "companions/helper.sh",
    "companions/note.txt",
  ];
  const duringPause = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      duringPauseMisses.push({ ...identity });
      throw new Error("snapshot reader unavailable");
    },
    requests: [
      { ...target.identity, files: requestedFiles },
      { ...sibling.identity, files: ["companions/data.bin", "SKILL.md"] },
    ],
  });

  assert.deepEqual(duringPauseMisses, [target.identity]);
  assert.deepEqual(projectResults(duringPause.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: target.identity,
      path: "companions/data.bin",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: target.identity,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: target.identity,
      path: "companions/helper.sh",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      identity: target.identity,
      path: "companions/note.txt",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: sibling.identity,
      path: "companions/data.bin",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      identity: sibling.identity,
      path: "SKILL.md",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(duringPause.results[4].bytes), siblingCompanion);
  assert.deepEqual(Buffer.from(duringPause.results[5].bytes), sharedSkillBytes);

  // Release the paused writer so the first fill fails and cleans up staging.
  releaseCompanion.resolve();
  await assert.rejects(
    failingFill,
    /simulated interruption while writing companion/,
  );

  const entriesAfterFailure = (await readdir(cacheRoot))
    .filter((name) => name.startsWith(".entry-"))
    .sort();
  assert.deepEqual(entriesAfterFailure, entriesAfterSibling);

  // After failure, the requested pin is still an explicit miss and the sibling
  // remains readable with its own bytes.
  const afterFailureMisses = [];
  const afterFailure = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async (identity) => {
      afterFailureMisses.push({ ...identity });
      throw new Error("snapshot reader unavailable");
    },
    requests: [
      { ...target.identity, files: ["SKILL.md", "companions/data.bin"] },
      { ...sibling.identity, files: ["companions/note.txt"] },
    ],
  });
  assert.deepEqual(afterFailureMisses, [target.identity]);
  assert.deepEqual(projectResults(afterFailure.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: target.identity,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: target.identity,
      path: "companions/data.bin",
      status: "missing-pin",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: sibling.identity,
      path: "companions/note.txt",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(afterFailure.results[2].bytes), siblingNote);

  // Refill the target revision cleanly.
  let refillReads = 0;
  await cacheSkillFolder({
    ...target.identity,
    cacheRoot,
    readSnapshot: async (identity) => {
      refillReads += 1;
      assert.deepEqual(identity, target.identity);
      return target.snapshot;
    },
  });
  assert.equal(refillReads, 1);

  // Reopen with the snapshot reader unavailable: no further fetch is needed,
  // and both revisions return complete, ordered bytes from their exact pins.
  let offlineFetches = 0;
  const unavailableReader = async () => {
    offlineFetches += 1;
    throw new Error("snapshot reader must not be called offline");
  };

  const afterRefill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: unavailableReader,
    requests: [
      {
        ...target.identity,
        files: [
          "companions/note.txt",
          "companions/data.bin",
          "absent.txt",
          "SKILL.md",
          "companions/helper.sh",
        ],
      },
      {
        ...sibling.identity,
        files: ["companions/data.bin", "companions/note.txt", "SKILL.md"],
      },
    ],
  });

  assert.equal(offlineFetches, 0);
  assert.deepEqual(projectResults(afterRefill.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: target.identity,
      path: "companions/note.txt",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: target.identity,
      path: "companions/data.bin",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: target.identity,
      path: "absent.txt",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 3,
      identity: target.identity,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 4,
      identity: target.identity,
      path: "companions/helper.sh",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: sibling.identity,
      path: "companions/data.bin",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      identity: sibling.identity,
      path: "companions/note.txt",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      identity: sibling.identity,
      path: "SKILL.md",
      status: "read",
    },
  ]);

  assert.deepEqual(Buffer.from(afterRefill.results[0].bytes), targetNote);
  assert.deepEqual(Buffer.from(afterRefill.results[1].bytes), targetCompanion);
  assert.deepEqual(Buffer.from(afterRefill.results[3].bytes), sharedSkillBytes);
  assert.deepEqual(Buffer.from(afterRefill.results[4].bytes), targetScript);
  assert.deepEqual(Buffer.from(afterRefill.results[5].bytes), siblingCompanion);
  assert.deepEqual(Buffer.from(afterRefill.results[6].bytes), siblingNote);
  assert.deepEqual(Buffer.from(afterRefill.results[7].bytes), sharedSkillBytes);
  assert.notDeepEqual(
    Buffer.from(afterRefill.results[1].bytes),
    Buffer.from(afterRefill.results[5].bytes),
  );

  // Direct cache reopen with reader unavailable also succeeds offline.
  const reopenedTarget = await cacheSkillFolder({
    ...target.identity,
    cacheRoot,
    readSnapshot: unavailableReader,
  });
  const reopenedSibling = await cacheSkillFolder({
    ...sibling.identity,
    cacheRoot,
    readSnapshot: unavailableReader,
  });
  assert.equal(offlineFetches, 0);
  assert.deepEqual(reopenedTarget.files, [
    "SKILL.md",
    "companions/data.bin",
    "companions/helper.sh",
    "companions/note.txt",
  ]);
  assert.deepEqual(reopenedSibling.files, [
    "SKILL.md",
    "companions/data.bin",
    "companions/note.txt",
  ]);
  if (process.platform !== "win32") {
    const helperPath = join(reopenedTarget.path, "companions", "helper.sh");
    assert.equal((await stat(helperPath)).mode & 0o111, 0o111);
  }
});
