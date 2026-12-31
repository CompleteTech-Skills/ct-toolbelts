import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/mode-reversal-skills";
const folder = "skills/demo";
const helperPath = "nested/tools/helper.sh";
const peerPath = "nested/tools/peer.sh";

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(files, parentCommit, timestamp) {
  const trees = {};
  const writeTree = (entries) => {
    const sorted = [...entries].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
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
  return {
    repository,
    folder,
    commit: gitObjectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: file.executable,
      bytes: Buffer.from(file.bytes),
    })),
  };
}

function manifest(files) {
  return files
    .map((file) => ({
      path: file.path,
      bytes: Buffer.from(file.bytes),
      executable: file.executable,
    }))
    .sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
}

async function assertPinnedFolder(cached, snapshot, expectedFiles) {
  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: snapshot.commit,
  });
  assert.deepEqual(
    cached.files,
    expectedFiles.map((file) => file.path),
  );
  for (const file of expectedFiles) {
    assert.deepEqual(
      await readFile(join(cached.path, ...file.path.split("/"))),
      file.bytes,
      `cached bytes for ${file.path}`,
    );
  }
}

test("offline pin comparisons preserve independent byte and mode reversals", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-pin-mode-reversals-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const originalBytes = Buffer.from("same helper content\n");
  const changedBytes = Buffer.from("updated helper content\n");
  const peerBytes = Buffer.from("same helper content\n");
  const firstFiles = manifest([
    {
      path: "SKILL.md",
      bytes: Buffer.from("---\nname: demo\ndescription: Fixture\n---\n"),
      executable: false,
    },
    { path: helperPath, bytes: originalBytes, executable: false },
    { path: peerPath, bytes: peerBytes, executable: false },
  ]);
  const secondFiles = manifest([
    {
      path: "SKILL.md",
      bytes: Buffer.from("---\nname: demo\ndescription: Fixture\n---\n"),
      executable: false,
    },
    { path: helperPath, bytes: originalBytes, executable: true },
    { path: peerPath, bytes: peerBytes, executable: false },
  ]);
  const thirdFiles = manifest([
    {
      path: "SKILL.md",
      bytes: Buffer.from("---\nname: demo\ndescription: Fixture\n---\n"),
      executable: false,
    },
    { path: helperPath, bytes: changedBytes, executable: false },
    { path: peerPath, bytes: peerBytes, executable: false },
  ]);
  const first = makeSnapshot(firstFiles, undefined, 1700000101);
  const second = makeSnapshot(secondFiles, first.commit, 1700000102);
  const third = makeSnapshot(thirdFiles, second.commit, 1700000103);
  const revisions = [
    { snapshot: first, files: firstFiles },
    { snapshot: second, files: secondFiles },
    { snapshot: third, files: thirdFiles },
  ];
  const identities = revisions.map(({ snapshot }) => ({
    repository,
    folder,
    commit: snapshot.commit,
  }));

  for (const { snapshot, files } of revisions) {
    const cached = await cacheSkillFolder({
      ...identities.find((identity) => identity.commit === snapshot.commit),
      cacheRoot,
      readSnapshot: async () => snapshot,
    });
    await assertPinnedFolder(cached, snapshot, files);
  }

  const offlineReader = async () => {
    throw new Error("cached pins must reopen without a snapshot reader");
  };
  for (const { snapshot, files } of revisions) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    await assertPinnedFolder(cached, snapshot, files);
  }

  const compare = (from, to) =>
    compareCachedSkillFolderRevisions({ from, to, cacheRoot });
  const adjacentFirst = await compare(identities[0], identities[1]);
  assert.deepEqual(adjacentFirst, {
    complete: true,
    identities: { from: identities[0], to: identities[1] },
    added: [],
    removed: [],
    byteChanged: [],
    executableOnly: [helperPath],
    executableChanged: [],
  });

  const adjacentSecond = await compare(identities[1], identities[2]);
  assert.deepEqual(adjacentSecond, {
    complete: true,
    identities: { from: identities[1], to: identities[2] },
    added: [],
    removed: [],
    byteChanged: [helperPath],
    executableOnly: [],
    executableChanged: [helperPath],
  });

  const forward = await compare(identities[0], identities[2]);
  assert.deepEqual(forward, {
    complete: true,
    identities: { from: identities[0], to: identities[2] },
    added: [],
    removed: [],
    byteChanged: [helperPath],
    executableOnly: [],
    executableChanged: [],
  });
  const reverse = await compare(identities[2], identities[0]);
  assert.deepEqual(reverse, {
    complete: true,
    identities: { from: identities[2], to: identities[0] },
    added: [],
    removed: [],
    byteChanged: [helperPath],
    executableOnly: [],
    executableChanged: [],
  });
});
