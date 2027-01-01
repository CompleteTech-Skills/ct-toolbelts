import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import {
  compareCachedSkillFolderRevisions,
  compareCachedSkillFolderRevisionsDetailed,
} from "../packages/core/src/folder-offline-revision-diff.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/mode-turnover-skills";
const folder = "skills/mode-turnover";

function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function buildSnapshot(files, parentCommit, timestamp) {
  const trees = {};
  const writeTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return comparePaths(keyA, keyB);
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

  const root = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let current = root;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: gitObjectId("blob", file.bytes),
    });
  }

  const encodeTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, encodeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let tree = encodeTree(root);
  for (const segment of folder.split("/").reverse()) {
    tree = writeTree([["40000", segment, tree]]);
  }
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parent = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBytes = Buffer.from(
    `tree ${tree}\n${parent}author ${author}\ncommitter ${author}\n\nfixture ${timestamp}\n`,
  );
  const sortedEntries = [...files]
    .sort((left, right) => comparePaths(left.path, right.path))
    .map((file) => ({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    }));

  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: sortedEntries,
  };
}

function expectedManifestFiles(files) {
  return [...files]
    .sort((left, right) => comparePaths(left.path, right.path))
    .map((file) => ({
      path: file.path,
      sha256: sha256Hex(file.bytes),
      executable: file.executable,
    }));
}

async function readManifestJson(cached) {
  const manifestPath = join(dirname(cached.path), "manifest.json");
  return JSON.parse(await readFile(manifestPath, "utf8"));
}

async function assertCachedPinMetadata(cached, identity, files) {
  const expectedFiles = expectedManifestFiles(files);
  assert.deepEqual(cached.identity, identity);
  assert.deepEqual(
    cached.files,
    expectedFiles.map((entry) => entry.path),
  );

  const manifest = await readManifestJson(cached);
  assert.equal(manifest.complete, true);
  assert.deepEqual(manifest.identity, identity);
  assert.deepEqual(manifest.files, expectedFiles);

  if (process.platform !== "win32") {
    for (const entry of expectedFiles) {
      const info = await lstat(join(cached.path, ...entry.path.split("/")));
      assert.equal(
        info.mode & 0o111,
        entry.executable ? 0o111 : 0,
        `mode bits for ${entry.path} at ${identity.commit}`,
      );
    }
  }
}

