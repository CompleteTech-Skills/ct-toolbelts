import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/repeated-tree-skill";
const folder = "skills/repeated";
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeRevision(label) {
  const trees = {};
  const saveTree = (entries) => {
    const body = Buffer.concat(
      entries
        .sort((a, b) => {
          const left = a.mode === "40000" ? `${a.name}/` : a.name;
          const right = b.mode === "40000" ? `${b.name}/` : b.name;
          return left < right ? -1 : left > right ? 1 : 0;
        })
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const file = (bytes) => objectId("blob", bytes);
  const sharedBytes = Buffer.from(`shared ${label}\n`);
  const nestedBytes = Buffer.from(`nested ${label}\n`);
  const skillBytes = Buffer.from(`---\nname: repeated-tree\n---\n${label}\n`);
  const distinctBytes = Buffer.from(`distinct ${label}\n`);
  const nestedTree = saveTree([
    { mode: "100644", name: "nested.txt", id: file(nestedBytes) },
  ]);
  const sharedTree = saveTree([
    { mode: "100644", name: "shared.txt", id: file(sharedBytes) },
    { mode: "40000", name: "inner", id: nestedTree },
  ]);
  const distinctTree = saveTree([
    { mode: "100644", name: "only-here.txt", id: file(distinctBytes) },
  ]);
  const skillTree = saveTree([
    { mode: "100644", name: "SKILL.md", id: file(skillBytes) },
    ...["copy-a", "copy-b", "copy-c"].map((name) => ({
      mode: "40000",
      name,
      id: sharedTree,
    })),
    { mode: "40000", name: "distinct", id: distinctTree },
  ]);
  const skillsTree = saveTree([
    { mode: "40000", name: "repeated", id: skillTree },
  ]);
  const rootTree = saveTree([
    { mode: "40000", name: "skills", id: skillsTree },
  ]);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBody);
  const entries = [
    { path: "SKILL.md", bytes: skillBytes },
    ...["copy-a", "copy-b", "copy-c"].flatMap((copy) => [
      { path: `${copy}/shared.txt`, bytes: sharedBytes },
      { path: `${copy}/inner/nested.txt`, bytes: nestedBytes },
    ]),
    { path: "distinct/only-here.txt", bytes: distinctBytes },
  ].map((entry) => ({ ...entry, kind: "file", executable: false }));

  return {
    commit,
    entries,
    sharedTree,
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

test("reuses decoded full trees within a fill and verifies offline revisions", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "reuse-decoded-snapshot-trees-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const first = makeRevision("revision one");
  const second = makeRevision("revision two");
  let sharedTreeReads = 0;
  const firstTrees = { ...first.snapshot.git.trees };
  Object.defineProperty(firstTrees, first.sharedTree, {
    enumerable: true,
    get() {
      sharedTreeReads += 1;
      return first.snapshot.git.trees[first.sharedTree];
    },
  });
  let readerCalls = 0;
  const firstCached = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      readerCalls += 1;
      return {
        ...first.snapshot,
        git: { ...first.snapshot.git, trees: firstTrees },
      };
    },
  });
  assert.equal(readerCalls, 1);
  assert.equal(
    sharedTreeReads,
    1,
    "shared tree evidence is decoded once on cold fill",
  );
  assert.deepEqual(
    firstCached.files,
    first.entries.map(({ path }) => path).sort(),
  );

  const replay = await cacheSkillFolder({
    repository,
    folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      readerCalls += 1;
      throw new Error("offline replay must use the complete cache");
    },
  });
  assert.equal(readerCalls, 1);
  assert.deepEqual(replay.files, firstCached.files);
  for (const entry of first.entries) {
    assert.deepEqual(
      await readFile(join(replay.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  }

  const secondCached = await cacheSkillFolder({
    repository,
    folder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: async () => second.snapshot,
  });
  assert.notEqual(secondCached.path, firstCached.path);
  assert.deepEqual(
    secondCached.files,
    second.entries.map(({ path }) => path).sort(),
  );
  for (const entry of second.entries) {
    assert.deepEqual(
      await readFile(join(secondCached.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  }

  const incomplete = makeRevision("missing-copy-file");
  incomplete.snapshot.entries = incomplete.snapshot.entries.filter(
    (entry) => entry.path !== "copy-b/inner/nested.txt",
  );
  const rejectedRoot = await realpath(
    await mkdtemp(join(tmpdir(), "reuse-decoded-missing-copy-")),
  );
  t.after(() => rm(rejectedRoot, { recursive: true, force: true }));
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: incomplete.commit,
      cacheRoot: rejectedRoot,
      readSnapshot: async () => incomplete.snapshot,
    }),
    /Snapshot does not match pinned Git folder/,
  );
});
