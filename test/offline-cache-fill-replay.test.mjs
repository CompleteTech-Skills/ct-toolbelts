import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { inventoryOfflineFolderPins } from "../packages/core/src/folder-pin-offline-inventory.ts";

const repository = "example-org/offline-cache-fill-replay";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

function compareGitEntries(left, right) {
  const leftName = left[0] === "40000" ? `${left[1]}/` : left[1];
  const rightName = right[0] === "40000" ? `${right[1]}/` : right[1];
  return leftName < rightName ? -1 : leftName > rightName ? 1 : 0;
}

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function makeCommitSnapshots(allFiles, folders, message) {
  const root = new Map();
  for (const [path, value] of Object.entries(allFiles)) {
    const entry =
      value && typeof value === "object" && !Buffer.isBuffer(value)
        ? {
            bytes: Buffer.from(value.bytes),
            executable: Boolean(value.executable),
          }
        : { bytes: Buffer.from(value), executable: false };
    const parts = path.split("/");
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), entry);
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory.entries()]
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        return [
          value.executable ? "100755" : "100644",
          name,
          objectId("blob", value.bytes),
        ];
      })
      .sort(compareGitEntries);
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

  const snapshots = new Map();
  for (const folder of folders) {
    const prefix = `${folder}/`;
    const files = Object.entries(allFiles)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, value]) => {
        const entry =
          value && typeof value === "object" && !Buffer.isBuffer(value)
            ? {
                bytes: Buffer.from(value.bytes),
                executable: Boolean(value.executable),
              }
            : { bytes: Buffer.from(value), executable: false };
        return {
          path: path.slice(prefix.length),
          kind: "file",
          executable: entry.executable,
          bytes: entry.bytes,
        };
      })
      .sort((left, right) => comparePaths(left.path, right.path));

    snapshots.set(pinKey({ repository, folder, commit }), {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: files,
    });
  }

  return { commit, snapshots };
}

function pinKey(identity) {
  return JSON.stringify([
    identity.repository,
    identity.folder,
    identity.commit,
  ]);
}

function createOncePerPinReader(snapshots) {
  const seen = new Set();
  const callbacks = [];

  const readSnapshotOnMiss = async (identity) => {
    const copy = {
      repository: identity.repository,
      folder: identity.folder,
      commit: identity.commit,
    };
    callbacks.push(copy);
    const key = pinKey(copy);
    if (seen.has(key)) {
      throw new Error(`Reader called more than once for exact pin ${key}`);
    }
    seen.add(key);
    const snapshot = snapshots.get(key);
    if (!snapshot) {
      throw new Error(`Fixture pin absent: ${key}`);
    }
    return {
      ...snapshot,
      git: {
        commit: snapshot.git.commit,
        trees: { ...snapshot.git.trees },
      },
      entries: snapshot.entries.map((entry) => ({
        ...entry,
        bytes: Buffer.from(entry.bytes),
      })),
    };
  };

  return { readSnapshotOnMiss, callbacks };
}

function createDisabledReader() {
  let calls = 0;
  const readSnapshotOnMiss = async (identity) => {
    calls += 1;
    throw new Error(
      `Offline read must not invoke reader for ${pinKey(identity)}`,
    );
  };
  return {
    readSnapshotOnMiss,
    get calls() {
      return calls;
    },
  };
}

function summarizeResults(output) {
  return output.results.map(
    ({ requestIndex, fileIndex, identity, path, status }) => ({
      requestIndex,
      fileIndex,
      identity,
      path,
      status,
    }),
  );
}

