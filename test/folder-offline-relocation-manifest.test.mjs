import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function gitObject(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot({ repository, folder, commitText }) {
  const trees = {};
  const saveTree = (entries) => {
    const body = Buffer.concat(
      entries.map(([mode, name, id]) =>
        Buffer.concat([
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
      ),
    );
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const bytes = Buffer.from(`Synthetic fixture ${commitText}\r\n`, "utf8");
  const blob = gitObject("blob", bytes);
  const skillTree = saveTree([["100644", "SKILL.md", blob]]);
  const segments = folder.split("/");
  let child = skillTree;
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    child = saveTree([["40000", segments[index], child]]);
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${child}\nauthor ${author}\ncommitter ${author}\n\n${commitText}\n`,
  );
  return {
    repository,
    folder,
    commit: gitObject("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: [{ path: "SKILL.md", kind: "file", executable: false, bytes }],
  };
}

function cacheKey(identity) {
  return createHash("sha256")
    .update(
      JSON.stringify([identity.repository, identity.folder, identity.commit]),
    )
    .digest("hex");
}

async function fill(root, snapshot) {
  return cacheSkillFolder({
    repository: snapshot.repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, {
        repository: snapshot.repository,
        folder: snapshot.folder,
        commit: snapshot.commit,
      });
      return snapshot;
    },
  });
}

async function transferEntry(fromRoot, toRoot, identity) {
  const key = cacheKey(identity);
  const record = (await readFile(join(fromRoot, key), "utf8")).trim();
  const [recordKey, id] = record.split(" ");
  assert.equal(recordKey, key);
  const entryName = `.entry-${id}`;
  await cp(join(fromRoot, entryName), join(toRoot, entryName), {
    recursive: true,
    errorOnExist: true,
  });
  await writeFile(join(toRoot, key), record, { flag: "wx" });
}

async function assertBytes(cached, expected) {
  assert.deepEqual(cached.files, ["SKILL.md"]);
  assert.deepEqual(
    await readFile(join(cached.path, "SKILL.md")),
    expected.entries[0].bytes,
  );
}

test("relocation reuses only complete exact-pin overlaps and fills explicit misses offline", async (t) => {
  const sandbox = await realpath(
    await mkdtemp(join(tmpdir(), "folder-relocation-manifest-")),
  );
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const oldRoot = join(sandbox, "old-cache");
  const newRoot = join(sandbox, "new-cache");
  await mkdir(oldRoot);
  await mkdir(newRoot);

  const first = makeSnapshot({
    repository: "example-org/relocation-a",
    folder: "skills/shared/checker",
    commitText: "first exact pin",
  });
  const overlap = makeSnapshot({
    repository: "example-org/relocation-a",
    folder: "skills/shared/checker",
    commitText: "overlapping exact pin",
  });
  const sameLeaf = makeSnapshot({
    repository: "example-org/relocation-b",
    folder: "skills/other/checker",
    commitText: "same leaf, separate identity",
  });
  const destinationOnly = makeSnapshot({
    repository: "example-org/relocation-a",
    folder: "skills/destination/checker",
    commitText: "destination subset pin",
  });
  const absentRevision = makeSnapshot({
    repository: first.repository,
    folder: first.folder,
    commitText: "absent revision",
  });
  const oldPins = [first, overlap];
  const requestedPins = [first, overlap, sameLeaf, absentRevision];

  for (const snapshot of oldPins) await fill(oldRoot, snapshot);
  // The destination starts with a different subset; its preexisting entry is
  // not part of the source transfer and remains independently usable.
  await fill(newRoot, destinationOnly);
  await fill(newRoot, sameLeaf);
  await transferEntry(oldRoot, newRoot, {
    repository: overlap.repository,
    folder: overlap.folder,
    commit: overlap.commit,
  });
  await rm(oldRoot, { recursive: true, force: true });
  await assert.rejects(lstat(oldRoot), { code: "ENOENT" });

  const results = new Map();
  const reads = [];
  for (const snapshot of requestedPins) {
    const result = await cacheSkillFolder({
      repository: snapshot.repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot: newRoot,
      readSnapshot: async (identity) => {
        reads.push(identity);
        throw new Error(`offline miss for ${identity.commit}`);
      },
    }).then(
      (cached) => ({ status: "hit", cached }),
      (error) => ({ status: "miss", error }),
    );
    results.set(snapshot.commit, result);
  }

  assert.equal(results.get(overlap.commit).status, "hit");
  await assertBytes(results.get(overlap.commit).cached, overlap);
  assert.equal(results.get(sameLeaf.commit).status, "hit");
  await assertBytes(results.get(sameLeaf.commit).cached, sameLeaf);
  assert.equal(results.get(first.commit).status, "miss");
  assert.match(results.get(first.commit).error.message, /offline miss/);
  assert.equal(results.get(absentRevision.commit).status, "miss");
  assert.match(
    results.get(absentRevision.commit).error.message,
    /offline miss/,
  );
  assert.deepEqual(
    reads.map(({ repository, folder, commit }) => ({
      repository,
      folder,
      commit,
    })),
    [
      {
        repository: first.repository,
        folder: first.folder,
        commit: first.commit,
      },
      {
        repository: absentRevision.repository,
        folder: absentRevision.folder,
        commit: absentRevision.commit,
      },
    ],
  );

  // Fill only the exact pins reported missing, using synthetic fixtures.
  for (const snapshot of [first, absentRevision]) {
    await fill(newRoot, snapshot);
    const replay = await cacheSkillFolder({
      repository: snapshot.repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot: newRoot,
      readSnapshot: async () => {
        throw new Error("offline replay must not request a snapshot");
      },
    });
    await assertBytes(replay, snapshot);
  }
  const preserved = await cacheSkillFolder({
    repository: destinationOnly.repository,
    folder: destinationOnly.folder,
    commit: destinationOnly.commit,
    cacheRoot: newRoot,
    readSnapshot: async () => {
      throw new Error("destination entry must remain available");
    },
  });
  await assertBytes(preserved, destinationOnly);
});
