import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/rollback-skills";
const folder = "skills/demo";

function buildSnapshot({ message, outside, files }) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const saveTree = (entries) => {
    const sorted = [...entries].sort((a, b) => {
      const keyA = a[0] === "40000" ? `${a[1]}/` : a[1];
      const keyB = b[0] === "40000" ? `${b[1]}/` : b[1];
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const nested = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split("/");
    let current = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }
  const writeTree = (node) =>
    saveTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  const skillTree = writeTree(nested);
  const skillsTree = saveTree([["40000", "demo", skillTree]]);
  const outsideBytes = Buffer.from(outside);
  const rootTree = saveTree([
    ["100644", "outside.txt", objectId("blob", outsideBytes)],
    [
      "40000",
      "skills",
      objectId("tree", Buffer.from(trees[skillsTree], "base64")),
    ],
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

async function inventory(root) {
  const files = {};
  const visit = async (directory, prefix = "") => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      assert.equal(entry.isSymbolicLink(), false, `unexpected symlink ${path}`);
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) await visit(fullPath, path);
      else {
        assert.equal(entry.isFile(), true, `unexpected entry type ${path}`);
        files[path] = await readFile(fullPath);
      }
    }
  };
  await visit(root);
  return files;
}

test("replays an exact folder rollback at a distinct commit offline", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-pin-revert-replay-"));
  const cacheRoot = await realpath(temporary);
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const a = buildSnapshot({
    message: "revision A",
    outside: "outside A\n",
    files: {
      "SKILL.md": Buffer.from("Synthetic rollback skill\n"),
      "references/old-name.md": Buffer.from("renamed auxiliary bytes\n"),
      "removed.txt": Buffer.from("present only in A and C\n"),
    },
  });
  const b = buildSnapshot({
    message: "revision B changes the skill folder",
    outside: "outside B\n",
    files: {
      "SKILL.md": Buffer.from("Synthetic rollback skill\n"),
      "references/new-name.md": Buffer.from("renamed auxiliary bytes\n"),
      "added.txt": Buffer.from("present only in B\n"),
    },
  });
  const c = buildSnapshot({
    message: "revision C restores A folder after B",
    outside: "outside C\n",
    files: {
      "SKILL.md": Buffer.from("Synthetic rollback skill\n"),
      "references/old-name.md": Buffer.from("renamed auxiliary bytes\n"),
      "removed.txt": Buffer.from("present only in A and C\n"),
    },
  });
  assert.equal(new Set([a.commit, b.commit, c.commit]).size, 3);
  assert.deepEqual(
    a.entries.map(({ path, bytes }) => [path, bytes]),
    c.entries.map(({ path, bytes }) => [path, bytes]),
  );

  const calls = [];
  const snapshots = new Map([
    [a.commit, a],
    [b.commit, b],
  ]);
  const reader = async (identity) => {
    calls.push({ ...identity });
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error("synthetic evidence unavailable");
    return snapshot;
  };
  const open = (snapshot, readSnapshot = reader) =>
    cacheSkillFolder({
      repository,
      folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot,
    });
  const assertRevision = async (cached, snapshot) => {
    assert.deepEqual(cached.identity, {
      repository,
      folder,
      commit: snapshot.commit,
    });
    const expected = Object.fromEntries(
      snapshot.entries
        .map(({ path, bytes }) => [path, Buffer.from(bytes)])
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    );
    assert.deepEqual(cached.files, Object.keys(expected));
    assert.deepEqual(await inventory(cached.path), expected);
    assert.equal("references/old-name.md" in expected, snapshot !== b);
    assert.equal("removed.txt" in expected, snapshot !== b);
    assert.equal("references/new-name.md" in expected, snapshot === b);
    assert.equal("added.txt" in expected, snapshot === b);
  };

  const cachedA = await open(a);
  await assertRevision(cachedA, a);
  const cachedB = await open(b);
  await assertRevision(cachedB, b);
  await assert.rejects(open(c), /synthetic evidence unavailable/);
  snapshots.set(c.commit, c);
  const cachedC = await open(c);
  await assertRevision(cachedC, c);
  assert.notEqual(cachedA.path, cachedB.path);
  assert.notEqual(cachedB.path, cachedC.path);
  assert.notEqual(cachedA.path, cachedC.path);

  assert.deepEqual(
    calls,
    [a, b, c, c].map(({ commit }) => ({ repository, folder, commit })),
  );

  const countBeforeOfflineReopen = calls.length;
  const offlineReader = async (identity) => {
    calls.push({ ...identity });
    throw new Error("reader must not be called for cached revision");
  };
  for (const snapshot of [c, b, a]) {
    const original = [cachedA, cachedB, cachedC].find(
      (cached) => cached.identity.commit === snapshot.commit,
    );
    const reopened = await open(snapshot, offlineReader);
    assert.deepEqual(reopened, original);
    await assertRevision(reopened, snapshot);
  }
  assert.equal(calls.length, countBeforeOfflineReopen);
});
