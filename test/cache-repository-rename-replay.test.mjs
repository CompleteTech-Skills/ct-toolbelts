import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const folder = "skills/demo";

function makeSnapshot(repository) {
  const files = [
    { path: "SKILL.md", bytes: Buffer.from("Synthetic rename fixture\n") },
    {
      path: "references/guide.md",
      bytes: Buffer.from("The bytes are shared across the rename.\n"),
    },
  ];
  const trees = {};
  const object = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const saveTree = (entries) => {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const guideTree = saveTree([
    ["100644", "guide.md", object("blob", files[1].bytes)],
  ]);
  const skillTree = saveTree([
    ["100644", "SKILL.md", object("blob", files[0].bytes)],
    ["40000", "references", guideTree],
  ]);
  const skillsTree = saveTree([["40000", "demo", skillTree]]);
  const rootTree = saveTree([["40000", "skills", skillsTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nfixture\n`,
  );
  return {
    repository,
    folder,
    commit: object("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

test("repository renames need their own snapshot while spelling variants reuse entries", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cache-repository-rename-"));
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const oldSnapshot = makeSnapshot("old-org/legacy-skills");
  const renamedSnapshot = makeSnapshot("new-org/legacy-skills");
  assert.equal(renamedSnapshot.commit, oldSnapshot.commit);
  assert.deepEqual(renamedSnapshot.entries, oldSnapshot.entries);
  const reads = [];
  const snapshots = new Map([
    [oldSnapshot.repository, oldSnapshot],
    [renamedSnapshot.repository, renamedSnapshot],
  ]);
  const reader = async (identity) => {
    reads.push(identity);
    const snapshot = snapshots.get(identity.repository);
    if (!snapshot)
      throw new Error(`unexpected snapshot request: ${identity.repository}`);
    return snapshot;
  };
  const open = (repository, readSnapshot = reader) =>
    cacheSkillFolder({
      repository,
      folder,
      commit: oldSnapshot.commit,
      cacheRoot,
      readSnapshot,
    });
  const assertContents = async (cached, expected) => {
    assert.deepEqual(cached.identity, {
      repository: expected.repository,
      folder,
      commit: expected.commit,
    });
    const paths = expected.entries.map(({ path }) => path).sort();
    assert.deepEqual(cached.files, paths);
    const stored = [];
    const walk = async (directory, prefix = "") => {
      for (const item of await readdir(join(directory, prefix), {
        withFileTypes: true,
      })) {
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.isDirectory()) await walk(directory, path);
        else stored.push(path);
      }
    };
    await walk(cached.path);
    assert.deepEqual(stored.sort(), paths);
    for (const { path, bytes } of expected.entries)
      assert.deepEqual(await readFile(join(cached.path, path)), bytes);
  };

  const oldEntry = await open(oldSnapshot.repository);
  await assertContents(oldEntry, oldSnapshot);
  const failReader = async () => {
    throw new Error("reader must not be called for a cache hit");
  };

  // A rename is a new repository identity even when its commit and bytes match.
  await assert.rejects(
    open(renamedSnapshot.repository, failReader),
    /reader must not be called/,
  );
  assert.equal(reads.length, 1);
  const renamedEntry = await open(renamedSnapshot.repository);
  await assertContents(renamedEntry, renamedSnapshot);
  assert.notEqual(oldEntry.path, renamedEntry.path);
  assert.notDeepEqual(oldEntry.identity, renamedEntry.identity);

  // Supported case and host-prefix spellings map back to the normalized identity.
  for (const [spelling, expected, cached] of [
    ["Old-Org/Legacy-Skills", oldSnapshot, oldEntry],
    ["github.com/OLD-ORG/LEGACY-SKILLS", oldSnapshot, oldEntry],
    ["New-Org/Legacy-Skills", renamedSnapshot, renamedEntry],
    ["github.com/NEW-ORG/LEGACY-SKILLS", renamedSnapshot, renamedEntry],
  ]) {
    const hit = await open(spelling, failReader);
    assert.deepEqual(hit, cached);
    await assertContents(hit, expected);
  }
  assert.equal(reads.length, 2);
});
