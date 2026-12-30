import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/unicode-byte-replay";
const multibyteParent = "øya-notes";
const folder = `skills/${multibyteParent}`;
const supplementaryFile = "guide-📘.md";
const ordinarySibling = "notes.txt";
const nestedRefDir = "references/日本語";
const nestedRefPath = `${nestedRefDir}/ref.md`;

const skillBytes = Buffer.from(
  "---\nname: unicode-replay\ndescription: Synthetic multibyte path fixture\n---\nInstructions\n",
  "utf8",
);
const supplementaryBytes = Buffer.from("Supplementary file — 📘\n", "utf8");
const ordinarySiblingBytes = Buffer.from("Ordinary sibling bytes\n", "utf8");
const referenceV1Bytes = Buffer.from(
  "Reference v1 — 日本語 — résumé — 📘\n",
  "utf8",
);
const referenceV2Bytes = Buffer.from(
  "Reference v2 — 日本語 — 更新 — 📘\n",
  "utf8",
);

const siblingBlobBytes = Buffer.from(
  "Outside sibling — never cached\n",
  "utf8",
);

function hashGitObject(algorithm, type, body) {
  return createHash(algorithm)
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeGitTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const keyA = Buffer.from(a[0] === "40000" ? `${a[1]}/` : a[1], "utf8");
    const keyB = Buffer.from(b[0] === "40000" ? `${b[1]}/` : b[1], "utf8");
    return Buffer.compare(keyA, keyB);
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function buildCommitFixture({
  algorithm,
  parent,
  referenceBytes,
  timestamp,
  message,
}) {
  const allTrees = {};
  const selectedTrees = {};

  function saveTree(entries, includeInSubtree) {
    const body = encodeGitTree(entries);
    const id = hashGitObject(algorithm, "tree", body);
    const encoded = body.toString("base64");
    allTrees[id] = encoded;
    if (includeInSubtree) selectedTrees[id] = encoded;
    return id;
  }

  const blob = (bytes) => hashGitObject(algorithm, "blob", bytes);

  // Selected subtree: multibyte parent containing SKILL.md, a supplementary
  // character filename, an ordinary adjacent sibling, and a nested reference
  // under a multibyte directory with non-ASCII text.
  const nestedRefLeafTree = saveTree(
    [["100644", "ref.md", blob(referenceBytes)]],
    true,
  );
  const referencesTree = saveTree(
    [["40000", "日本語", nestedRefLeafTree]],
    true,
  );
  const selectedFolderTree = saveTree(
    [
      ["100644", "SKILL.md", blob(skillBytes)],
      ["100644", supplementaryFile, blob(supplementaryBytes)],
      ["100644", ordinarySibling, blob(ordinarySiblingBytes)],
      ["40000", "references", referencesTree],
    ],
    true,
  );

  // Outside sibling trees are part of the full commit history but are
  // deliberately excluded from the subtree snapshot handed to the cache.
  const outsideSiblingTree = saveTree(
    [["100644", "ignored.txt", blob(siblingBlobBytes)]],
    false,
  );
  const skillsTree = saveTree(
    [
      ["40000", "alpha-sibling", outsideSiblingTree],
      ["40000", multibyteParent, selectedFolderTree],
      ["40000", "omega-sibling", outsideSiblingTree],
    ],
    true,
  );
  const rootTree = saveTree(
    [
      ["100644", "README.md", blob(siblingBlobBytes)],
      ["40000", "skills", skillsTree],
    ],
    true,
  );

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parent ? `parent ${parent}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashGitObject(algorithm, "commit", commitBody);

  const entries = [
    {
      path: "SKILL.md",
      kind: "file",
      executable: false,
      bytes: skillBytes,
    },
    {
      path: supplementaryFile,
      kind: "file",
      executable: false,
      bytes: supplementaryBytes,
    },
    {
      path: ordinarySibling,
      kind: "file",
      executable: false,
      bytes: ordinarySiblingBytes,
    },
    {
      path: nestedRefPath,
      kind: "file",
      executable: false,
      bytes: referenceBytes,
    },
  ];

  return {
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees: selectedTrees },
      entries,
    },
    allTreeCount: Object.keys(allTrees).length,
    selectedTreeCount: Object.keys(selectedTrees).length,
    outsideSiblingTree,
    expectedFiles: new Map(
      entries.map((entry) => [entry.path, Buffer.from(entry.bytes)]),
    ),
  };
}

function cloneSnapshot(snapshot) {
  return {
    ...snapshot,
    git: { commit: snapshot.git.commit, trees: { ...snapshot.git.trees } },
    entries: snapshot.entries.map((entry) => ({
      ...entry,
      bytes: entry.bytes ? new Uint8Array(entry.bytes) : undefined,
    })),
  };
}

async function createSandbox(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "folder-unicode-byte-replay-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function walkStoredFiles(root, prefix = "") {
  const files = new Map();
  const entries = await readdir(
    join(root, ...prefix.split("/").filter(Boolean)),
    {
      withFileTypes: true,
    },
  );
  for (const entry of entries) {
    assert.equal(
      entry.isSymbolicLink(),
      false,
      `unexpected symlink at ${prefix ? `${prefix}/${entry.name}` : entry.name}`,
    );
    const relativeName = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      for (const [childName, childBytes] of await walkStoredFiles(
        root,
        relativeName,
      )) {
        files.set(childName, childBytes);
      }
    } else {
      assert.equal(
        entry.isFile(),
        true,
        `expected regular file at ${relativeName}`,
      );
      const bytes = await readFile(join(root, ...relativeName.split("/")));
      files.set(relativeName, bytes);
    }
  }
  return files;
}

async function assertCachedMatchesFixture(cached, fixture) {
  assert.deepEqual(cached.identity, {
    repository: fixture.snapshot.repository,
    folder: fixture.snapshot.folder,
    commit: fixture.snapshot.commit,
  });
  const expectedNames = [...fixture.expectedFiles.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(cached.files, expectedNames);

  const stored = await walkStoredFiles(cached.path);
  const storedNames = [...stored.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(storedNames, expectedNames);

  for (const [name, expectedBytes] of fixture.expectedFiles) {
    const actualBytes = stored.get(name);
    assert.ok(actualBytes, `missing stored file for ${name}`);
    assert.equal(
      Buffer.compare(actualBytes, expectedBytes),
      0,
      `byte sequence mismatch for ${name}`,
    );
  }
}

test("fixtures have Git path byte lengths that differ from character counts", () => {
  assert.notEqual(
    Buffer.byteLength(multibyteParent, "utf8"),
    multibyteParent.length,
  );
  assert.notEqual(
    Buffer.byteLength(supplementaryFile, "utf8"),
    supplementaryFile.length,
  );
  assert.equal([...supplementaryFile].length < supplementaryFile.length, true);
  assert.equal(
    Buffer.byteLength(supplementaryFile, "utf8") > supplementaryFile.length,
    true,
  );
  assert.notEqual(Buffer.byteLength(nestedRefDir, "utf8"), nestedRefDir.length);
  assert.equal(
    Buffer.byteLength(ordinarySibling, "utf8"),
    ordinarySibling.length,
  );
  assert.notEqual(
    Buffer.byteLength(referenceV1Bytes.toString("utf8"), "utf8"),
    referenceV1Bytes.toString("utf8").length,
  );
  assert.notEqual(
    Buffer.byteLength(referenceV2Bytes.toString("utf8"), "utf8"),
    referenceV2Bytes.toString("utf8").length,
  );
});

for (const algorithm of ["sha1", "sha256"]) {
  test(`caches multibyte subtree, replays offline, and keeps two commits independent (${algorithm})`, async (t) => {
    const cacheRoot = await createSandbox(t);
    const v1 = buildCommitFixture({
      algorithm,
      referenceBytes: referenceV1Bytes,
      timestamp: 1700000100,
      message: "Initial multibyte skill folder",
    });
    const v2 = buildCommitFixture({
      algorithm,
      parent: v1.snapshot.commit,
      referenceBytes: referenceV2Bytes,
      timestamp: 1700000200,
      message: "Update nested non-ASCII reference only",
    });

    assert.equal(v1.selectedTreeCount < v1.allTreeCount, true);
    assert.equal(v1.outsideSiblingTree in v1.snapshot.git.trees, false);
    assert.equal(v2.outsideSiblingTree in v2.snapshot.git.trees, false);
    assert.notEqual(v1.snapshot.commit, v2.snapshot.commit);

    let readerCalls = 0;
    const offlineReader = async () => {
      readerCalls += 1;
      throw new Error("reader unavailable");
    };

    // First commit: cache only the selected subtree.
    const cachedV1 = await cacheSkillFolder({
      repository,
      folder,
      commit: v1.snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        readerCalls += 1;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: v1.snapshot.commit,
        });
        return cloneSnapshot(v1.snapshot);
      },
    });
    assert.equal(readerCalls, 1);
    await assertCachedMatchesFixture(cachedV1, v1);

    // Reopen first commit with the reader unavailable.
    const replayedV1 = await cacheSkillFolder({
      repository,
      folder,
      commit: v1.snapshot.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.equal(readerCalls, 1);
    assert.equal(replayedV1.path, cachedV1.path);
    await assertCachedMatchesFixture(replayedV1, v1);

    // Second commit: only the nested reference changes.
    const cachedV2 = await cacheSkillFolder({
      repository,
      folder,
      commit: v2.snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        readerCalls += 1;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: v2.snapshot.commit,
        });
        return cloneSnapshot(v2.snapshot);
      },
    });
    assert.equal(readerCalls, 2);
    assert.notEqual(cachedV2.path, cachedV1.path);
    await assertCachedMatchesFixture(cachedV2, v2);

    // Reopen both commits independently with the reader unavailable.
    const replayedV2 = await cacheSkillFolder({
      repository,
      folder,
      commit: v2.snapshot.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    const recheckedV1 = await cacheSkillFolder({
      repository,
      folder,
      commit: v1.snapshot.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.equal(readerCalls, 2);
    assert.equal(replayedV2.path, cachedV2.path);
    assert.equal(recheckedV1.path, cachedV1.path);
    await assertCachedMatchesFixture(replayedV2, v2);
    await assertCachedMatchesFixture(recheckedV1, v1);

    // Confirm only the reference bytes differ between v1 and v2.
    const v1Ref = await readFile(
      join(recheckedV1.path, ...nestedRefPath.split("/")),
    );
    const v2Ref = await readFile(
      join(replayedV2.path, ...nestedRefPath.split("/")),
    );
    assert.equal(Buffer.compare(v1Ref, referenceV1Bytes), 0);
    assert.equal(Buffer.compare(v2Ref, referenceV2Bytes), 0);
    assert.notEqual(Buffer.compare(v1Ref, v2Ref), 0);
    for (const unchanged of ["SKILL.md", supplementaryFile, ordinarySibling]) {
      const a = await readFile(join(recheckedV1.path, ...unchanged.split("/")));
      const b = await readFile(join(replayedV2.path, ...unchanged.split("/")));
      assert.equal(Buffer.compare(a, b), 0);
    }
  });
}

test("rejects mismatched non-ASCII reference bytes without writing to cache", async (t) => {
  const cacheRoot = await createSandbox(t);
  const fixture = buildCommitFixture({
    algorithm: "sha1",
    referenceBytes: referenceV1Bytes,
    timestamp: 1700000300,
    message: "Tampered multibyte reference",
  });
  const tampered = cloneSnapshot(fixture.snapshot);
  const refEntry = tampered.entries.find(
    (entry) => entry.path === nestedRefPath,
  );
  refEntry.bytes = Buffer.from(referenceV2Bytes);

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot,
      readSnapshot: async () => tampered,
    }),
    /Git|match/i,
  );
  assert.deepEqual(await readdir(cacheRoot), []);
});
