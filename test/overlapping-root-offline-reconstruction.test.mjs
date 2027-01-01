import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/overlapping-root-fixture";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

function buildCommitSnapshot(allFiles, message) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(allFiles)) {
    const parts = path.split("/");
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), Buffer.from(bytes));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, buildTree(value)];
        return ["100644", name, objectId("blob", value)];
      });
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
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    commitBody,
    trees,
    forFolder(folder) {
      const prefix = folder === "." ? "" : `${folder}/`;
      const entries = Object.entries(allFiles)
        .filter(([path]) => folder === "." || path.startsWith(prefix))
        .map(([path, bytes]) => ({
          path: folder === "." ? path : path.slice(prefix.length),
          kind: "file",
          executable: false,
          bytes: Buffer.from(bytes),
        }));
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries,
      };
    },
  };
}

function buildManifest(allFiles) {
  return new Map(
    Object.entries(allFiles).map(([path, bytes]) => {
      const copy = Buffer.from(bytes);
      return [path, { bytes: copy, digest: sha256(copy) }];
    }),
  );
}

test("reconstructs shared files offline across root and nested folder boundaries and preserves older pins", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "overlapping-root-offline-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const rootCache = join(root, "cache-root");
  const outerCache = join(root, "cache-outer");
  const innerCache = join(root, "cache-inner");
  await Promise.all([mkdir(rootCache), mkdir(outerCache), mkdir(innerCache)]);

  const rootFolder = ".";
  const outerFolder = "skills/outer";
  const innerFolder = "skills/outer/inner";

  const filesV1 = {
    "SKILL.md": Buffer.from("root skill v1\n"),
    "skills/outer/SKILL.md": Buffer.from("outer skill v1\n"),
    "skills/outer/inner/SKILL.md": Buffer.from("inner skill v1\n"),
    "skills/outer/inner/empty.txt": Buffer.alloc(0),
    "skills/outer/inner/a/notes.txt": Buffer.from("notes from a v1\n"),
    "skills/outer/inner/b/notes.txt": Buffer.from("notes from b v1\n"),
    "skills/outer/inner/data.bin": Buffer.from([0, 255, 1, 128, 42, 7]),
    "skills/outer/inner/script.sh": Buffer.from("#!/bin/sh\nexit 99\n"),
  };
  const manifestV1 = buildManifest(filesV1);
  const builtV1 = buildCommitSnapshot(filesV1, "overlapping root v1");
  const commitV1 = builtV1.commit;

  const populateMisses = [];
  const populate = async (cacheRoot, folder, built) => {
    const snapshot = built.forFolder(folder);
    await cacheSkillFolder({
      repository,
      folder,
      commit: built.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        populateMisses.push({ cacheRoot, ...identity });
        assert.equal(identity.folder, folder);
        assert.equal(identity.commit, built.commit);
        return snapshot;
      },
    });
  };

  // Populate three independent cache roots, each with just one folder snapshot.
  await populate(rootCache, rootFolder, builtV1);
  await populate(outerCache, outerFolder, builtV1);
  await populate(innerCache, innerFolder, builtV1);

  assert.equal(populateMisses.length, 3);

  // Shared canonical paths inside skills/outer/inner, including empty file
  // and distinct files sharing the basename "notes.txt".
  const sharedPaths = [
    "skills/outer/inner/SKILL.md",
    "skills/outer/inner/empty.txt",
    "skills/outer/inner/a/notes.txt",
    "skills/outer/inner/b/notes.txt",
    "skills/outer/inner/data.bin",
    "skills/outer/inner/script.sh",
  ];

  // Confirm the identically named fixtures really carry distinct bytes.
  assert.notEqual(
    manifestV1.get("skills/outer/inner/a/notes.txt").digest,
    manifestV1.get("skills/outer/inner/b/notes.txt").digest,
  );
  assert.notEqual(
    manifestV1.get("SKILL.md").digest,
    manifestV1.get("skills/outer/SKILL.md").digest,
  );
  assert.notEqual(
    manifestV1.get("skills/outer/SKILL.md").digest,
    manifestV1.get("skills/outer/inner/SKILL.md").digest,
  );

  const relativeTo = (canonicalPath, folder) =>
    folder === "." ? canonicalPath : canonicalPath.slice(folder.length + 1);

  const assertOfflineMatchesManifest = async (
    cacheRoot,
    folder,
    commit,
    canonicalPaths,
    manifest,
  ) => {
    const requestedFiles = canonicalPaths.map((path) =>
      relativeTo(path, folder),
    );
    let missCalls = 0;
    const output = await copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: async () => {
        missCalls += 1;
        throw new Error("unexpected cache miss while reading offline");
      },
      requests: [
        {
          repository,
          folder,
          commit,
          files: requestedFiles,
        },
      ],
    });
    assert.equal(missCalls, 0);
    assert.equal(output.results.length, canonicalPaths.length);

    const byCanonical = new Map();
    for (const [index, canonicalPath] of canonicalPaths.entries()) {
      const result = output.results[index];
      const expected = manifest.get(canonicalPath);
      assert.equal(result.requestIndex, 0);
      assert.equal(result.fileIndex, index);
      assert.deepEqual(result.identity, { repository, folder, commit });
      assert.equal(result.path, requestedFiles[index]);
      assert.equal(result.status, "read");
      assert.deepEqual(Buffer.from(result.bytes), expected.bytes);
      assert.equal(sha256(result.bytes), expected.digest);
      byCanonical.set(canonicalPath, result.bytes);
    }
    return byCanonical;
  };

  // Reconstruct the exact same shared files offline from each boundary.
  const fromRootV1 = await assertOfflineMatchesManifest(
    rootCache,
    rootFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );
  const fromOuterV1 = await assertOfflineMatchesManifest(
    outerCache,
    outerFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );
  const fromInnerV1 = await assertOfflineMatchesManifest(
    innerCache,
    innerFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );

  for (const canonicalPath of sharedPaths) {
    assert.deepEqual(
      Buffer.from(fromRootV1.get(canonicalPath)),
      Buffer.from(fromOuterV1.get(canonicalPath)),
    );
    assert.deepEqual(
      Buffer.from(fromOuterV1.get(canonicalPath)),
      Buffer.from(fromInnerV1.get(canonicalPath)),
    );
  }
  assert.equal(fromRootV1.get("skills/outer/inner/empty.txt").byteLength, 0);
  assert.equal(fromOuterV1.get("skills/outer/inner/empty.txt").byteLength, 0);
  assert.equal(fromInnerV1.get("skills/outer/inner/empty.txt").byteLength, 0);
  assert.notEqual(
    sha256(fromInnerV1.get("skills/outer/inner/a/notes.txt")),
    sha256(fromInnerV1.get("skills/outer/inner/b/notes.txt")),
  );

  // Confirm each boundary's own SKILL.md matches the manifest and differs from the others.
  await assertOfflineMatchesManifest(
    rootCache,
    rootFolder,
    commitV1,
    ["SKILL.md", "skills/outer/SKILL.md", "skills/outer/inner/SKILL.md"],
    manifestV1,
  );
  await assertOfflineMatchesManifest(
    outerCache,
    outerFolder,
    commitV1,
    ["skills/outer/SKILL.md", "skills/outer/inner/SKILL.md"],
    manifestV1,
  );
  await assertOfflineMatchesManifest(
    innerCache,
    innerFolder,
    commitV1,
    ["skills/outer/inner/SKILL.md"],
    manifestV1,
  );

  // Confirm each cache root only holds its own single folder snapshot.
  for (const [cacheRoot, foreignFolder] of [
    [rootCache, outerFolder],
    [outerCache, innerFolder],
    [innerCache, rootFolder],
  ]) {
    let missCalls = 0;
    const result = await copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: async () => {
        missCalls += 1;
        throw new Error("offline miss");
      },
      requests: [
        {
          repository,
          folder: foreignFolder,
          commit: commitV1,
          files: ["SKILL.md"],
        },
      ],
    });
    assert.equal(missCalls, 1);
    assert.equal(result.results.length, 1);
    assert.equal(result.results[0].status, "missing-pin");
  }

  // Mutating returned bytes must not alter cached offline contents.
  const mutated = fromInnerV1.get("skills/outer/inner/data.bin");
  mutated[0] = 99;
  const rereadInner = await assertOfflineMatchesManifest(
    innerCache,
    innerFolder,
    commitV1,
    ["skills/outer/inner/data.bin"],
    manifestV1,
  );
  assert.deepEqual(
    Buffer.from(rereadInner.get("skills/outer/inner/data.bin")),
    filesV1["skills/outer/inner/data.bin"],
  );

  // Give only the outer folder a newer pin (commitV2).
  const filesV2 = {
    ...filesV1,
    "skills/outer/SKILL.md": Buffer.from("outer skill v2\n"),
    "skills/outer/inner/SKILL.md": Buffer.from("inner skill v2\n"),
    "skills/outer/inner/a/notes.txt": Buffer.from("notes from a v2\n"),
    "skills/outer/inner/b/notes.txt": Buffer.from("notes from b v2\n"),
    "skills/outer/inner/data.bin": Buffer.from([9, 8, 7, 6]),
  };
  const manifestV2 = buildManifest(filesV2);
  const builtV2 = buildCommitSnapshot(filesV2, "overlapping root v2");
  const commitV2 = builtV2.commit;
  assert.notEqual(commitV2, commitV1);

  await populate(outerCache, outerFolder, builtV2);

  // outerCache now serves commitV2 with the updated manifest bytes...
  const outerV2 = await assertOfflineMatchesManifest(
    outerCache,
    outerFolder,
    commitV2,
    sharedPaths,
    manifestV2,
  );
  assert.notEqual(
    sha256(outerV2.get("skills/outer/inner/a/notes.txt")),
    manifestV1.get("skills/outer/inner/a/notes.txt").digest,
  );
  assert.notEqual(
    sha256(outerV2.get("skills/outer/inner/b/notes.txt")),
    manifestV1.get("skills/outer/inner/b/notes.txt").digest,
  );
  assert.equal(outerV2.get("skills/outer/inner/empty.txt").byteLength, 0);

  // ...while every older pin request keeps its exact original bytes offline.
  await assertOfflineMatchesManifest(
    outerCache,
    outerFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );
  await assertOfflineMatchesManifest(
    rootCache,
    rootFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );
  await assertOfflineMatchesManifest(
    innerCache,
    innerFolder,
    commitV1,
    sharedPaths,
    manifestV1,
  );

  // Cache roots that did not receive commitV2 still report missing-pin offline.
  for (const [cacheRoot, folder] of [
    [rootCache, rootFolder],
    [innerCache, innerFolder],
  ]) {
    let missCalls = 0;
    const output = await copyOfflineSkillFolderFiles({
      cacheRoot,
      readSnapshotOnMiss: async () => {
        missCalls += 1;
        throw new Error("offline miss");
      },
      requests: [{ repository, folder, commit: commitV2, files: ["SKILL.md"] }],
    });
    assert.equal(missCalls, 1);
    assert.equal(output.results.length, 1);
    assert.equal(output.results[0].status, "missing-pin");
  }
});
