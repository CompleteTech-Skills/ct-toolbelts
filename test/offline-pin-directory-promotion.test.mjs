import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/directory-promotion";
const originalFolder = "skills/orbit";
const promotedFolder = ".";
const movedFolder = "skills/orbit-next";

function gitObject(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function makeSnapshot(folder, repositoryFiles, timestamp) {
  const trees = {};
  const root = new Map();
  for (const [path, bytes] of Object.entries(repositoryFiles)) {
    let directory = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), Buffer.from(bytes));
  }
  const saveTree = (entries) => {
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
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const buildTree = (entries) =>
    saveTree(
      [...entries].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, gitObject("blob", value)],
      ),
    );

  const rootTree = buildTree(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\npromotion ${timestamp}\n`,
  );
  const prefix = folder === "." ? "" : `${folder}/`;
  const entries = Object.entries(repositoryFiles)
    .filter(([path]) => prefix === "" || path.startsWith(prefix))
    .map(([path, bytes]) => ({
      path: prefix === "" ? path : path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    }));
  return {
    repository,
    folder,
    commit: gitObject("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

function toPortablePath(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function inventory(root) {
  const files = [];
  const directories = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected link: ${fullPath}`,
      );
      if (entry.isDirectory()) {
        directories.push(toPortablePath(root, fullPath));
        await visit(fullPath);
      } else if (entry.isFile()) {
        files.push(toPortablePath(root, fullPath));
      } else {
        assert.fail(`unexpected filesystem entry: ${fullPath}`);
      }
    }
  }
  await visit(root);
  return {
    files: files.sort(),
    directories: directories.sort(),
  };
}

async function assertCached(cached, snapshot, expectedFiles) {
  assert.deepEqual(cached.identity, {
    repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  assert.deepEqual(cached.files, Object.keys(expectedFiles).sort());
  assert.deepEqual(await inventory(cached.path), {
    files: Object.keys(expectedFiles).sort(),
    directories: [
      ...new Set(
        Object.keys(expectedFiles).flatMap((path) => {
          const parts = path.split("/");
          return parts
            .slice(1)
            .map((_, index) => parts.slice(0, index + 1).join("/"));
        }),
      ),
    ].sort(),
  });
  for (const [path, bytes] of Object.entries(expectedFiles)) {
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      Buffer.from(bytes),
    );
  }
}

test("directory promotion and relocation preserve every exact pin offline", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-pin-directory-promotion-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const shared = "unchanged bytes shared across all skill locations\n";
  const oldSkill = {
    "SKILL.md": "---\nname: orbit\n---\nOriginal skill instructions.\n",
    "references/shared.txt": shared,
    "references/revision.txt": "original revision bytes\n",
  };
  const rootSkill = {
    "SKILL.md": oldSkill["SKILL.md"],
    "references/shared.txt": shared,
    "references/revision.txt": "promoted revision bytes\n",
    "references/changed.txt": "new root revision file\n",
  };
  const movedSkill = {
    "SKILL.md": oldSkill["SKILL.md"],
    "references/shared.txt": shared,
    "references/revision.txt": "relocated revision bytes\n",
  };
  const unrelatedSkill = {
    "SKILL.md":
      "---\nname: old-path-other\n---\nA different skill now lives here.\n",
    "references/shared.txt": "unrelated skill bytes\n",
  };

  const first = makeSnapshot(
    originalFolder,
    Object.fromEntries(
      Object.entries(oldSkill).map(([path, bytes]) => [
        `${originalFolder}/${path}`,
        bytes,
      ]),
    ),
    1700000201,
  );
  const second = makeSnapshot(promotedFolder, rootSkill, 1700000202);
  const finalRepository = {
    ...Object.fromEntries(
      Object.entries(movedSkill).map(([path, bytes]) => [
        `${movedFolder}/${path}`,
        bytes,
      ]),
    ),
    ...Object.fromEntries(
      Object.entries(unrelatedSkill).map(([path, bytes]) => [
        `${originalFolder}/${path}`,
        bytes,
      ]),
    ),
  };
  const third = makeSnapshot(movedFolder, finalRepository, 1700000203);
  const expected = new Map([
    [first.commit, oldSkill],
    [second.commit, rootSkill],
    [third.commit, movedSkill],
  ]);
  const snapshots = new Map(
    [first, second, third].map((snapshot) => [snapshot.commit, snapshot]),
  );
  const readerCalls = [];
  const reader = async (identity) => {
    readerCalls.push({ ...identity });
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot)
      throw new Error(`unexpected synthetic pin ${identity.commit}`);
    return snapshot;
  };
  const pins = [first, second, third];

  const original = await cacheSkillFolder({
    repository,
    folder: first.folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  await assertCached(original, first, oldSkill);

  let failedWrite = false;
  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder: second.folder,
      commit: second.commit,
      cacheRoot,
      readSnapshot: reader,
      writeFile: async (path, bytes) => {
        await writeFile(path, bytes);
        if (!failedWrite && path.endsWith(join("references", "changed.txt"))) {
          failedWrite = true;
          throw new Error("synthetic middle fill failure");
        }
      },
    }),
    /synthetic middle fill failure/,
  );
  assert.equal(failedWrite, true);
  const originalDuringFailure = await cacheSkillFolder({
    repository,
    folder: first.folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("older pin unexpectedly needed a fetch");
    },
  });
  await assertCached(originalDuringFailure, first, oldSkill);

  const promoted = await cacheSkillFolder({
    repository,
    folder: second.folder,
    commit: second.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  await assertCached(promoted, second, rootSkill);
  const originalAfterRepair = await cacheSkillFolder({
    repository,
    folder: first.folder,
    commit: first.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("older pin unexpectedly needed a fetch after repair");
    },
  });
  await assertCached(originalAfterRepair, first, oldSkill);

  const relocated = await cacheSkillFolder({
    repository,
    folder: third.folder,
    commit: third.commit,
    cacheRoot,
    readSnapshot: reader,
  });
  await assertCached(relocated, third, movedSkill);

  assert.equal(new Set([original.path, promoted.path, relocated.path]).size, 3);
  assert.deepEqual(
    readerCalls.map(({ commit }) => commit),
    [first.commit, second.commit, second.commit, third.commit],
  );

  const forbiddenCalls = [];
  const forbiddenReader = async (identity) => {
    forbiddenCalls.push(identity);
    throw new Error("reader must not be called while reopening exact pins");
  };
  for (const snapshot of [...pins].reverse()) {
    const cached = await cacheSkillFolder({
      repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: forbiddenReader,
    });
    await assertCached(cached, snapshot, expected.get(snapshot.commit));
  }
  assert.deepEqual(forbiddenCalls, []);
});
