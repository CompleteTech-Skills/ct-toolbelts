import test from "node:test";
import assert from "node:assert/strict";
import { Buffer, isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/ancestor-byte-names";
const segments = ["collections", "tools", "demo"];
const folder = segments.join("/");

const skillBytes = Buffer.from(
  "---\nname: demo\ndescription: Ancestor non-UTF-8 sibling fixture\n---\nUse guide.md.\n",
  "utf8",
);
const guideBytes = Buffer.from(
  "Selected folder content remains valid UTF-8.\n",
  "utf8",
);
const badFileBytes = Buffer.from("Unsupported name inside selected tree.\n");

// Raw byte sequences that are invalid UTF-8 and sort before ('!' = 0x21)
// and after ('~' = 0x7e) lowercase ASCII branch names in Git tree order.
const invalidBeforeName = (label) =>
  Buffer.concat([Buffer.from([0x21, 0xff]), Buffer.from(`-${label}`, "ascii")]);
const invalidAfterName = (label) =>
  Buffer.concat([
    Buffer.from([0x7e, 0x80, 0xfe]),
    Buffer.from(`-${label}`, "ascii"),
  ]);

function hashGitObject(algorithm, type, body) {
  return createHash(algorithm)
    .update(Buffer.from(`${type} ${body.length}\0`, "ascii"))
    .update(body)
    .digest("hex");
}

function encodeGitTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftName = Buffer.isBuffer(left[1])
      ? left[1]
      : Buffer.from(left[1], "utf8");
    const rightName = Buffer.isBuffer(right[1])
      ? right[1]
      : Buffer.from(right[1], "utf8");
    const leftKey =
      left[0] === "40000"
        ? Buffer.concat([leftName, Buffer.from("/")])
        : leftName;
    const rightKey =
      right[0] === "40000"
        ? Buffer.concat([rightName, Buffer.from("/")])
        : rightName;
    return Buffer.compare(leftKey, rightKey);
  });

  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => {
      const nameBytes = Buffer.isBuffer(name)
        ? name
        : Buffer.from(name, "utf8");
      return [
        Buffer.from(`${mode} `, "ascii"),
        nameBytes,
        Buffer.from([0]),
        Buffer.from(id, "hex"),
      ];
    }),
  );
}

function parseTreeEntryNames(rawTree, width) {
  const names = [];
  for (let offset = 0; offset < rawTree.length;) {
    const nul = rawTree.indexOf(0, offset);
    assert.ok(nul > offset, "tree entry must have a NUL terminator");
    const space = rawTree.indexOf(0x20, offset);
    assert.ok(space > offset && space < nul, "tree entry must have a mode");
    names.push(rawTree.subarray(space + 1, nul));
    offset = nul + 1 + width;
    assert.ok(offset <= rawTree.length, "tree entry must include object id");
  }
  return names;
}

