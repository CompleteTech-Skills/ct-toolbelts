import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/parallel-root-partial-failure";
const folders = [".", "skills/alpha"];
const sourceFiles = [
  { path: "SKILL.md", bytes: Buffer.from("root skill bytes\n") },
  { path: "README.md", bytes: Buffer.from("root readme bytes\n") },
  { path: "skills/alpha/SKILL.md", bytes: Buffer.from("nested skill bytes\n") },
  {
    path: "skills/alpha/README.md",
    bytes: Buffer.from("nested readme bytes\n"),
  },
];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSnapshots() {
  const trees = {};
  const makeTree = (items) => {
    const body = Buffer.concat(
      [...items]
        .sort((a, b) => {
          const left = `${a.name}${a.mode === "40000" ? "/" : ""}`;
          const right = `${b.name}${b.mode === "40000" ? "/" : ""}`;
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
  const root = new Map();
  for (const file of sourceFiles) {
    let directory = root;
    const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", file.bytes),
    });
  }
  const encodeTree = (directory) =>
    makeTree(
      [...directory].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encodeTree(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );
  const rootTree = encodeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic parallel folder fixture\n`,
  );
  const commit = objectId("commit", commitBytes);
  const snapshots = new Map(
    folders.map((folder) => {
      const prefix = folder === "." ? "" : `${folder}/`;
      return [
        folder,
        {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBytes.toString("base64"), trees },
          entries: sourceFiles
            .filter((file) => file.path.startsWith(prefix))
            .map((file) => ({
              path: prefix ? file.path.slice(prefix.length) : file.path,
              kind: "file",
              executable: false,
              bytes: Buffer.from(file.bytes),
            })),
        },
      ];
    }),
  );
  return { commit, snapshots };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function walkFiles(directory, prefix = "") {
  const files = new Map();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      for (const [childPath, bytes] of await walkFiles(
        join(directory, entry.name),
        path,
      ))
        files.set(childPath, bytes);
    } else {
      assert.equal(entry.isFile(), true);
      files.set(path, await readFile(join(directory, entry.name)));
    }
  }
  return files;
}

async function assertMatches(result, snapshot) {
  assert.deepEqual(result.identity, {
    repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const expected = new Map(
    snapshot.entries.map((entry) => [entry.path, entry.bytes]),
  );
  assert.deepEqual(result.files, [...expected.keys()].sort());
  const actual = await walkFiles(result.path);
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [path, bytes] of expected)
    assert.deepEqual(actual.get(path), bytes, `wrong bytes for ${path}`);
}

for (const [successfulFolder, failedFolder] of [
  folders,
  [...folders].reverse(),
]) {
  test(`parallel ${successfulFolder} success survives ${failedFolder} read failure`, async (t) => {
    const cacheRoot = await realpath(
      await mkdtemp(join(tmpdir(), "ct-parallel-folder-partial-")),
    );
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));
    const fixture = buildSnapshots();
    const gates = new Map(folders.map((folder) => [folder, deferred()]));
    const entered = new Map(folders.map((folder) => [folder, deferred()]));
    const reads = [];
    const reader = (identity) => {
      reads.push(identity.folder);
      entered.get(identity.folder).resolve();
      return gates.get(identity.folder).promise;
    };
    const request = (folder, readSnapshot = reader) =>
      cacheSkillFolder({
        cacheRoot,
        repository,
        folder,
        commit: fixture.commit,
        readSnapshot,
      });

    const pending = new Map(folders.map((folder) => [folder, request(folder)]));
    await Promise.all(folders.map((folder) => entered.get(folder).promise));
    assert.deepEqual(reads.sort(), [...folders].sort());
    const failure = new Error(`synthetic ${failedFolder} snapshot failure`);
    gates.get(failedFolder).reject(failure);
    await assert.rejects(
      pending.get(failedFolder),
      (error) => error === failure,
    );
    gates
      .get(successfulFolder)
      .resolve(fixture.snapshots.get(successfulFolder));
    const successful = await pending.get(successfulFolder);
    await assertMatches(successful, fixture.snapshots.get(successfulFolder));

    const offline = async () => {
      throw new Error("offline reader must not be called for a cached folder");
    };
    assert.deepEqual(await request(successfulFolder, offline), successful);
    await assertMatches(
      await request(successfulFolder, offline),
      fixture.snapshots.get(successfulFolder),
    );
    await assert.rejects(request(failedFolder, offline), /offline reader/);

    let retryReads = 0;
    const retried = await request(failedFolder, async (identity) => {
      retryReads += 1;
      assert.equal(identity.folder, failedFolder);
      return fixture.snapshots.get(failedFolder);
    });
    assert.equal(retryReads, 1);
    await assertMatches(retried, fixture.snapshots.get(failedFolder));
    assert.deepEqual(await request(successfulFolder, offline), successful);
    await assertMatches(
      await request(failedFolder, offline),
      fixture.snapshots.get(failedFolder),
    );
  });
}
