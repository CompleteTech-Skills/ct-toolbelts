import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/repartition-case-conflict";
const parentFolder = "skills/shared";
const lowerChildDir = "guides";
const upperChildDir = "Guides";
const lowerChildFolder = `${parentFolder}/${lowerChildDir}`;
const upperChildFolder = `${parentFolder}/${upperChildDir}`;

function hashObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`, "utf8"))
    .update(body)
    .digest("hex");
}

function encodeTree(entries) {
  const sorted = [...entries].sort((left, right) => {
    const leftKey = left[0] === "40000" ? `${left[1]}/` : left[1];
    const rightKey = right[0] === "40000" ? `${right[1]}/` : right[1];
    return Buffer.compare(
      Buffer.from(leftKey, "utf8"),
      Buffer.from(rightKey, "utf8"),
    );
  });
  return Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`, "utf8"),
      Buffer.from(id, "hex"),
    ]),
  );
}

function cacheKeyFor(folder, commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
}

function buildRepositoryCommit({ files, timestamp, message }) {
  const trees = {};
  const root = new Map();

  for (const [repoPath, bytes] of files) {
    const segments = repoPath.split("/");
    let directory = root;
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), {
      mode: "100644",
      id: hashObject("blob", bytes),
    });
  }

  function saveDirectory(directory) {
    const entries = [...directory].map(([name, value]) => [
      value instanceof Map ? "40000" : value.mode,
      name,
      value instanceof Map ? saveDirectory(value) : value.id,
    ]);
    const body = encodeTree(entries);
    const id = hashObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = saveDirectory(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = hashObject("commit", commitBody);

  return {
    commit,
    snapshot(folder) {
      const prefix = `${folder}/`;
      const fileMap = new Map();
      const entries = [];
      for (const [repoPath, bytes] of files) {
        if (!repoPath.startsWith(prefix)) continue;
        const relativePath = repoPath.slice(prefix.length);
        fileMap.set(relativePath, bytes);
        entries.push({
          path: relativePath,
          kind: "file",
          executable: false,
          bytes: new Uint8Array(bytes),
        });
      }
      return {
        fileMap,
        data: {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBody.toString("base64"), trees: { ...trees } },
          entries,
        },
      };
    },
  };
}

async function createSandbox(t) {
  const created = await mkdtemp(join(tmpdir(), "case-conflict-repartition-"));
  const root = await realpath(created);
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  return root;
}

