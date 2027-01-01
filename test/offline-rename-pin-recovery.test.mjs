import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runRenamedFileRetry } from "../packages/core/src/folder-retry-renamed-files.ts";
import {
  captureOfflineFolderInventory,
  compareOfflineFolderReadiness,
} from "../packages/core/src/offline-folder-readiness-transition.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-rename-pin-recovery";
const oldFolder = "skills/old-name";
const newFolder = "skills/new-name";
const unrelatedFolder = "skills/unrelated";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function makeCommitFixture(repo, filesByFolder, message) {
  const root = new Map();
  for (const [folder, files] of Object.entries(filesByFolder)) {
    for (const [path, entry] of Object.entries(files)) {
      const parts = `${folder}/${path}`.split("/");
      let node = root;
      for (const segment of parts.slice(0, -1)) {
        if (!node.has(segment)) node.set(segment, new Map());
        node = node.get(segment);
      }
      node.set(parts.at(-1), {
        bytes: Buffer.from(entry.bytes),
        executable: Boolean(entry.executable),
      });
    }
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => {
        const leftIsDir = directory.get(left) instanceof Map;
        const rightIsDir = directory.get(right) instanceof Map;
        return Buffer.compare(
          Buffer.from(`${left}${leftIsDir ? "/" : ""}`),
          Buffer.from(`${right}${rightIsDir ? "/" : ""}`),
        );
      })
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [
              value.executable ? "100755" : "100644",
              name,
              objectId("blob", value.bytes),
            ],
      );
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootTree = buildTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  const snapshots = new Map(
    Object.entries(filesByFolder).map(([folder, files]) => [
      folder,
      {
        repository: repo,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: Object.entries(files).map(([path, entry]) => ({
          path,
          kind: "file",
          executable: Boolean(entry.executable),
          bytes: Buffer.from(entry.bytes),
        })),
      },
    ]),
  );

  return { commit, snapshots };
}

function file(text, executable = false) {
  return { bytes: Buffer.from(text), executable };
}

function pinKey(identity) {
  return `${identity.folder}@${identity.commit}`;
}

function summarizeResults(results) {
  return results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
    requestIndex,
    fileIndex,
    folder: identity.folder,
    commit: identity.commit,
    path,
    status,
  }));
}

