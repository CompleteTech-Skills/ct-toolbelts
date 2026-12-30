import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/empty-file-history";
const folder = "skills/empty-file-history";

function makeCommitSnapshot(files, parentCommit, timestamp) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");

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
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootMap = new Map();
  for (const { path, bytes } of files) {
    const segments = path.split("/");
    let current = rootMap;
    for (const segment of segments.slice(0, -1)) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const buildTree = (children) =>
    writeTree(
      [...children.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  let rootTree = buildTree(rootMap);
  for (const segment of folder.split("/").reverse()) {
    rootTree = writeTree([["40000", segment, rootTree]]);
  }

  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const parentLine = parentCommit ? `parent ${parentCommit}\n` : "";
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\nrevision ${timestamp}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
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

function toPortablePath(root, target) {
  return relative(root, target).split(sep).join("/");
}

async function collectInventory(root) {
  const files = [];
  const directories = [];

  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, item.name);
      assert.equal(
        item.isSymbolicLink(),
        false,
        `unexpected link: ${fullPath}`,
      );
      if (item.isDirectory()) {
        directories.push(toPortablePath(root, fullPath));
        await walk(fullPath);
      } else if (item.isFile()) {
        files.push(toPortablePath(root, fullPath));
      } else {
        assert.fail(`unexpected filesystem entry: ${fullPath}`);
      }
    }
  }

  await walk(root);
  files.sort();
  directories.sort();
  return { files, directories };
}

async function assertRevision(cached, revision) {
  const expectedFiles = revision.snapshot.entries
    .map(({ path }) => path)
    .sort();
  const expectedDirectories = new Set();
  for (const { path } of revision.snapshot.entries) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) {
      expectedDirectories.add(segments.slice(0, i).join("/"));
    }
  }

  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: revision.snapshot.commit,
  });
  assert.deepEqual(cached.files, expectedFiles);
  assert.deepEqual(await collectInventory(cached.path), {
    files: expectedFiles,
    directories: [...expectedDirectories].sort(),
  });

  for (const entry of revision.snapshot.entries) {
    const stored = await readFile(join(cached.path, ...entry.path.split("/")));
    assert.deepEqual(stored, entry.bytes, `stored bytes for ${entry.path}`);
  }
  for (const path of revision.absent ?? []) {
    await assert.rejects(
      lstat(join(cached.path, ...path.split("/"))),
      (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR",
      `path should be absent in ${revision.name}: ${path}`,
    );
  }
}

test("empty supporting files survive gain, fill, truncate, and offline replay", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "cache-empty-file-revisions-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const skill = Buffer.from(
    "---\nname: empty-file-history\ndescription: Synthetic revision fixture\n---\n# Empty file history\n",
  );
  const neighbour = Buffer.from("unchanged supporting neighbour\n");
  const first = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skill },
      { path: "references/first.md", bytes: Buffer.alloc(0) },
      { path: "scripts/second.dat", bytes: Buffer.alloc(0) },
      { path: "references/neighbour.md", bytes: neighbour },
    ],
    undefined,
    1700000101,
  );
  const second = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skill },
      { path: "references/first.md", bytes: Buffer.from("filled first\n") },
      { path: "scripts/second.dat", bytes: Buffer.from("filled second\n") },
      { path: "references/neighbour.md", bytes: neighbour },
    ],
    first.commit,
    1700000102,
  );
  const third = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: skill },
      { path: "references/first.md", bytes: Buffer.alloc(0) },
      { path: "references/neighbour.md", bytes: neighbour },
    ],
    second.commit,
    1700000103,
  );

  const revisions = [
    {
      name: "gained-empty-files",
      snapshot: first,
      absent: ["scripts/missing.dat"],
    },
    {
      name: "filled-empty-files",
      snapshot: second,
      absent: ["scripts/missing.dat"],
    },
    {
      name: "truncated-and-removed",
      snapshot: third,
      absent: ["scripts/second.dat", "scripts/missing.dat"],
    },
  ];
  const snapshots = new Map(
    revisions.map((r) => [r.snapshot.commit, r.snapshot]),
  );
  const readerCalls = [];
  const readSnapshot = async (identity) => {
    readerCalls.push(identity.commit);
    const snapshot = snapshots.get(identity.commit);
    if (!snapshot) throw new Error(`unexpected commit: ${identity.commit}`);
    return snapshot;
  };
  const cachedByName = new Map();

  for (const revision of revisions) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.snapshot.commit,
      cacheRoot,
      readSnapshot,
    });
    await assertRevision(cached, revision);
    cachedByName.set(revision.name, cached);
  }

  assert.equal(
    new Set([...cachedByName.values()].map(({ path }) => path)).size,
    3,
  );
  assert.deepEqual(
    readerCalls,
    revisions.map(({ snapshot }) => snapshot.commit),
  );

  const forbiddenReader = async () => {
    throw new Error(
      "reader must not be called when reopening cached revisions",
    );
  };
  for (const revision of [...revisions].reverse()) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.snapshot.commit,
      cacheRoot,
      readSnapshot: forbiddenReader,
    });
    assert.deepEqual(cached, cachedByName.get(revision.name));
    await assertRevision(cached, revision);
  }
});