async function assertCachedBytes(cached, expectedMap) {
  const expectedFiles = [...expectedMap.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  assert.deepEqual(cached.files, expectedFiles);
  for (const [relativePath, expectedBytes] of expectedMap) {
    const actual = await readFile(
      join(cached.path, ...relativePath.split("/")),
    );
    assert.deepEqual(
      actual,
      expectedBytes,
      `bytes mismatch for ${relativePath}`,
    );
  }
}

async function assertNoSlotOrNewEntryFor(
  cacheRoot,
  folder,
  commit,
  beforeNames,
) {
  const key = cacheKeyFor(folder, commit);
  const names = (await readdir(cacheRoot)).sort();
  const slotPattern = new RegExp(`^${key}(?:\\.[1-9][0-9]*)?$`);
  assert.deepEqual(
    names.filter((name) => slotPattern.test(name)),
    [],
    `unexpected publication slot for rejected parent ${folder}@${commit}`,
  );
  assert.deepEqual(
    names,
    beforeNames,
    "rejected parent must not leave new files or staging directories in cacheRoot",
  );
}

const conflictingFiles = new Map([
  [`${parentFolder}/SKILL.md`, Buffer.from("shared parent skill\n", "utf8")],
  [
    `${lowerChildFolder}/SKILL.md`,
    Buffer.from("lower child skill descriptor\n", "utf8"),
  ],
  [
    `${lowerChildFolder}/lower-only.md`,
    Buffer.from("lower disjoint child payload\n", "utf8"),
  ],
  [
    `${upperChildFolder}/SKILL.md`,
    Buffer.from("upper child skill descriptor\n", "utf8"),
  ],
  [
    `${upperChildFolder}/upper-only.md`,
    Buffer.from("upper disjoint child payload\n", "utf8"),
  ],
]);

const distinctParentFiles = new Map([
  [`${parentFolder}/SKILL.md`, Buffer.from("repartitioned parent\n", "utf8")],
  [
    `${parentFolder}/guides-primary/SKILL.md`,
    Buffer.from("primary child skill descriptor\n", "utf8"),
  ],
  [
    `${parentFolder}/guides-primary/lower-only.md`,
    Buffer.from("primary disjoint child payload\n", "utf8"),
  ],
  [
    `${parentFolder}/guides-secondary/SKILL.md`,
    Buffer.from("secondary child skill descriptor\n", "utf8"),
  ],
  [
    `${parentFolder}/guides-secondary/upper-only.md`,
    Buffer.from("secondary disjoint child payload\n", "utf8"),
  ],
]);

test("rejects case-conflicting sibling directories when requested as a parent snapshot", async (t) => {
  const sharedCommit = buildRepositoryCommit({
    files: conflictingFiles,
    timestamp: 1700001000,
    message: "shared ancestor with case-only sibling directories",
  });
  const validParentCommit = buildRepositoryCommit({
    files: distinctParentFiles,
    timestamp: 1700002000,
    message: "separate valid parent with distinct sibling names",
  });

  const lowerChild = sharedCommit.snapshot(lowerChildFolder);
  const upperChild = sharedCommit.snapshot(upperChildFolder);
  const conflictingParent = sharedCommit.snapshot(parentFolder);
  const validParent = validParentCommit.snapshot(parentFolder);

  const orders = [
    { name: "lower child then upper child", pair: [lowerChild, upperChild] },
    { name: "upper child then lower child", pair: [upperChild, lowerChild] },
  ];

  for (const { name, pair } of orders) {
    await t.test(name, async (st) => {
      const cacheRoot = await createSandbox(st);
      const reads = new Map([
        [lowerChildFolder, 0],
        [upperChildFolder, 0],
        [parentFolder, 0],
      ]);

      // 1. Cache each individual child pin in the specified order.
      for (const child of pair) {
        const cached = await cacheSkillFolder({
          repository,
          folder: child.data.folder,
          commit: child.data.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            reads.set(identity.folder, (reads.get(identity.folder) ?? 0) + 1);
            return child.data;
          },
        });
        await assertCachedBytes(cached, child.fileMap);
      }
      assert.equal(reads.get(lowerChildFolder), 1);
      assert.equal(reads.get(upperChildFolder), 1);
      assert.equal(reads.get(parentFolder), 0);

      const entriesAfterChildren = (await readdir(cacheRoot)).sort();

      // 2. Requesting the shared parent rejects the case-conflicting siblings.
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder: parentFolder,
            commit: conflictingParent.data.commit,
            cacheRoot,
            readSnapshot: async () => {
              reads.set(parentFolder, (reads.get(parentFolder) ?? 0) + 1);
              return conflictingParent.data;
            },
          }),
        /Duplicate portable snapshot path/i,
      );
      assert.equal(reads.get(parentFolder), 1);
      await assertNoSlotOrNewEntryFor(
        cacheRoot,
        parentFolder,
        conflictingParent.data.commit,
        entriesAfterChildren,
      );

      // 3. Re-requesting the rejected parent still invokes the reader and fails.
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder: parentFolder,
            commit: conflictingParent.data.commit,
            cacheRoot,
            readSnapshot: async () => {
              reads.set(parentFolder, (reads.get(parentFolder) ?? 0) + 1);
              return conflictingParent.data;
            },
          }),
        /Duplicate portable snapshot path/i,
      );
      assert.equal(
        reads.get(parentFolder),
        2,
        "rejected parent must never become a cache hit",
      );
      await assertNoSlotOrNewEntryFor(
        cacheRoot,
        parentFolder,
        conflictingParent.data.commit,
        entriesAfterChildren,
      );

      // 4. Reopen both child pins offline and verify their files remain intact.
      for (const child of pair) {
        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder: child.data.folder,
          commit: child.data.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error(`unexpected offline read for ${child.data.folder}`);
          },
        });
        assert.equal(offlineReads, 0);
        await assertCachedBytes(reopened, child.fileMap);
      }
      assert.equal(reads.get(lowerChildFolder), 1);
      assert.equal(reads.get(upperChildFolder), 1);
    });
  }

  await t.test(
    "caches a separate valid parent commit with distinct sibling names",
    async (st) => {
      const cacheRoot = await createSandbox(st);
      let lowerReads = 0;
      let upperReads = 0;
      let conflictingParentReads = 0;
      let validParentReads = 0;

      // Seed both child pins from the conflicting commit first.
      await cacheSkillFolder({
        repository,
        folder: lowerChildFolder,
        commit: lowerChild.data.commit,
        cacheRoot,
        readSnapshot: async () => {
          lowerReads += 1;
          return lowerChild.data;
        },
      });
      await cacheSkillFolder({
        repository,
        folder: upperChildFolder,
        commit: upperChild.data.commit,
        cacheRoot,
        readSnapshot: async () => {
          upperReads += 1;
          return upperChild.data;
        },
      });

      const entriesBeforeValid = (await readdir(cacheRoot)).sort();

      // The conflicting parent commit is still rejected and never cached.
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder: parentFolder,
            commit: conflictingParent.data.commit,
            cacheRoot,
            readSnapshot: async () => {
              conflictingParentReads += 1;
              return conflictingParent.data;
            },
          }),
        /Duplicate portable snapshot path/i,
      );
      assert.equal(conflictingParentReads, 1);
      await assertNoSlotOrNewEntryFor(
        cacheRoot,
        parentFolder,
        conflictingParent.data.commit,
        entriesBeforeValid,
      );

      // The separate valid parent commit with distinct sibling names succeeds.
      const cachedValid = await cacheSkillFolder({
        repository,
        folder: parentFolder,
        commit: validParent.data.commit,
        cacheRoot,
        readSnapshot: async () => {
          validParentReads += 1;
          return validParent.data;
        },
      });
      assert.equal(validParentReads, 1);
      await assertCachedBytes(cachedValid, validParent.fileMap);

      // Reopen the valid parent offline.
      const reopenedValid = await cacheSkillFolder({
        repository,
        folder: parentFolder,
        commit: validParent.data.commit,
        cacheRoot,
        readSnapshot: async () => {
          validParentReads += 1;
          throw new Error("unexpected offline read for valid parent");
        },
      });
      assert.equal(validParentReads, 1);
      await assertCachedBytes(reopenedValid, validParent.fileMap);

      // The earlier conflicting parent still misses and never reuses the valid pin.
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository,
            folder: parentFolder,
            commit: conflictingParent.data.commit,
            cacheRoot,
            readSnapshot: async () => {
              conflictingParentReads += 1;
              throw new Error("offline cache miss for conflicting parent");
            },
          }),
        /offline cache miss for conflicting parent/,
      );
      assert.equal(conflictingParentReads, 2);

      // Both original child pins remain intact offline.
      for (const child of [lowerChild, upperChild]) {
        let offlineReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder: child.data.folder,
          commit: child.data.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineReads += 1;
            throw new Error(`unexpected offline read for ${child.data.folder}`);
          },
        });
        assert.equal(offlineReads, 0);
        await assertCachedBytes(reopened, child.fileMap);
      }
      assert.equal(lowerReads, 1);
      assert.equal(upperReads, 1);
    },
  );
});