test("offline reuse preserves mode metadata across toggled identical-byte copies", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-copy-mode-turnover-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const skillBytes = Buffer.from(
    "---\nname: mode-turnover\ndescription: Offline mode fixture\n---\n",
  );
  const sharedBytes = Buffer.from("#!/bin/sh\necho identical-fixture-bytes\n");
  const emptyBytes = Buffer.alloc(0);

  const buildPinFiles = (alphaExecutable, betaExecutable) => [
    { path: "SKILL.md", bytes: skillBytes, executable: false },
    { path: "bin/alpha.sh", bytes: sharedBytes, executable: alphaExecutable },
    { path: "bin/beta.sh", bytes: sharedBytes, executable: betaExecutable },
    { path: "bin/gamma.sh", bytes: sharedBytes, executable: false },
    { path: "bin/delta.sh", bytes: sharedBytes, executable: true },
    { path: "bin/empty.txt", bytes: emptyBytes, executable: false },
  ];

  const pin1Files = buildPinFiles(false, true);
  const pin2Files = buildPinFiles(true, false);
  const pin3Files = buildPinFiles(false, true);

  const pin1Snapshot = buildSnapshot(pin1Files, undefined, 1700000201);
  const pin2Snapshot = buildSnapshot(
    pin2Files,
    pin1Snapshot.commit,
    1700000202,
  );
  const pin3Snapshot = buildSnapshot(
    pin3Files,
    pin2Snapshot.commit,
    1700000203,
  );

  const pin1 = { repository, folder, commit: pin1Snapshot.commit };
  const pin2 = { repository, folder, commit: pin2Snapshot.commit };
  const pin3 = { repository, folder, commit: pin3Snapshot.commit };
  const absentPin = {
    repository,
    folder,
    commit: "deadbeef".repeat(5),
  };

  assert.equal(
    new Set([pin1.commit, pin2.commit, pin3.commit, absentPin.commit]).size,
    4,
  );

  const seeded = new Map([
    [pin1.commit, { identity: pin1, files: pin1Files, snapshot: pin1Snapshot }],
    [pin2.commit, { identity: pin2, files: pin2Files, snapshot: pin2Snapshot }],
    [pin3.commit, { identity: pin3, files: pin3Files, snapshot: pin3Snapshot }],
  ]);

  const seedCalls = [];
  const seededPaths = new Map();
  for (const { identity, files, snapshot } of seeded.values()) {
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        seedCalls.push(requested.commit);
        return snapshot;
      },
    });
    seededPaths.set(identity.commit, cached.path);
    await assertCachedPinMetadata(cached, identity, files);
  }
  assert.deepEqual(seedCalls, [pin1.commit, pin2.commit, pin3.commit]);
  assert.equal(new Set(seededPaths.values()).size, 3);

  // Confirm identical bytes share the same SHA-256 across all four named copies
  // and all three pins even where the executable flag reverses.
  const sharedHash = sha256Hex(sharedBytes);
  const emptyHash = sha256Hex(emptyBytes);
  for (const { identity, files } of seeded.values()) {
    const manifestFiles = expectedManifestFiles(files);
    for (const name of [
      "bin/alpha.sh",
      "bin/beta.sh",
      "bin/gamma.sh",
      "bin/delta.sh",
    ]) {
      const entry = manifestFiles.find((file) => file.path === name);
      assert.ok(entry, `missing ${name} at ${identity.commit}`);
      assert.equal(entry.sha256, sharedHash);
    }
    const emptyEntry = manifestFiles.find(
      (file) => file.path === "bin/empty.txt",
    );
    assert.ok(emptyEntry);
    assert.equal(emptyEntry.sha256, emptyHash);
    assert.equal(emptyEntry.executable, false);
  }

  // Disable retrieval after seeding: any attempt for a seeded pin throws.
  const missCalls = [];
  const readSnapshotOnMiss = async (identity) => {
    missCalls.push(identity.commit);
    assert.equal(
      identity.commit,
      absentPin.commit,
      `seeded pin must not be refetched: ${identity.commit}`,
    );
    throw new Error("retrieval disabled after seeding");
  };

  const requests = [
    {
      ...pin1,
      files: [
        "bin/alpha.sh",
        "bin/beta.sh",
        "bin/empty.txt",
        "bin/alpha.sh",
        "bin/gamma.sh",
        "bin/delta.sh",
        "SKILL.md",
      ],
    },
    {
      ...absentPin,
      files: ["bin/alpha.sh", "bin/empty.txt", "bin/missing.sh"],
    },
    {
      ...pin2,
      files: [
        "bin/alpha.sh",
        "bin/beta.sh",
        "bin/empty.txt",
        "bin/beta.sh",
        "bin/gamma.sh",
        "bin/delta.sh",
        "SKILL.md",
      ],
    },
    {
      ...pin3,
      files: [
        "bin/alpha.sh",
        "bin/beta.sh",
        "bin/empty.txt",
        "bin/gamma.sh",
        "bin/delta.sh",
        "SKILL.md",
      ],
    },
    {
      ...pin1,
      files: ["bin/alpha.sh", "bin/beta.sh", "bin/empty.txt"],
    },
  ];

  const selected = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss,
    requests,
  });
  assert.deepEqual(missCalls, [absentPin.commit]);

  const streamed = [];
  for await (const item of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      readSnapshotOnMiss,
      requests,
    },
    2,
  )) {
    streamed.push(item);
  }
  assert.deepEqual(missCalls, [absentPin.commit, absentPin.commit]);
  assert.deepEqual(streamed, selected.results);

  const expectedByPath = new Map([
    ["SKILL.md", skillBytes],
    ["bin/alpha.sh", sharedBytes],
    ["bin/beta.sh", sharedBytes],
    ["bin/gamma.sh", sharedBytes],
    ["bin/delta.sh", sharedBytes],
    ["bin/empty.txt", emptyBytes],
  ]);

  let expectedCount = 0;
  for (const [requestIndex, request] of requests.entries()) {
    for (const [fileIndex, path] of request.files.entries()) {
      const result = selected.results[expectedCount++];
      assert.equal(result.requestIndex, requestIndex);
      assert.equal(result.fileIndex, fileIndex);
      assert.deepEqual(result.identity, {
        repository: request.repository,
        folder: request.folder,
        commit: request.commit,
      });
      assert.equal(result.path, path);

      if (request.commit === absentPin.commit) {
        assert.equal(result.status, "missing-pin");
      } else {
        assert.equal(result.status, "read");
        assert.deepEqual(Buffer.from(result.bytes), expectedByPath.get(path));
      }
    }
  }
  assert.equal(selected.results.length, expectedCount);

  // Repeated selection returns independent byte buffers.
  const firstAlpha = selected.results[0];
  const repeatedAlpha = selected.results[3];
  assert.equal(firstAlpha.status, "read");
  assert.equal(repeatedAlpha.status, "read");
  assert.notStrictEqual(firstAlpha.bytes, repeatedAlpha.bytes);
  firstAlpha.bytes[0] = 0x58;
  assert.deepEqual(Buffer.from(repeatedAlpha.bytes), sharedBytes);

  // Compare all pairwise revision differences across the three seeded pins.
  const toggledPair = ["bin/alpha.sh", "bin/beta.sh"];
  const cases = [
    { from: pin1, to: pin2, executableOnly: toggledPair },
    { from: pin2, to: pin1, executableOnly: toggledPair },
    { from: pin2, to: pin3, executableOnly: toggledPair },
    { from: pin3, to: pin2, executableOnly: toggledPair },
    { from: pin1, to: pin3, executableOnly: [] },
    { from: pin3, to: pin1, executableOnly: [] },
    { from: pin1, to: pin1, executableOnly: [] },
    { from: pin2, to: pin2, executableOnly: [] },
    { from: pin3, to: pin3, executableOnly: [] },
  ];

  for (const { from, to, executableOnly } of cases) {
    const expectedDiff = {
      complete: true,
      identities: { from, to },
      added: [],
      removed: [],
      byteChanged: [],
      executableOnly,
      executableChanged: [],
    };
    const diff = await compareCachedSkillFolderRevisions({
      from,
      to,
      cacheRoot,
    });
    assert.deepEqual(diff, expectedDiff);

    const detailed = await compareCachedSkillFolderRevisionsDetailed({
      from,
      to,
      cacheRoot,
    });
    assert.deepEqual(detailed, {
      ...expectedDiff,
      emptyDirectories: { added: [], removed: [] },
    });
  }

  // Pairwise diffs with the absent pin remain incomplete and report only the absent pin.
  for (const [from, to, missing] of [
    [pin1, absentPin, [absentPin]],
    [absentPin, pin2, [absentPin]],
    [absentPin, absentPin, [absentPin, absentPin]],
  ]) {
    const expectedIncomplete = {
      complete: false,
      identities: { from, to },
      missing,
    };
    assert.deepEqual(
      await compareCachedSkillFolderRevisions({ from, to, cacheRoot }),
      expectedIncomplete,
    );
    assert.deepEqual(
      await compareCachedSkillFolderRevisionsDetailed({ from, to, cacheRoot }),
      expectedIncomplete,
    );
  }

  // Rereading earlier pins offline still returns their original metadata and manifests.
  const disabledReader = async () => {
    throw new Error("seeded pins must reopen offline");
  };
  for (const { identity, files } of seeded.values()) {
    const reopened = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: disabledReader,
    });
    assert.equal(reopened.path, seededPaths.get(identity.commit));
    await assertCachedPinMetadata(reopened, identity, files);
  }
});