async function createSandbox(t) {
  const rawRoot = await mkdtemp(join(tmpdir(), "offline-rename-pin-"));
  const root = await realpath(rawRoot);
  t.after(() => rm(rawRoot, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return { root, cacheRoot };
}

test("recovers a renamed folder pin across two commits and reports readiness transitions", async (t) => {
  const { root, cacheRoot } = await createSandbox(t);
  const markerPath = join(root, "executed-marker");

  const oldSkillBytes = Buffer.from("# Old Name\nOriginal revision\n");
  const oldNotesBytes = Buffer.from("original notes v1\n");
  const newSkillBytes = Buffer.from("# New Name\nRenamed revision\n");
  const newNotesBytes = Buffer.from("renamed notes v2\n");
  const unrelatedV2SkillBytes = Buffer.from("# Unrelated\nSecond revision\n");
  const unrelatedV2GuideBytes = Buffer.from("unrelated guide v2\n");

  const c1 = makeCommitFixture(
    repository,
    {
      [oldFolder]: {
        "SKILL.md": file(oldSkillBytes),
        "notes.md": file(oldNotesBytes),
        "run.sh": file(`#!/bin/sh\necho ran > "${markerPath}"\n`, true),
      },
      [unrelatedFolder]: {
        "SKILL.md": file("# Unrelated\nFirst revision\n"),
      },
    },
    "commit 1: original folder",
  );

  const c2 = makeCommitFixture(
    repository,
    {
      [newFolder]: {
        "SKILL.md": file(newSkillBytes),
        "notes.md": file(newNotesBytes),
        "run.sh": file(`#!/bin/sh\necho ran > "${markerPath}"\n`, true),
      },
      [unrelatedFolder]: {
        "SKILL.md": file(unrelatedV2SkillBytes),
        "guide.md": file(unrelatedV2GuideBytes),
      },
    },
    "commit 2: rename old-name to new-name",
  );

  // Seed only the original folder at commit 1.
  const seedSnap = c1.snapshots.get(oldFolder);
  await cacheSkillFolder({
    ...seedSnap,
    cacheRoot,
    readSnapshot: async () => seedSnap,
  });

  const oldAtC1 = { repository, folder: oldFolder, commit: c1.commit };
  const oldAtC2 = { repository, folder: oldFolder, commit: c2.commit };
  const newAtC2 = { repository, folder: newFolder, commit: c2.commit };
  const unrelatedAtC2 = {
    repository,
    folder: unrelatedFolder,
    commit: c2.commit,
  };
  const trackedPins = [oldAtC1, oldAtC2, newAtC2, unrelatedAtC2];

  const before = await captureOfflineFolderInventory({
    cacheRoot,
    pins: trackedPins,
  });
  assert.deepEqual(
    before.entries.map((entry) => [
      pinKey(entry.identity),
      entry.result.status,
    ]),
    [
      [pinKey(oldAtC1), "available"],
      [pinKey(oldAtC2), "missing"],
      [pinKey(newAtC2), "missing"],
      [pinKey(unrelatedAtC2), "missing"],
    ],
  );

  const snapshotByKey = new Map([
    [pinKey(oldAtC1), c1.snapshots.get(oldFolder)],
    [pinKey(newAtC2), c2.snapshots.get(newFolder)],
    [pinKey(unrelatedAtC2), c2.snapshots.get(unrelatedFolder)],
  ]);

  let interruptNewFolder = true;
  const readCalls = [];
  const readSnapshot = async (identity) => {
    const key = pinKey(identity);
    readCalls.push(key);
    if (key === pinKey(newAtC2) && interruptNewFolder) {
      throw new Error("interrupted snapshot retrieval");
    }
    const found = snapshotByKey.get(key);
    if (!found) {
      throw new Error("folder absent at requested commit");
    }
    return found;
  };

  const run = await runRenamedFileRetry({
    cacheRoot,
    readSnapshot,
    requests: [
      {
        ...oldAtC1,
        files: ["SKILL.md", "notes.md", "absent-v1.md"],
      },
      {
        ...oldAtC2,
        files: ["SKILL.md"],
      },
      {
        ...newAtC2,
        files: ["SKILL.md", "notes.md", "absent-v2.md"],
      },
      {
        ...unrelatedAtC2,
        files: ["SKILL.md", "guide.md", "absent-unrelated.md"],
      },
    ],
  });

  // Already-seeded oldAtC1 must not trigger a snapshot read.
  assert.deepEqual(
    [...readCalls].sort(),
    [pinKey(oldAtC2), pinKey(newAtC2), pinKey(unrelatedAtC2)].sort(),
  );

  assert.deepEqual(summarizeResults(run.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: oldFolder,
      commit: c1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: oldFolder,
      commit: c1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder: oldFolder,
      commit: c1.commit,
      path: "absent-v1.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: oldFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: newFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: newFolder,
      commit: c2.commit,
      path: "notes.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      folder: newFolder,
      commit: c2.commit,
      path: "absent-v2.md",
      status: "missing-pin",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 2,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "absent-unrelated.md",
      status: "missing-file",
    },
  ]);

  const oldSkillRef = run.results[0].bytes;
  const oldNotesRef = run.results[1].bytes;
  const unrelatedSkillRef = run.results[7].bytes;
  const unrelatedGuideRef = run.results[8].bytes;
  assert.deepEqual(Buffer.from(oldSkillRef), oldSkillBytes);
  assert.deepEqual(Buffer.from(oldNotesRef), oldNotesBytes);
  assert.deepEqual(Buffer.from(unrelatedSkillRef), unrelatedV2SkillBytes);
  assert.deepEqual(Buffer.from(unrelatedGuideRef), unrelatedV2GuideBytes);

  const afterInterrupt = await captureOfflineFolderInventory({
    cacheRoot,
    pins: trackedPins,
  });
  const interruptReport = compareOfflineFolderReadiness(before, afterInterrupt);
  assert.deepEqual(
    interruptReport.stillAvailable.map((item) => item.identity),
    [oldAtC1],
  );
  assert.deepEqual(
    interruptReport.recovered.map((item) => item.identity),
    [unrelatedAtC2],
  );
  assert.deepEqual(
    interruptReport.stillMissing.map((item) => item.identity),
    [oldAtC2, newAtC2],
  );
  assert.equal(interruptReport.lost.length, 0);
  assert.equal(interruptReport.newlyRequested.length, 0);
  assert.equal(interruptReport.notRequested.length, 0);
  assert.equal(interruptReport.stillError.length, 0);
  assert.equal(interruptReport.becameError.length, 0);
  assert.equal(interruptReport.becameMissing.length, 0);

  // Clear the simulated interruption and retry failed pins.
  interruptNewFolder = false;
  readCalls.length = 0;
  const afterRetryResults = await run.retryFailedPins();

  // Only the previously failed pins are revisited.
  assert.deepEqual(
    [...readCalls].sort(),
    [pinKey(oldAtC2), pinKey(newAtC2)].sort(),
  );

  assert.deepEqual(summarizeResults(afterRetryResults), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: oldFolder,
      commit: c1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: oldFolder,
      commit: c1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder: oldFolder,
      commit: c1.commit,
      path: "absent-v1.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: oldFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: newFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: newFolder,
      commit: c2.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      folder: newFolder,
      commit: c2.commit,
      path: "absent-v2.md",
      status: "missing-file",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 1,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 3,
      fileIndex: 2,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "absent-unrelated.md",
      status: "missing-file",
    },
  ]);

  // Bytes from the initial pass remain untouched after retrying.
  assert.strictEqual(afterRetryResults[0].bytes, oldSkillRef);
  assert.strictEqual(afterRetryResults[1].bytes, oldNotesRef);
  assert.strictEqual(afterRetryResults[7].bytes, unrelatedSkillRef);
  assert.strictEqual(afterRetryResults[8].bytes, unrelatedGuideRef);
  assert.deepEqual(Buffer.from(afterRetryResults[4].bytes), newSkillBytes);
  assert.deepEqual(Buffer.from(afterRetryResults[5].bytes), newNotesBytes);

  const afterRetry = await captureOfflineFolderInventory({
    cacheRoot,
    pins: trackedPins,
  });
  const retryReport = compareOfflineFolderReadiness(afterInterrupt, afterRetry);
  assert.deepEqual(
    retryReport.stillAvailable.map((item) => item.identity),
    [oldAtC1, unrelatedAtC2],
  );
  assert.deepEqual(
    retryReport.recovered.map((item) => item.identity),
    [newAtC2],
  );
  assert.deepEqual(
    retryReport.stillMissing.map((item) => item.identity),
    [oldAtC2],
  );
  assert.equal(retryReport.lost.length, 0);
  assert.equal(retryReport.stillError.length, 0);
  assert.equal(retryReport.becameError.length, 0);
  assert.equal(retryReport.becameMissing.length, 0);

  const overallReport = compareOfflineFolderReadiness(before, afterRetry);
  assert.deepEqual(
    overallReport.stillAvailable.map((item) => item.identity),
    [oldAtC1],
  );
  assert.deepEqual(
    overallReport.recovered.map((item) => item.identity),
    [newAtC2, unrelatedAtC2],
  );
  assert.deepEqual(
    overallReport.stillMissing.map((item) => item.identity),
    [oldAtC2],
  );

  // Repeat lookup of cached folders with retrieval completely disabled.
  let disabledCalls = 0;
  const offlineReplay = await runRenamedFileRetry({
    cacheRoot,
    readSnapshot: async () => {
      disabledCalls += 1;
      throw new Error("snapshot retrieval must remain disabled");
    },
    requests: [
      {
        ...oldAtC1,
        files: ["SKILL.md", "notes.md", "absent-v1.md"],
      },
      {
        ...newAtC2,
        files: ["SKILL.md", "notes.md", "absent-v2.md"],
      },
      {
        ...unrelatedAtC2,
        files: ["SKILL.md", "guide.md", "absent-unrelated.md"],
      },
    ],
  });

  assert.equal(disabledCalls, 0);
  assert.deepEqual(summarizeResults(offlineReplay.results), [
    {
      requestIndex: 0,
      fileIndex: 0,
      folder: oldFolder,
      commit: c1.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      folder: oldFolder,
      commit: c1.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      folder: oldFolder,
      commit: c1.commit,
      path: "absent-v1.md",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      folder: newFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      folder: newFolder,
      commit: c2.commit,
      path: "notes.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      folder: newFolder,
      commit: c2.commit,
      path: "absent-v2.md",
      status: "missing-file",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 1,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "guide.md",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 2,
      folder: unrelatedFolder,
      commit: c2.commit,
      path: "absent-unrelated.md",
      status: "missing-file",
    },
  ]);

  assert.deepEqual(Buffer.from(offlineReplay.results[0].bytes), oldSkillBytes);
  assert.deepEqual(Buffer.from(offlineReplay.results[1].bytes), oldNotesBytes);
  assert.deepEqual(Buffer.from(offlineReplay.results[3].bytes), newSkillBytes);
  assert.deepEqual(Buffer.from(offlineReplay.results[4].bytes), newNotesBytes);
  assert.deepEqual(
    Buffer.from(offlineReplay.results[6].bytes),
    unrelatedV2SkillBytes,
  );
  assert.deepEqual(
    Buffer.from(offlineReplay.results[7].bytes),
    unrelatedV2GuideBytes,
  );

  // Fixture scripts must never have been executed.
  await assert.rejects(() => readFile(markerPath), { code: "ENOENT" });
});