test("subset cache fill replays every complementary byte offline including empty and binary files", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-cache-fill-replay-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const skillText = Buffer.from("# Replay Skill\n\nFixture content.\n");
  const emptyBytes = Buffer.alloc(0);
  const binaryBytes = Buffer.from([
    0x00, 0x01, 0x02, 0x7f, 0x80, 0x81, 0xc0, 0xfe, 0xff, 0x00, 0x2a,
  ]);
  const guideBytes = Buffer.from("Guide line 1\r\nGuide line 2\n");
  const scriptBytes = Buffer.from("#!/bin/sh\n# never executed fixture\n");

  const folder = "skills/replay";
  const allFiles = {
    [`${folder}/SKILL.md`]: skillText,
    [`${folder}/empty.txt`]: emptyBytes,
    [`${folder}/assets/data.bin`]: binaryBytes,
    [`${folder}/assets/empty.bin`]: emptyBytes,
    [`${folder}/notes/guide.md`]: guideBytes,
    [`${folder}/scripts/noop.sh`]: { bytes: scriptBytes, executable: true },
  };
  const { commit, snapshots } = makeCommitSnapshots(
    allFiles,
    [folder],
    "single folder replay fixture",
  );
  const requestPin = {
    repository: "GitHub.com/Example-Org/Offline-Cache-Fill-Replay",
    folder,
    commit,
  };
  const canonicalPin = { repository, folder, commit };
  const absentPin = { repository, folder, commit: "e".repeat(40) };

  const reader = createOncePerPinReader(snapshots);

  const initial = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: reader.readSnapshotOnMiss,
    requests: [
      {
        ...requestPin,
        files: ["SKILL.md", "empty.txt", "missing-before.txt"],
      },
    ],
  });

  assert.deepEqual(summarizeResults(initial), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: requestPin,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: requestPin,
      path: "empty.txt",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: requestPin,
      path: "missing-before.txt",
      status: "missing-file",
    },
  ]);
  assert.deepEqual(Buffer.from(initial.results[0].bytes), skillText);
  assert.equal(initial.results[1].bytes.byteLength, 0);
  assert.equal("bytes" in initial.results[2], false);
  assert.deepEqual(reader.callbacks, [canonicalPin]);

  const inventory = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [requestPin, absentPin],
  });
  assert.equal(inventory[0].status, "available");
  assert.deepEqual(inventory[0].folder.identity, canonicalPin);
  assert.deepEqual(inventory[0].folder.files, [
    "SKILL.md",
    "assets/data.bin",
    "assets/empty.bin",
    "empty.txt",
    "notes/guide.md",
    "scripts/noop.sh",
  ]);
  assert.deepEqual(inventory[1], { status: "missing" });

  const disabled = createDisabledReader();
  const replay = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: disabled.readSnapshotOnMiss,
    requests: [
      {
        ...canonicalPin,
        files: [
          "assets/data.bin",
          "assets/empty.bin",
          "notes/guide.md",
          "scripts/noop.sh",
          "SKILL.md",
          "missing-after.txt",
        ],
      },
    ],
  });

  assert.equal(disabled.calls, 0);
  assert.deepEqual(
    replay.results.map(({ path, status }) => [path, status]),
    [
      ["assets/data.bin", "read"],
      ["assets/empty.bin", "read"],
      ["notes/guide.md", "read"],
      ["scripts/noop.sh", "read"],
      ["SKILL.md", "read"],
      ["missing-after.txt", "missing-file"],
    ],
  );
  assert.deepEqual(Buffer.from(replay.results[0].bytes), binaryBytes);
  assert.equal(replay.results[1].bytes.byteLength, 0);
  assert.deepEqual(Buffer.from(replay.results[2].bytes), guideBytes);
  assert.deepEqual(Buffer.from(replay.results[3].bytes), scriptBytes);
  assert.deepEqual(Buffer.from(replay.results[4].bytes), skillText);
  assert.equal("bytes" in replay.results[5], false);

  replay.results[0].bytes[0] = 0x55;
  assert.equal(binaryBytes[0], 0x00);

  const reread = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: disabled.readSnapshotOnMiss,
    requests: [{ ...canonicalPin, files: ["assets/data.bin"] }],
  });
  assert.equal(disabled.calls, 0);
  assert.deepEqual(Buffer.from(reread.results[0].bytes), binaryBytes);
});

