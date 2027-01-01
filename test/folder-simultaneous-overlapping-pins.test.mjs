import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/overlapping-pin-fixture";
const folders = [".", "skills", "skills/alpha"];
const sourceFiles = [
  { path: "SKILL.md", bytes: Buffer.from("# Repository root fixture\n") },
  { path: "README.md", bytes: Buffer.from("inert repository fixture\n") },
  { path: "skills/SKILL.md", bytes: Buffer.from("# Skills folder fixture\n") },
  { path: "skills/README.md", bytes: Buffer.from("inert skills fixture\n") },
  {
    path: "skills/alpha/SKILL.md",
    bytes: Buffer.from("# Alpha\nSynthetic skill data; never execute.\n"),
  },
  {
    path: "skills/alpha/references/guide.md",
    bytes: Buffer.from("Synthetic nested reference bytes.\n"),
  },
  {
    path: "skills/beta/SKILL.md",
    bytes: Buffer.from("# Beta\nUnrelated synthetic skill data.\n"),
  },
];

function gitObjectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildFixture() {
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
    const id = gitObjectId("tree", body);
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
      id: gitObjectId("blob", file.bytes),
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
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic overlapping pin fixture\n`,
  );
  const commit = gitObjectId("commit", commitBytes);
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

async function listFiles(directory, prefix = "") {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory())
      files.push(...(await listFiles(join(directory, entry.name), path)));
    else {
      assert.equal(entry.isFile(), true);
      files.push(path);
    }
  }
  return files.sort();
}

async function assertMatches(result, snapshot) {
  assert.deepEqual(result.identity, {
    repository,
    folder: snapshot.folder,
    commit: snapshot.commit,
  });
  const expected = snapshot.entries.map((entry) => entry.path).sort();
  assert.deepEqual(result.files, expected);
  assert.deepEqual(await listFiles(result.path), expected);
  for (const entry of snapshot.entries) {
    assert.deepEqual(
      await readFile(join(result.path, ...entry.path.split("/"))),
      entry.bytes,
      `wrong bytes for ${snapshot.folder}:${entry.path}`,
    );
  }
}

for (const completionOrder of [
  ["skills/alpha", "."],
  [".", "skills/alpha"],
]) {
  test(`simultaneous overlapping pins complete in ${completionOrder[0]} then ${completionOrder[1]} order and retry only the failed middle pin`, async (t) => {
    const cacheRoot = await realpath(
      await mkdtemp(join(tmpdir(), "ct-overlapping-pins-")),
    );
    t.after(() => rm(cacheRoot, { recursive: true, force: true }));

    const fixture = buildFixture();
    const gates = new Map(folders.map((folder) => [folder, deferred()]));
    const entered = new Map(folders.map((folder) => [folder, deferred()]));
    const reads = [];
    const readSnapshot = (identity) => {
      reads.push(identity.folder);
      entered.get(identity.folder).resolve();
      return gates.get(identity.folder).promise;
    };
    const request = (folder, reader = readSnapshot) =>
      cacheSkillFolder({
        cacheRoot,
        repository,
        folder,
        commit: fixture.commit,
        readSnapshot: reader,
      });

    const requests = new Map(
      folders.map((folder) => [folder, request(folder)]),
    );
    await Promise.all(folders.map((folder) => entered.get(folder).promise));
    assert.deepEqual(reads.sort(), [...folders].sort());

    const middleFailure = new Error("synthetic interrupted middle pin read");
    gates.get("skills").reject(middleFailure);
    await assert.rejects(
      requests.get("skills"),
      (error) => error === middleFailure,
    );

    const completed = new Map();
    for (const folder of completionOrder) {
      gates.get(folder).resolve(fixture.snapshots.get(folder));
      const result = await requests.get(folder);
      completed.set(folder, result);
      await assertMatches(result, fixture.snapshots.get(folder));
    }

    const offline = async () => {
      throw new Error("offline cache must not read snapshots");
    };
    for (const folder of [".", "skills/alpha"]) {
      const reopened = await request(folder, offline);
      assert.deepEqual(reopened, completed.get(folder));
      await assertMatches(reopened, fixture.snapshots.get(folder));
    }
    await assert.rejects(request("skills", offline), /offline cache/);

    let retryReads = 0;
    const retried = await request("skills", async (identity) => {
      retryReads += 1;
      assert.equal(identity.folder, "skills");
      return fixture.snapshots.get("skills");
    });
    assert.equal(retryReads, 1);
    await assertMatches(retried, fixture.snapshots.get("skills"));

    for (const folder of [".", "skills/alpha"]) {
      const reopened = await request(folder, offline);
      assert.deepEqual(reopened, completed.get(folder));
      await assertMatches(reopened, fixture.snapshots.get(folder));
    }
  });
}
