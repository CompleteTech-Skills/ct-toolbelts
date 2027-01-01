import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/rotated-subtrees";
const folders = ["skills/alpha", "skills/bravo", "skills/charlie"];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function createCommit(revision, filesByFolder, parent) {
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
  for (const [folder, files] of Object.entries(filesByFolder)) {
    let directory = root;
    const segments = folder.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    const leaf = new Map();
    for (const [path, bytes] of Object.entries(files)) {
      let node = leaf;
      const parts = path.split("/");
      for (const segment of parts.slice(0, -1)) {
        if (!node.has(segment)) node.set(segment, new Map());
        node = node.get(segment);
      }
      node.set(parts.at(-1), { mode: "100644", id: objectId("blob", bytes) });
    }
    directory.set(segments.at(-1), leaf);
  }

  const encode = (node) =>
    makeTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encode(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );
  const rootTree = encode(root);
  const author = `Fixture <fixture@example.invalid> ${1700000000 + revision} +0000`;
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\nrotation ${revision}\n`,
  );
  return { commit: objectId("commit", commitBytes), commitBytes, trees };
}

function makeFixture() {
  const shared = Buffer.from("shared reference, unchanged in every subtree\n");
  const first = {};
  const second = {};
  for (const [index, folder] of folders.entries()) {
    const next = folders[(index + 1) % folders.length];
    first[folder] = {
      "SKILL.md": Buffer.from(`first commit at ${folder}\n`),
      "references/shared.md": shared,
      "payload/identity.txt": Buffer.from(
        `subtree ${folder} at first commit\n`,
      ),
    };
    // The entire nested subtree content advances to the next folder.
    second[next] = {
      "SKILL.md": Buffer.from(`second commit at ${next}\n`),
      "references/shared.md": shared,
      "payload/identity.txt": Buffer.from(
        `subtree ${folder} rotated from first commit\n`,
      ),
    };
  }
  const firstCommit = createCommit(1, first);
  const secondCommit = createCommit(2, second, firstCommit.commit);
  const snapshots = new Map();
  for (const [commit, filesByFolder, evidence] of [
    [firstCommit.commit, first, firstCommit],
    [secondCommit.commit, second, secondCommit],
  ]) {
    for (const folder of folders) {
      snapshots.set(`${folder}@${commit}`, {
        repository,
        folder,
        commit,
        complete: true,
        git: {
          commit: evidence.commitBytes.toString("base64"),
          trees: evidence.trees,
        },
        entries: Object.entries(filesByFolder[folder]).map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      });
    }
  }
  return { commits: [firstCommit.commit, secondCommit.commit], snapshots };
}

function manifest(snapshot) {
  return Object.fromEntries(
    snapshot.entries.map((entry) => [entry.path, Buffer.from(entry.bytes)]),
  );
}

async function assertMatches(cached, expected, identity) {
  assert.deepEqual(cached.identity, identity);
  const paths = Object.keys(expected).sort();
  assert.deepEqual(cached.files, paths);
  for (const path of paths)
    assert.deepEqual(
      await readFile(join(cached.path, ...path.split("/"))),
      expected[path],
      `${identity.folder}@${identity.commit}: ${path}`,
    );
}

test("rotated subtrees only satisfy exact folder and commit pins offline", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-pin-rotation-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  const fixture = makeFixture();
  const matrix = folders.flatMap((folder) =>
    fixture.commits.map((commit) => {
      const key = `${folder}@${commit}`;
      return { key, snapshot: fixture.snapshots.get(key) };
    }),
  );
  assert.equal(
    matrix.every(({ snapshot }) => snapshot),
    true,
  );
  const skillBytes = matrix.map(({ snapshot }) =>
    manifest(snapshot)["SKILL.md"].toString(),
  );
  assert.equal(
    new Set(skillBytes).size,
    6,
    "each matrix cell has distinct SKILL.md bytes",
  );

  const initialDiagonal = [matrix[0], matrix[3]];
  let readerCalls = 0;
  for (const { snapshot } of initialDiagonal) {
    await cacheSkillFolder({
      repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        readerCalls++;
        assert.equal(
          `${identity.folder}@${identity.commit}`,
          `${snapshot.folder}@${snapshot.commit}`,
        );
        return snapshot;
      },
    });
  }
  assert.equal(readerCalls, 2);

  const unavailable = async () => {
    readerCalls++;
    throw new Error("snapshot reader has no objects");
  };
  const outcomes = new Map();
  for (const { key, snapshot } of matrix) {
    const identity = {
      repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
    };
    try {
      const cached = await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: unavailable,
      });
      outcomes.set(key, { status: "hit", cached });
      await assertMatches(cached, manifest(snapshot), identity);
    } catch (error) {
      assert.match(error.message, /snapshot reader has no objects/);
      outcomes.set(key, { status: "missing" });
    }
  }
  assert.deepEqual(
    matrix.map(({ key }) => outcomes.get(key).status),
    ["hit", "missing", "missing", "hit", "missing", "missing"],
  );
  assert.equal(
    readerCalls,
    6,
    "only the four missing exact pins consult the unavailable reader",
  );

  // Fill every missing cell in reverse matrix order from its exact fixture.
  for (const { snapshot } of [...matrix].reverse()) {
    const identity = {
      repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
    };
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => {
        assert.deepEqual(requested, identity);
        return snapshot;
      },
    });
  }

  const noObjects = async () => {
    throw new Error("offline replay requested an object");
  };
  for (const { snapshot } of [...matrix].reverse()) {
    const identity = {
      repository,
      folder: snapshot.folder,
      commit: snapshot.commit,
    };
    const cached = await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: noObjects,
    });
    await assertMatches(cached, manifest(snapshot), identity);
  }
});