test("interleaves two revisions with identical SKILL.md and repeats with a sibling folder at the same commit", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "offline-cache-fill-interleave-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const sharedSkill = Buffer.from("# Shared Skill\n\nSame across pins.\n");
  const emptyBytes = Buffer.alloc(0);

  const alphaV1Companion = Buffer.from("alpha revision 1 companion\n");
  const alphaV1Binary = Buffer.from([0x00, 0x10, 0x80, 0xfe, 0x01]);
  const alphaV1Only = Buffer.from("present only in alpha v1\n");

  const betaV1Companion = Buffer.from("beta sibling companion at commit 1\n");
  const betaV1Binary = Buffer.from([0xff, 0x20, 0x90, 0x00, 0x02]);
  const betaV1Only = Buffer.from("present only in beta sibling\n");

  const alphaV2Companion = Buffer.from("alpha revision 2 companion\n");
  const alphaV2Binary = Buffer.from([0x00, 0x30, 0xa0, 0xfd, 0x03]);
  const alphaV2Only = Buffer.from("present only in alpha v2\n");

  const commit1 = makeCommitSnapshots(
    {
      "skills/alpha/SKILL.md": sharedSkill,
      "skills/alpha/companion.txt": alphaV1Companion,
      "skills/alpha/empty.txt": emptyBytes,
      "skills/alpha/assets/payload.bin": alphaV1Binary,
      "skills/alpha/only-v1.txt": alphaV1Only,
      "skills/beta/SKILL.md": sharedSkill,
      "skills/beta/companion.txt": betaV1Companion,
      "skills/beta/empty.txt": emptyBytes,
      "skills/beta/assets/payload.bin": betaV1Binary,
      "skills/beta/only-beta.txt": betaV1Only,
    },
    ["skills/alpha", "skills/beta"],
    "commit 1 with alpha and sibling beta",
  );

  const commit2 = makeCommitSnapshots(
    {
      "skills/alpha/SKILL.md": sharedSkill,
      "skills/alpha/companion.txt": alphaV2Companion,
      "skills/alpha/empty.txt": emptyBytes,
      "skills/alpha/assets/payload.bin": alphaV2Binary,
      "skills/alpha/only-v2.txt": alphaV2Only,
    },
    ["skills/alpha"],
    "commit 2 with updated alpha companion files",
  );

  assert.notEqual(commit1.commit, commit2.commit);

  const snapshots = new Map([
    ...commit1.snapshots.entries(),
    ...commit2.snapshots.entries(),
  ]);
  const reader = createOncePerPinReader(snapshots);

  const rev1 = { repository, folder: "skills/alpha", commit: commit1.commit };
  const rev2 = { repository, folder: "skills/alpha", commit: commit2.commit };
  const sibling = { repository, folder: "skills/beta", commit: commit1.commit };
  const missingPin = {
    repository,
    folder: "skills/alpha",
    commit: "f".repeat(40),
  };

  // Phase A: interleave subset reads for rev1 and rev2, plus an absent pin
  // and a repeat request for rev1 inside the same batch.
  const firstFill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: reader.readSnapshotOnMiss,
    requests: [
      { ...rev1, files: ["SKILL.md", "only-v2.txt", "assets/payload.bin"] },
      { ...rev2, files: ["SKILL.md", "only-v1.txt", "empty.txt"] },
      { ...missingPin, files: ["SKILL.md"] },
      { ...rev1, files: ["companion.txt"] },
    ],
  });

  assert.deepEqual(summarizeResults(firstFill), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: rev1,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: rev1,
      path: "only-v2.txt",
      status: "missing-file",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: rev1,
      path: "assets/payload.bin",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 0,
      identity: rev2,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 1,
      fileIndex: 1,
      identity: rev2,
      path: "only-v1.txt",
      status: "missing-file",
    },
    {
      requestIndex: 1,
      fileIndex: 2,
      identity: rev2,
      path: "empty.txt",
      status: "read",
    },
    {
      requestIndex: 2,
      fileIndex: 0,
      identity: missingPin,
      path: "SKILL.md",
      status: "missing-pin",
    },
    {
      requestIndex: 3,
      fileIndex: 0,
      identity: rev1,
      path: "companion.txt",
      status: "read",
    },
  ]);
  assert.deepEqual(Buffer.from(firstFill.results[0].bytes), sharedSkill);
  assert.equal("bytes" in firstFill.results[1], false);
  assert.deepEqual(Buffer.from(firstFill.results[2].bytes), alphaV1Binary);
  assert.deepEqual(Buffer.from(firstFill.results[3].bytes), sharedSkill);
  assert.equal("bytes" in firstFill.results[4], false);
  assert.equal(firstFill.results[5].bytes.byteLength, 0);
  assert.equal("bytes" in firstFill.results[6], false);
  assert.deepEqual(Buffer.from(firstFill.results[7].bytes), alphaV1Companion);
  assert.deepEqual(reader.callbacks, [rev1, rev2, missingPin]);

  // Phase B: reopen through inventoryOfflineFolderPins. Sibling at commit 1
  // must still be missing even though skills/alpha at commit 1 is cached.
  const inventoryBeforeSibling = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [rev1, rev2, sibling, missingPin],
  });
  assert.equal(inventoryBeforeSibling[0].status, "available");
  assert.deepEqual(inventoryBeforeSibling[0].folder.identity, rev1);
  assert.deepEqual(inventoryBeforeSibling[0].folder.files, [
    "SKILL.md",
    "assets/payload.bin",
    "companion.txt",
    "empty.txt",
    "only-v1.txt",
  ]);
  assert.equal(inventoryBeforeSibling[1].status, "available");
  assert.deepEqual(inventoryBeforeSibling[1].folder.identity, rev2);
  assert.deepEqual(inventoryBeforeSibling[1].folder.files, [
    "SKILL.md",
    "assets/payload.bin",
    "companion.txt",
    "empty.txt",
    "only-v2.txt",
  ]);
  assert.deepEqual(inventoryBeforeSibling[2], { status: "missing" });
  assert.deepEqual(inventoryBeforeSibling[3], { status: "missing" });

  // Phase C: replay complementary files of rev1 and rev2 with reader disabled.
  const disabledRevisions = createDisabledReader();
  const revisionReplay = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: disabledRevisions.readSnapshotOnMiss,
    requests: [
      { ...rev1, files: ["only-v1.txt", "empty.txt", "only-v2.txt"] },
      {
        ...rev2,
        files: ["companion.txt", "assets/payload.bin", "only-v2.txt"],
      },
    ],
  });
  assert.equal(disabledRevisions.calls, 0);
  assert.deepEqual(
    revisionReplay.results.map(({ identity, path, status }) => [
      identity.commit,
      path,
      status,
    ]),
    [
      [commit1.commit, "only-v1.txt", "read"],
      [commit1.commit, "empty.txt", "read"],
      [commit1.commit, "only-v2.txt", "missing-file"],
      [commit2.commit, "companion.txt", "read"],
      [commit2.commit, "assets/payload.bin", "read"],
      [commit2.commit, "only-v2.txt", "read"],
    ],
  );
  assert.deepEqual(Buffer.from(revisionReplay.results[0].bytes), alphaV1Only);
  assert.equal(revisionReplay.results[1].bytes.byteLength, 0);
  assert.equal("bytes" in revisionReplay.results[2], false);
  assert.deepEqual(
    Buffer.from(revisionReplay.results[3].bytes),
    alphaV2Companion,
  );
  assert.deepEqual(Buffer.from(revisionReplay.results[4].bytes), alphaV2Binary);
  assert.deepEqual(Buffer.from(revisionReplay.results[5].bytes), alphaV2Only);

  // Phase D: fill a subset of the sibling folder at commit 1, reopen via
  // inventory, and replay complementary files offline.
  const siblingFill = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: reader.readSnapshotOnMiss,
    requests: [{ ...sibling, files: ["SKILL.md", "empty.txt", "only-v1.txt"] }],
  });
  assert.deepEqual(summarizeResults(siblingFill), [
    {
      requestIndex: 0,
      fileIndex: 0,
      identity: sibling,
      path: "SKILL.md",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 1,
      identity: sibling,
      path: "empty.txt",
      status: "read",
    },
    {
      requestIndex: 0,
      fileIndex: 2,
      identity: sibling,
      path: "only-v1.txt",
      status: "missing-file",
    },
  ]);
  assert.deepEqual(Buffer.from(siblingFill.results[0].bytes), sharedSkill);
  assert.equal(siblingFill.results[1].bytes.byteLength, 0);
  assert.equal("bytes" in siblingFill.results[2], false);
  assert.deepEqual(reader.callbacks, [rev1, rev2, missingPin, sibling]);

  const inventoryAfterSibling = await inventoryOfflineFolderPins({
    cacheRoot,
    pins: [rev1, sibling, rev2],
  });
  assert.equal(inventoryAfterSibling[0].status, "available");
  assert.equal(inventoryAfterSibling[1].status, "available");
  assert.equal(inventoryAfterSibling[2].status, "available");
  assert.deepEqual(inventoryAfterSibling[1].folder.identity, sibling);
  assert.deepEqual(inventoryAfterSibling[1].folder.files, [
    "SKILL.md",
    "assets/payload.bin",
    "companion.txt",
    "empty.txt",
    "only-beta.txt",
  ]);
  assert.notEqual(
    inventoryAfterSibling[0].folder.path,
    inventoryAfterSibling[1].folder.path,
  );
  assert.notEqual(
    inventoryAfterSibling[0].folder.path,
    inventoryAfterSibling[2].folder.path,
  );

  const disabledSibling = createDisabledReader();
  const siblingReplay = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: disabledSibling.readSnapshotOnMiss,
    requests: [
      {
        ...sibling,
        files: [
          "companion.txt",
          "assets/payload.bin",
          "only-beta.txt",
          "only-v1.txt",
        ],
      },
      {
        ...rev1,
        files: ["only-beta.txt", "companion.txt", "assets/payload.bin"],
      },
    ],
  });
  assert.equal(disabledSibling.calls, 0);
  assert.deepEqual(
    siblingReplay.results.map(({ identity, path, status }) => [
      identity.folder,
      path,
      status,
    ]),
    [
      ["skills/beta", "companion.txt", "read"],
      ["skills/beta", "assets/payload.bin", "read"],
      ["skills/beta", "only-beta.txt", "read"],
      ["skills/beta", "only-v1.txt", "missing-file"],
      ["skills/alpha", "only-beta.txt", "missing-file"],
      ["skills/alpha", "companion.txt", "read"],
      ["skills/alpha", "assets/payload.bin", "read"],
    ],
  );
  assert.deepEqual(
    Buffer.from(siblingReplay.results[0].bytes),
    betaV1Companion,
  );
  assert.deepEqual(Buffer.from(siblingReplay.results[1].bytes), betaV1Binary);
  assert.deepEqual(Buffer.from(siblingReplay.results[2].bytes), betaV1Only);
  assert.equal("bytes" in siblingReplay.results[3], false);
  assert.equal("bytes" in siblingReplay.results[4], false);
  assert.deepEqual(
    Buffer.from(siblingReplay.results[5].bytes),
    alphaV1Companion,
  );
  assert.deepEqual(Buffer.from(siblingReplay.results[6].bytes), alphaV1Binary);
});
