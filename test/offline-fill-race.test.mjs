import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/example";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "offline-fill-race-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function buildSnapshot({ message, skillText, guideText, algorithm = "sha1" }) {
  const trees = {};
  function objectId(type, body) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }
  function makeTree(...items) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const skill = {
    path: "SKILL.md",
    kind: "file",
    executable: false,
    bytes: Buffer.from(skillText),
  };
  const guide = {
    path: "references/guide.txt",
    kind: "file",
    executable: false,
    bytes: Buffer.from(guideText),
  };

  const referencesTree = makeTree([
    "100644",
    "guide.txt",
    objectId("blob", guide.bytes),
  ]);
  const folderTree = makeTree(
    ["100644", "SKILL.md", objectId("blob", skill.bytes)],
    ["40000", "references", referencesTree],
  );
  const skillsTree = makeTree(["40000", "example", folderTree]);
  const rootTree = makeTree(["40000", "skills", skillsTree]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [skill, guide],
  };
}

async function readFolderBytes(result) {
  const contents = {};
  for (const file of result.files) {
    contents[file] = await readFile(join(result.path, ...file.split("/")));
  }
  return contents;
}

const snapshotA = buildSnapshot({
  message: "first inert fixture",
  skillText: "# Example skill v1\n",
  guideText: "Guide bytes for commit A.\n",
});

const snapshotB = buildSnapshot({
  message: "second inert fixture",
  skillText: "# Example skill v2\n",
  guideText: "Guide bytes for commit B.\n",
});

test("failing in-flight reader returns the published winner for the same commit", async (t) => {
  const cacheRoot = await sandbox(t);
  const firstEntered = Promise.withResolvers();
  const failFirst = Promise.withResolvers();
  const firstFailure = new Error("first reader failed");

  const firstCaller = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotA.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstEntered.resolve();
      await failFirst.promise;
      throw firstFailure;
    },
  });

  let winner;
  try {
    await firstEntered.promise;
    winner = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshotA.commit,
      cacheRoot,
      readSnapshot: async () => snapshotA,
    });
    failFirst.resolve();
  } finally {
    failFirst.resolve();
  }

  const recovered = await firstCaller;
  assert.deepEqual(recovered, winner);
  assert.deepEqual(recovered.files, ["SKILL.md", "references/guide.txt"]);
  assert.deepEqual(winner.files, ["SKILL.md", "references/guide.txt"]);

  const winnerBytes = await readFolderBytes(winner);
  const recoveredBytes = await readFolderBytes(recovered);
  assert.deepEqual(recoveredBytes, winnerBytes);
  assert.deepEqual(winnerBytes, {
    "SKILL.md": Buffer.from("# Example skill v1\n"),
    "references/guide.txt": Buffer.from("Guide bytes for commit A.\n"),
  });

  let offlineReads = 0;
  const offlineHit = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshotA.commit,
    cacheRoot,
    readSnapshot: async () => {
      offlineReads++;
      throw new Error("reader should not be called on offline hit");
    },
  });
  assert.equal(offlineReads, 0);
  assert.deepEqual(offlineHit, winner);
});

test("failing in-flight reader still fails when another commit is published", async (t) => {
  assert.notEqual(snapshotA.commit, snapshotB.commit);

  const cacheRoot = await sandbox(t);
  const firstEntered = Promise.withResolvers();
  const failFirst = Promise.withResolvers();
  const firstFailure = new Error("commit A reader failed");

  const firstCaller = cacheSkillFolder({
    repository,
    folder,
    commit: snapshotA.commit,
    cacheRoot,
    readSnapshot: async () => {
      firstEntered.resolve();
      await failFirst.promise;
      throw firstFailure;
    },
  });

  let otherCommit;
  try {
    await firstEntered.promise;
    otherCommit = await cacheSkillFolder({
      repository,
      folder,
      commit: snapshotB.commit,
      cacheRoot,
      readSnapshot: async () => snapshotB,
    });
    failFirst.resolve();
  } finally {
    failFirst.resolve();
  }

  await assert.rejects(firstCaller, (error) => error === firstFailure);

  let offlineReadsB = 0;
  const offlineHitB = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshotB.commit,
    cacheRoot,
    readSnapshot: async () => {
      offlineReadsB++;
      throw new Error("reader should not be called for commit B");
    },
  });
  assert.equal(offlineReadsB, 0);
  assert.deepEqual(offlineHitB, otherCommit);
  assert.deepEqual(otherCommit.files, ["SKILL.md", "references/guide.txt"]);
  assert.deepEqual(await readFolderBytes(otherCommit), {
    "SKILL.md": Buffer.from("# Example skill v2\n"),
    "references/guide.txt": Buffer.from("Guide bytes for commit B.\n"),
  });

  let offlineReadsA = 0;
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: snapshotA.commit,
      cacheRoot,
      readSnapshot: async () => {
        offlineReadsA++;
        throw new Error("commit A unavailable offline");
      },
    }),
    /commit A unavailable offline/,
  );
  assert.equal(offlineReadsA, 1);
});
