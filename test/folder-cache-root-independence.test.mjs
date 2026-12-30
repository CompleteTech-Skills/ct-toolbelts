import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/synthetic-root-independence";
const folder = "skills/nested/helper";

const skillBytes = Buffer.from(
  "---\nname: helper\ndescription: Synthetic nested skill fixture\n---\nInert instructions only.\n",
  "utf8",
);
const guideBytes = Buffer.from(
  "Ordinary text guide.\r\nSecond line for byte-exact replay.\n",
  "utf8",
);
const binaryBytes = Buffer.from([
  0x00, 0x01, 0x02, 0x7f, 0x80, 0xfe, 0xff, 0x10, 0x20, 0x0d, 0x0a, 0x00, 0xc3,
  0x28, 0x9a, 0xbc,
]);
const siblingFileName = "outside-only.txt";
const siblingBytes = Buffer.from(
  "Sibling outside the pinned skill folder; must never be cached.\n",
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

function buildFixture(algorithm) {
  const allTrees = {};
  const selectedTrees = {};

  function saveTree(entries, includeInSnapshot) {
    const body = encodeGitTree(entries);
    const id = hashGitObject(algorithm, "tree", body);
    const encoded = body.toString("base64");
    allTrees[id] = encoded;
    if (includeInSnapshot) selectedTrees[id] = encoded;
    return id;
  }

  const blob = (bytes) => hashGitObject(algorithm, "blob", bytes);

  const notesTree = saveTree([["100644", "guide.txt", blob(guideBytes)]], true);
  const assetsTree = saveTree(
    [["100644", "sample.bin", blob(binaryBytes)]],
    true,
  );
  const helperTree = saveTree(
    [
      ["100644", "SKILL.md", blob(skillBytes)],
      ["40000", "assets", assetsTree],
      ["40000", "notes", notesTree],
    ],
    true,
  );

  // Sibling directory and file outside the pinned nested folder.
  const siblingTree = saveTree(
    [["100644", siblingFileName, blob(siblingBytes)]],
    false,
  );
  const nestedTree = saveTree(
    [
      ["40000", "helper", helperTree],
      ["40000", "outside-sibling", siblingTree],
    ],
    true,
  );
  const skillsTree = saveTree(
    [
      ["100644", siblingFileName, blob(siblingBytes)],
      ["40000", "nested", nestedTree],
    ],
    true,
  );
  const rootTree = saveTree(
    [
      ["100644", "README.md", blob(siblingBytes)],
      ["40000", "skills", skillsTree],
    ],
    true,
  );

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nSynthetic nested skill with outside sibling (${algorithm})\n`,
    "utf8",
  );
  const commit = hashGitObject(algorithm, "commit", commitBody);

  const entries = [
    { path: "SKILL.md", kind: "file", executable: false, bytes: skillBytes },
    {
      path: "assets/sample.bin",
      kind: "file",
      executable: false,
      bytes: binaryBytes,
    },
    {
      path: "notes/guide.txt",
      kind: "file",
      executable: false,
      bytes: guideBytes,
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
    siblingTree,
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

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function assertInsideRoot(root, candidate, label) {
  const rel = relative(root, candidate);
  assert.ok(
    rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel),
    `${label} should be inside ${root}, got ${candidate}`,
  );
}

function assertOutsideRoot(root, candidate, label) {
  const rel = relative(root, candidate);
  assert.ok(
    rel.startsWith("..") || isAbsolute(rel),
    `${label} should be outside ${root}, got ${candidate}`,
  );
}

async function assertMissing(path) {
  await assert.rejects(lstat(path), (error) => {
    assert.equal(error?.code, "ENOENT");
    return true;
  });
}

async function createTempRoot(t, prefix) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function walkFiles(root, prefix = "") {
  const files = new Map();
  const dir = prefix ? join(root, ...prefix.split("/")) : root;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert.equal(entry.isSymbolicLink(), false, `unexpected symlink at ${rel}`);
    if (entry.isDirectory()) {
      for (const [childPath, childBytes] of await walkFiles(root, rel)) {
        files.set(childPath, childBytes);
      }
    } else {
      assert.equal(entry.isFile(), true, `expected regular file at ${rel}`);
      files.set(rel, await readFile(join(root, ...rel.split("/"))));
    }
  }
  return files;
}

async function assertCachedMatches(cached, fixture, expectedRoot, label) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: fixture.snapshot.commit,
  });
  assertInsideRoot(expectedRoot, cached.path, `${label} path`);

  const expectedPaths = [...fixture.expectedFiles.keys()].sort(comparePaths);
  assert.deepEqual(cached.files, expectedPaths);

  const stored = await walkFiles(cached.path);
  const storedPaths = [...stored.keys()].sort(comparePaths);
  assert.deepEqual(storedPaths, expectedPaths);

  for (const [path, expectedBytes] of fixture.expectedFiles) {
    const actualBytes = stored.get(path);
    assert.ok(actualBytes, `${label}: missing file ${path}`);
    assert.equal(
      Buffer.compare(actualBytes, expectedBytes),
      0,
      `${label}: byte mismatch for ${path}`,
    );
  }

  // Verify the sibling file and directory are absent from the entire cache root.
  const allCachedEntries = await walkFiles(expectedRoot);
  for (const [path, bytes] of allCachedEntries) {
    assert.equal(
      path.includes("outside-sibling"),
      false,
      `${label}: unexpected sibling directory entry ${path}`,
    );
    assert.equal(
      path.includes(siblingFileName),
      false,
      `${label}: unexpected sibling file ${path}`,
    );
    assert.equal(
      bytes.includes(siblingBytes),
      false,
      `${label}: sibling bytes leaked into ${path}`,
    );
  }
}

for (const algorithm of ["sha1", "sha256"]) {
  test(`independent cache roots do not share snapshots and replay offline (${algorithm})`, async (t) => {
    const firstRoot = await createTempRoot(
      t,
      `folder-cache-root-a-${algorithm}-`,
    );
    const secondRoot = await createTempRoot(
      t,
      `folder-cache-root-b-${algorithm}-`,
    );
    const fixture = buildFixture(algorithm);

    assert.equal(fixture.selectedTreeCount < fixture.allTreeCount, true);
    assert.equal(fixture.siblingTree in fixture.snapshot.git.trees, false);

    // 1. Populate the first temporary root.
    let firstPopulateCalls = 0;
    const firstCached = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot: firstRoot,
      readSnapshot: async (identity) => {
        firstPopulateCalls += 1;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: fixture.snapshot.commit,
        });
        return cloneSnapshot(fixture.snapshot);
      },
    });
    assert.equal(firstPopulateCalls, 1);
    await assertCachedMatches(firstCached, fixture, firstRoot, "first fill");

    // 2. Reopen the first root without a reader that can supply data.
    let firstOfflineCalls = 0;
    const firstReplayed = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot: firstRoot,
      readSnapshot: async () => {
        firstOfflineCalls += 1;
        throw new Error("reader unavailable");
      },
    });
    assert.equal(firstOfflineCalls, 0);
    assert.equal(firstReplayed.path, firstCached.path);
    await assertCachedMatches(
      firstReplayed,
      fixture,
      firstRoot,
      "first offline replay",
    );

    // 3. Request the identical pin under a fresh second root offline; it must
    // require its own snapshot rather than reusing the first root.
    let secondOfflineCalls = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository,
        folder,
        commit: fixture.snapshot.commit,
        cacheRoot: secondRoot,
        readSnapshot: async (identity) => {
          secondOfflineCalls += 1;
          assert.deepEqual(identity, {
            repository,
            folder,
            commit: fixture.snapshot.commit,
          });
          throw new Error("reader unavailable");
        },
      }),
      /reader unavailable/,
    );
    assert.equal(secondOfflineCalls, 1);
    assert.deepEqual(await readdir(secondRoot), []);

    // 4. Populate the second root with its own snapshot read.
    let secondPopulateCalls = 0;
    const secondCached = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot: secondRoot,
      readSnapshot: async (identity) => {
        secondPopulateCalls += 1;
        assert.deepEqual(identity, {
          repository,
          folder,
          commit: fixture.snapshot.commit,
        });
        return cloneSnapshot(fixture.snapshot);
      },
    });
    assert.equal(secondPopulateCalls, 1);
    assertOutsideRoot(firstRoot, secondCached.path, "second cached path");
    assert.notEqual(secondCached.path, firstCached.path);
    await assertCachedMatches(secondCached, fixture, secondRoot, "second fill");

    // 5. Remove the first temporary fixture completely.
    await rm(firstRoot, { recursive: true, force: true });
    await assertMissing(firstRoot);

    // 6. Replay the second root offline and verify exact paths and bytes.
    let finalOfflineCalls = 0;
    const secondReplayed = await cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot: secondRoot,
      readSnapshot: async () => {
        finalOfflineCalls += 1;
        throw new Error("reader unavailable");
      },
    });
    assert.equal(finalOfflineCalls, 0);
    assert.equal(secondReplayed.path, secondCached.path);
    assertOutsideRoot(firstRoot, secondReplayed.path, "second replayed path");
    await assertCachedMatches(
      secondReplayed,
      fixture,
      secondRoot,
      "second offline replay",
    );
    await assertMissing(firstRoot);
  });
}

test("rejects snapshot containing an outside sibling without writing to a fresh root", async (t) => {
  const freshRoot = await createTempRoot(t, "folder-cache-root-reject-");
  const fixture = buildFixture("sha1");
  const polluted = cloneSnapshot(fixture.snapshot);
  polluted.entries.push({
    path: `../outside-sibling/${siblingFileName}`,
    kind: "file",
    executable: false,
    bytes: siblingBytes,
  });

  let calls = 0;
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: fixture.snapshot.commit,
      cacheRoot: freshRoot,
      readSnapshot: async () => {
        calls += 1;
        return polluted;
      },
    }),
    /Invalid snapshot entry path/,
  );
  assert.equal(calls, 1);
  assert.deepEqual(await readdir(freshRoot), []);
});
