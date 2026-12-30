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

const repository = "example-org/revision-history-skills";
const folder = "skills/guide";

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

  const skillTree = buildTree(rootMap);
  let rootTree = skillTree;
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

function expectedDirectories(files) {
  const dirs = new Set();
  for (const { path } of files) {
    const segments = path.split("/");
    for (let i = 1; i < segments.length; i++) {
      dirs.add(segments.slice(0, i).join("/"));
    }
  }
  return [...dirs].sort();
}

async function assertAbsent(root, obsoletePaths) {
  for (const rel of obsoletePaths) {
    await assert.rejects(
      lstat(join(root, ...rel.split("/"))),
      (error) => error?.code === "ENOENT" || error?.code === "ENOTDIR",
      `obsolete path should not exist: ${rel}`,
    );
  }
}

async function verifyCachedRevision(cached, revision) {
  const expectedFiles = revision.snapshot.entries
    .map(({ path }) => path)
    .sort();
  const expectedDirs = expectedDirectories(revision.snapshot.entries);

  assert.deepEqual(cached.identity, {
    repository,
    folder,
    commit: revision.snapshot.commit,
  });
  assert.deepEqual(cached.files, expectedFiles);

  const inventory = await collectInventory(cached.path);
  assert.deepEqual(inventory.files, expectedFiles);
  assert.deepEqual(inventory.directories, expectedDirs);

  for (const entry of revision.snapshot.entries) {
    const fullPath = join(cached.path, ...entry.path.split("/"));
    const info = await lstat(fullPath);
    assert.equal(info.isFile(), true, `expected regular file: ${entry.path}`);
    assert.deepEqual(await readFile(fullPath), entry.bytes);
  }

  await assertAbsent(cached.path, revision.obsolete);
}

test("offline rollback preserves inventories across folder shape changes", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "skill-folder-revision-history-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const rev1 = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide skill v1\n") },
      {
        path: "references/topic",
        bytes: Buffer.from("topic as a regular file\n"),
      },
      { path: "references/notes.md", bytes: Buffer.from("notes v1\n") },
    ],
    undefined,
    1700000001,
  );

  const rev2 = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide skill v2\n") },
      {
        path: "references/topic/intro.md",
        bytes: Buffer.from("topic intro inside directory\n"),
      },
      {
        path: "references/topic/deep/details.md",
        bytes: Buffer.from("nested topic details\n"),
      },
      { path: "references/notes.md", bytes: Buffer.from("notes v2\n") },
    ],
    rev1.commit,
    1700000002,
  );

  const rev3 = makeCommitSnapshot(
    [
      { path: "SKILL.md", bytes: Buffer.from("guide skill v3\n") },
      {
        path: "references/replacement.md",
        bytes: Buffer.from(
          "restored different file after removing directory\n",
        ),
      },
      { path: "references/notes.md", bytes: Buffer.from("notes v3\n") },
    ],
    rev2.commit,
    1700000003,
  );

  const revisions = [
    {
      name: "rev1",
      snapshot: rev1,
      obsolete: [
        "references/topic/intro.md",
        "references/topic/deep",
        "references/topic/deep/details.md",
        "references/replacement.md",
      ],
    },
    {
      name: "rev2",
      snapshot: rev2,
      obsolete: ["references/replacement.md"],
    },
    {
      name: "rev3",
      snapshot: rev3,
      obsolete: [
        "references/topic",
        "references/topic/intro.md",
        "references/topic/deep",
        "references/topic/deep/details.md",
      ],
    },
  ];

  const byCommit = new Map(
    revisions.map((r) => [r.snapshot.commit, r.snapshot]),
  );
  const readerCalls = [];
  const readSnapshot = async (identity) => {
    readerCalls.push(identity.commit);
    const match = byCommit.get(identity.commit);
    if (!match) throw new Error(`unexpected commit: ${identity.commit}`);
    return match;
  };

  const cachedByName = new Map();

  await t.test("populate all three commits in forward order", async () => {
    for (const revision of revisions) {
      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: revision.snapshot.commit,
        cacheRoot,
        readSnapshot,
      });
      await verifyCachedRevision(cached, revision);
      cachedByName.set(revision.name, cached);
    }

    assert.equal(
      new Set([...cachedByName.values()].map((c) => c.path)).size,
      3,
      "each pinned commit must occupy its own cached directory",
    );
    assert.deepEqual(
      readerCalls,
      revisions.map((r) => r.snapshot.commit),
    );
  });

  await t.test("reopen cache without a reader in reverse order", async () => {
    for (const revision of [...revisions].reverse()) {
      const cached = await cacheSkillFolder({
        repository,
        folder,
        commit: revision.snapshot.commit,
        cacheRoot,
      });
      assert.deepEqual(cached, cachedByName.get(revision.name));
      await verifyCachedRevision(cached, revision);
    }
    assert.equal(readerCalls.length, 3);
  });

  await t.test(
    "reopen cache in alternating order without invoking reader",
    async () => {
      const order = [
        revisions[2],
        revisions[0],
        revisions[1],
        revisions[0],
        revisions[2],
        revisions[1],
      ];
      let unexpectedCalls = 0;
      const forbiddenReader = async () => {
        unexpectedCalls += 1;
        throw new Error(
          "reader must not be called when revisiting a cached pin",
        );
      };

      for (const revision of order) {
        const cached = await cacheSkillFolder({
          repository,
          folder,
          commit: revision.snapshot.commit,
          cacheRoot,
          readSnapshot: forbiddenReader,
        });
        assert.deepEqual(cached, cachedByName.get(revision.name));
        await verifyCachedRevision(cached, revision);
      }
      assert.equal(unexpectedCalls, 0);
      assert.equal(readerCalls.length, 3);
    },
  );

  await t.test(
    "shape transition checks confirm directory and file isolation",
    async () => {
      const rev1Topic = await lstat(
        join(cachedByName.get("rev1").path, "references", "topic"),
      );
      const rev2Topic = await lstat(
        join(cachedByName.get("rev2").path, "references", "topic"),
      );
      assert.equal(rev1Topic.isFile(), true);
      assert.equal(rev2Topic.isDirectory(), true);
      await assertAbsent(cachedByName.get("rev3").path, ["references/topic"]);
    },
  );
});