function buildCommitFixture({
  algorithm,
  timestamp,
  message,
  badInSelectedRoot = false,
  badInNestedDir = false,
}) {
  const trees = {};
  const saveTree = (entries) => {
    const body = encodeGitTree(entries);
    const id = hashGitObject(algorithm, "tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blob = (bytes) => hashGitObject(algorithm, "blob", bytes);

  const referencesEntries = [["100644", "guide.md", blob(guideBytes)]];
  if (badInNestedDir) {
    referencesEntries.push([
      "100644",
      invalidAfterName("nested"),
      blob(badFileBytes),
    ]);
  }
  const referencesTree = saveTree(referencesEntries);

  const selectedEntries = [
    ["100644", "SKILL.md", blob(skillBytes)],
    ["40000", "references", referencesTree],
  ];
  if (badInSelectedRoot) {
    selectedEntries.push([
      "100644",
      invalidBeforeName("selected"),
      blob(badFileBytes),
    ]);
  }
  const selectedTree = saveTree(selectedEntries);

  // Build ancestor trees bottom-up. Each ancestor has a non-UTF-8 sibling
  // sorting before the requested branch and another sorting after it.
  // Unrelated sibling tree bodies and blobs are deliberately omitted.
  let branchId = selectedTree;
  const ancestorIds = [];
  for (let depth = segments.length - 1; depth >= 0; depth--) {
    const branchName = segments[depth];
    const beforeSibling = invalidBeforeName(`depth-${depth}`);
    const afterSibling = invalidAfterName(`depth-${depth}`);
    const siblingTreeId = hashGitObject(
      algorithm,
      "tree",
      Buffer.from(`omitted-sibling-tree-${depth}`, "ascii"),
    );
    const siblingBlobId = blob(
      Buffer.from(`omitted-sibling-blob-${depth}`, "ascii"),
    );
    branchId = saveTree([
      ["40000", beforeSibling, siblingTreeId],
      ["40000", branchName, branchId],
      ["100644", afterSibling, siblingBlobId],
    ]);
    ancestorIds.unshift({
      depth,
      branchName,
      treeId: branchId,
      beforeSibling,
      afterSibling,
    });
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${branchId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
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
      path: "references/guide.md",
      kind: "file",
      executable: false,
      bytes: guideBytes,
    },
  ];
  if (badInSelectedRoot || badInNestedDir) {
    entries.push({
      path: "bad.txt",
      kind: "file",
      executable: false,
      bytes: badFileBytes,
    });
  }

  return {
    identity: { repository, folder, commit },
    ancestorIds,
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries,
    },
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
    await mkdtemp(join(tmpdir(), "folder-ancestor-byte-names-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function walkStoredFiles(root) {
  const files = new Map();
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
      const relPath = relative(root, fullPath).split(sep).join("/");
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink at ${relPath}`,
      );
      if (entry.isDirectory()) {
        await visit(fullPath);
      } else {
        assert.equal(
          entry.isFile(),
          true,
          `expected regular file at ${relPath}`,
        );
        files.set(relPath, await readFile(fullPath));
      }
    }
  }
  await visit(root);
  return files;
}

async function assertExpectedFolder(cached, identity) {
  assert.deepEqual(cached.identity, identity);
  assert.deepEqual(cached.files, ["SKILL.md", "references/guide.md"]);
  const stored = await walkStoredFiles(cached.path);
  assert.deepEqual([...stored.keys()].sort(), [
    "SKILL.md",
    "references/guide.md",
  ]);
  assert.equal(Buffer.compare(stored.get("SKILL.md"), skillBytes), 0);
  assert.equal(
    Buffer.compare(stored.get("references/guide.md"), guideBytes),
    0,
  );
}

test("synthetic ancestor siblings are invalid UTF-8 positioned before and after each branch", () => {
  const fixture = buildCommitFixture({
    algorithm: "sha1",
    timestamp: 1700001000,
    message: "Verify byte-level ancestor fixture layout",
  });
  const width = 20;

  assert.equal(fixture.ancestorIds.length, 3);
  for (const ancestor of fixture.ancestorIds) {
    const rawTree = Buffer.from(
      fixture.snapshot.git.trees[ancestor.treeId],
      "base64",
    );
    const names = parseTreeEntryNames(rawTree, width);
    assert.equal(names.length, 3);
    assert.equal(isUtf8(names[0]), false);
    assert.equal(Buffer.compare(names[0], ancestor.beforeSibling), 0);
    assert.equal(isUtf8(names[1]), true);
    assert.equal(names[1].toString("utf8"), ancestor.branchName);
    assert.equal(isUtf8(names[2]), false);
    assert.equal(Buffer.compare(names[2], ancestor.afterSibling), 0);
  }
});

for (const algorithm of ["sha1", "sha256"]) {
  test(`allows non-UTF-8 ancestor siblings and rejects non-UTF-8 names inside selected subtree (${algorithm})`, async (t) => {
    const cacheRoot = await createSandbox(t);
    const valid = buildCommitFixture({
      algorithm,
      timestamp: 1700001100,
      message: "Valid selected folder under non-UTF-8 ancestor siblings",
    });
    const badRoot = buildCommitFixture({
      algorithm,
      timestamp: 1700001200,
      message: "Non-UTF-8 file inside selected folder root",
      badInSelectedRoot: true,
    });
    const badNested = buildCommitFixture({
      algorithm,
      timestamp: 1700001300,
      message: "Non-UTF-8 file inside selected subfolder",
      badInNestedDir: true,
    });

    assert.equal(
      new Set([
        valid.identity.commit,
        badRoot.identity.commit,
        badNested.identity.commit,
      ]).size,
      3,
    );

    let initialCalls = 0;
    const published = await cacheSkillFolder({
      ...valid.identity,
      cacheRoot,
      readSnapshot: async (identity) => {
        initialCalls += 1;
        assert.deepEqual(identity, valid.identity);
        return cloneSnapshot(valid.snapshot);
      },
    });
    assert.equal(initialCalls, 1);
    await assertExpectedFolder(published, valid.identity);

    let offlineCalls = 0;
    const offlineReader = async () => {
      offlineCalls += 1;
      throw new Error("reader unavailable");
    };

    // Reopen the valid pin offline with the reader unavailable.
    const reopened = await cacheSkillFolder({
      ...valid.identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.equal(offlineCalls, 0);
    assert.equal(reopened.path, published.path);
    await assertExpectedFolder(reopened, valid.identity);

    const cacheEntriesAfterValid = (await readdir(cacheRoot)).sort();

    // Reject a separate revision with a non-UTF-8 name in the selected root.
    await assert.rejects(
      cacheSkillFolder({
        ...badRoot.identity,
        cacheRoot,
        readSnapshot: async () => cloneSnapshot(badRoot.snapshot),
      }),
      /Invalid UTF-8 in Git folder/,
    );

    // Reject a separate revision with a non-UTF-8 name inside a subdirectory.
    await assert.rejects(
      cacheSkillFolder({
        ...badNested.identity,
        cacheRoot,
        readSnapshot: async () => cloneSnapshot(badNested.snapshot),
      }),
      /Invalid UTF-8 in Git folder/,
    );

    // Confirm neither rejection left a partial cache entry or staging folder.
    assert.deepEqual((await readdir(cacheRoot)).sort(), cacheEntriesAfterValid);

    // Confirm neither rejected pin has a partial cache hit offline.
    for (const bad of [badRoot, badNested]) {
      let missCalls = 0;
      await assert.rejects(
        cacheSkillFolder({
          ...bad.identity,
          cacheRoot,
          readSnapshot: async () => {
            missCalls += 1;
            throw new Error("reader unavailable");
          },
        }),
        /reader unavailable/,
      );
      assert.equal(missCalls, 1);
    }

    // Confirm the original valid pin still reads cleanly offline.
    const rechecked = await cacheSkillFolder({
      ...valid.identity,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    assert.equal(offlineCalls, 0);
    assert.equal(rechecked.path, published.path);
    await assertExpectedFolder(rechecked, valid.identity);
  });
}
