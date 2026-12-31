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
import { dirname, join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/offline-repack-fixture";
const primaryFolder = "skills/alpha";
const siblingFolder = "skills/beta";
const sharedText = "shared offline fixture bytes\n";
const skillText = "# Alpha\n\nSynthetic offline repack fixture.\n";
const siblingSkillText = "# Beta\n\nSynthetic sibling fixture.\n";
const scriptText = "#!/bin/sh\necho never-executed\n";
const notesText = "nested notes content\n";

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function encodeTree(entries) {
  const ordered = [...entries].sort(
    ([leftMode, leftName], [rightMode, rightName]) => {
      const left = leftName + (leftMode === "40000" ? "/" : "");
      const right = rightName + (rightMode === "40000" ? "/" : "");
      return left < right ? -1 : left > right ? 1 : 0;
    },
  );
  return Buffer.concat(
    ordered.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
}

function offsetSlice(source, leadingPadding, trailingPadding) {
  const backing = new Uint8Array(
    leadingPadding + source.byteLength + trailingPadding,
  );
  backing.fill(0xa5);
  backing.set(source, leadingPadding);
  return new Uint8Array(backing.buffer, leadingPadding, source.byteLength);
}

function buildSharedBufferView(items) {
  const segments = [];
  let cursor = 0;
  for (const [key, bytes, pad] of items) {
    cursor += pad;
    segments.push({ key, start: cursor, length: bytes.byteLength, bytes });
    cursor += bytes.byteLength + pad;
  }
  const backing = new Uint8Array(cursor);
  backing.fill(0x5a);
  const views = new Map();
  for (const segment of segments) {
    backing.set(segment.bytes, segment.start);
    views.set(
      segment.key,
      new Uint8Array(backing.buffer, segment.start, segment.length),
    );
  }
  return views;
}

function buildRevision({ scriptExecutable, label }) {
  const trees = {};
  const addTree = (entries) => {
    const body = encodeTree(entries);
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blobId = (text) => gitObjectId("blob", Buffer.from(text));

  const sharedBlob = blobId(sharedText);
  const scriptMode = scriptExecutable ? "100755" : "100644";

  const alphaNestedTree = addTree([["100644", "notes.txt", blobId(notesText)]]);
  const alphaDataTree = addTree([
    ["100644", "shared.txt", sharedBlob],
    ["40000", "nested", alphaNestedTree],
  ]);
  const alphaBinTree = addTree([[scriptMode, "run.sh", blobId(scriptText)]]);
  const alphaTree = addTree([
    ["100644", "SKILL.md", blobId(skillText)],
    ["40000", "bin", alphaBinTree],
    ["40000", "data", alphaDataTree],
  ]);

  const betaDataTree = addTree([["100644", "shared.txt", sharedBlob]]);
  const betaTree = addTree([
    ["100644", "SKILL.md", blobId(siblingSkillText)],
    ["40000", "data", betaDataTree],
  ]);

  const skillsTree = addTree([
    ["40000", "alpha", alphaTree],
    ["40000", "beta", betaTree],
  ]);
  const rootTree = addTree([["40000", "skills", skillsTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = gitObjectId("commit", commitBody);

  const expectedByFolder = {
    [primaryFolder]: [
      { path: "SKILL.md", bytes: Buffer.from(skillText), executable: false },
      {
        path: "bin/run.sh",
        bytes: Buffer.from(scriptText),
        executable: scriptExecutable,
      },
      {
        path: "data/nested/notes.txt",
        bytes: Buffer.from(notesText),
        executable: false,
      },
      {
        path: "data/shared.txt",
        bytes: Buffer.from(sharedText),
        executable: false,
      },
    ],
    [siblingFolder]: [
      {
        path: "SKILL.md",
        bytes: Buffer.from(siblingSkillText),
        executable: false,
      },
      {
        path: "data/shared.txt",
        bytes: Buffer.from(sharedText),
        executable: false,
      },
    ],
  };

  function makeGitEvidence(targetFolder) {
    // Only include the trees referenced along the pinned folder and below it,
    // constructed fresh so snapshots do not share mutable objects.
    const rawCommit = Buffer.from(commitBody);
    const subset = {};
    const readTree = (id) => {
      const encoded = trees[id];
      assert.ok(encoded, `missing fixture tree ${id}`);
      subset[id] = encoded;
      return Buffer.from(encoded, "base64");
    };
    const parseTree = (raw) => {
      const entries = [];
      for (let offset = 0; offset < raw.length;) {
        const end = raw.indexOf(0, offset);
        const next = end + 21;
        const field = raw.toString("utf8", offset, end);
        const space = field.indexOf(" ");
        entries.push({
          mode: field.slice(0, space),
          name: field.slice(space + 1),
          id: raw.toString("hex", end + 1, next),
        });
        offset = next;
      }
      return entries;
    };
    let current = rootTree;
    for (const segment of targetFolder.split("/")) {
      const child = parseTree(readTree(current)).find(
        (entry) => entry.name === segment && entry.mode === "40000",
      );
      assert.ok(child, `missing segment ${segment}`);
      current = child.id;
    }
    const queue = [current];
    while (queue.length) {
      const id = queue.pop();
      for (const entry of parseTree(readTree(id))) {
        if (entry.mode === "40000") queue.push(entry.id);
      }
    }
    return { commit: rawCommit.toString("base64"), trees: subset };
  }

  function snapshot(targetFolder, variant) {
    const baseEntries = expectedByFolder[targetFolder];
    assert.ok(baseEntries, `unknown fixture folder ${targetFolder}`);
    let entries;
    if (variant === "canonical") {
      entries = baseEntries.map((item) => ({
        path: item.path,
        kind: "file",
        executable: item.executable,
        bytes: new Uint8Array(Buffer.from(item.bytes)),
      }));
    } else {
      const sharedViews = buildSharedBufferView(
        baseEntries.map((item, index) => [
          item.path,
          item.bytes,
          13 + index * 7,
        ]),
      );
      entries = [...baseEntries].reverse().map((item, index) => {
        const raw = sharedViews.get(item.path);
        const bytes =
          index % 2 === 0 ? offsetSlice(raw, 9 + index, 5 + index) : raw;
        assert.ok(
          bytes.byteOffset > 0,
          `repacked fixture view for ${item.path} should have a non-zero byteOffset`,
        );
        return {
          path: item.path,
          kind: "file",
          executable: item.executable,
          bytes,
        };
      });
    }
    return {
      repository,
      folder: targetFolder,
      commit,
      complete: true,
      git: makeGitEvidence(targetFolder),
      entries,
    };
  }

  return {
    commit,
    expectedByFolder,
    snapshot,
  };
}

async function createTempCache(t, prefix) {
  const path = await mkdtemp(join(tmpdir(), prefix));
  const root = await realpath(path);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listPayloadFiles(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return files.sort();
}

async function assertCachedFolder(result, folder, commit, expectedEntries) {
  const sortedExpected = [...expectedEntries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const expectedPaths = sortedExpected.map((item) => item.path);

  assert.deepEqual(result.identity, { repository, folder, commit });
  assert.deepEqual(result.files, expectedPaths);
  assert.deepEqual(await listPayloadFiles(result.path), expectedPaths);

  const manifestRaw = await readFile(
    join(dirname(result.path), "manifest.json"),
    "utf8",
  );
  const manifest = JSON.parse(manifestRaw);
  const manifestByPath = new Map(
    manifest.files.map((entry) => [entry.path, entry]),
  );
  assert.equal(manifestByPath.size, sortedExpected.length);

  const metadata = [];
  for (const expected of sortedExpected) {
    const filePath = join(result.path, ...expected.path.split("/"));
    const bytes = await readFile(filePath);
    assert.deepEqual(bytes, expected.bytes, `bytes mismatch: ${expected.path}`);

    const entry = manifestByPath.get(expected.path);
    assert.ok(entry, `missing manifest entry: ${expected.path}`);
    assert.equal(
      entry.executable,
      expected.executable,
      `executable mismatch: ${expected.path}`,
    );
    assert.equal(
      entry.sha256,
      sha256(expected.bytes),
      `sha256 mismatch: ${expected.path}`,
    );

    if (process.platform !== "win32") {
      const info = await lstat(filePath);
      assert.equal(
        (info.mode & 0o7111) === 0o111,
        expected.executable,
        `file mode mismatch: ${expected.path}`,
      );
    }

    metadata.push({
      path: expected.path,
      sha256: entry.sha256,
      executable: entry.executable,
    });
  }

  return metadata;
}

async function reopenOffline(cacheRoot, folder, commit) {
  let calls = 0;
  const result = await cacheSkillFolder({
    repository,
    folder,
    commit,
    cacheRoot,
    readSnapshot: async () => {
      calls += 1;
      throw new Error("offline reopen must not call readSnapshot");
    },
  });
  assert.equal(calls, 0, "offline reopen should not invoke the reader");
  return result;
}

test("independently repacked snapshots cache identically and survive a mode-only revision", async (t) => {
  const cacheCanonical = await createTempCache(
    t,
    "folder-offline-repack-canonical-",
  );
  const cacheRepacked = await createTempCache(
    t,
    "folder-offline-repack-offset-",
  );

  const first = buildRevision({
    scriptExecutable: false,
    label: "offline repack revision one",
  });
  const second = buildRevision({
    scriptExecutable: true,
    label: "offline repack revision one",
  });

  // Only the script's Git mode changes between the two commits.
  assert.notEqual(first.commit, second.commit);
  assert.deepEqual(
    first.expectedByFolder[primaryFolder].map((item) => [
      item.path,
      item.bytes,
    ]),
    second.expectedByFolder[primaryFolder].map((item) => [
      item.path,
      item.bytes,
    ]),
  );

  // First commit: populate both isolated caches with different snapshot
  // representations (entry order, non-zero byteOffset views, sibling reuse).
  const firstMetaA = await assertCachedFolder(
    await cacheSkillFolder({
      repository,
      folder: primaryFolder,
      commit: first.commit,
      cacheRoot: cacheCanonical,
      readSnapshot: async (identity) =>
        first.snapshot(identity.folder, "canonical"),
    }),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );
  const firstMetaB = await assertCachedFolder(
    await cacheSkillFolder({
      repository,
      folder: primaryFolder,
      commit: first.commit,
      cacheRoot: cacheRepacked,
      readSnapshot: async (identity) =>
        first.snapshot(identity.folder, "repacked"),
    }),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );
  assert.deepEqual(firstMetaA, firstMetaB);

  // Populate sibling folder that reuses identical shared bytes.
  for (const [cacheRoot, variant] of [
    [cacheCanonical, "canonical"],
    [cacheRepacked, "repacked"],
  ]) {
    const siblingCached = await cacheSkillFolder({
      repository,
      folder: siblingFolder,
      commit: first.commit,
      cacheRoot,
      readSnapshot: async (identity) =>
        first.snapshot(identity.folder, variant),
    });
    await assertCachedFolder(
      siblingCached,
      siblingFolder,
      first.commit,
      first.expectedByFolder[siblingFolder],
    );
    await assertCachedFolder(
      await reopenOffline(cacheRoot, siblingFolder, first.commit),
      siblingFolder,
      first.commit,
      first.expectedByFolder[siblingFolder],
    );
  }

  // Reopen first commit offline in both caches using a reader that fails on any call.
  await assertCachedFolder(
    await reopenOffline(cacheCanonical, primaryFolder, first.commit),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );
  await assertCachedFolder(
    await reopenOffline(cacheRepacked, primaryFolder, first.commit),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );

  // Second commit: only bin/run.sh changes mode from 100644 to 100755.
  const secondMetaA = await assertCachedFolder(
    await cacheSkillFolder({
      repository,
      folder: primaryFolder,
      commit: second.commit,
      cacheRoot: cacheCanonical,
      readSnapshot: async (identity) =>
        second.snapshot(identity.folder, "canonical"),
    }),
    primaryFolder,
    second.commit,
    second.expectedByFolder[primaryFolder],
  );
  const secondMetaB = await assertCachedFolder(
    await cacheSkillFolder({
      repository,
      folder: primaryFolder,
      commit: second.commit,
      cacheRoot: cacheRepacked,
      readSnapshot: async (identity) =>
        second.snapshot(identity.folder, "repacked"),
    }),
    primaryFolder,
    second.commit,
    second.expectedByFolder[primaryFolder],
  );
  assert.deepEqual(secondMetaA, secondMetaB);
  assert.notDeepEqual(firstMetaA, secondMetaA);

  // Reopen second commit offline in both caches.
  await assertCachedFolder(
    await reopenOffline(cacheCanonical, primaryFolder, second.commit),
    primaryFolder,
    second.commit,
    second.expectedByFolder[primaryFolder],
  );
  await assertCachedFolder(
    await reopenOffline(cacheRepacked, primaryFolder, second.commit),
    primaryFolder,
    second.commit,
    second.expectedByFolder[primaryFolder],
  );

  // Confirm the first commit remains readable offline in both caches.
  await assertCachedFolder(
    await reopenOffline(cacheCanonical, primaryFolder, first.commit),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );
  await assertCachedFolder(
    await reopenOffline(cacheRepacked, primaryFolder, first.commit),
    primaryFolder,
    first.commit,
    first.expectedByFolder[primaryFolder],
  );
});
