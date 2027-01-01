import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";

const repository = "example-org/copy-fixture";
const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshots(allFiles, folders) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(allFiles)) {
    const parts = path.split("/");
    let parent = root;
    for (const segment of parts.slice(0, -1)) {
      if (!parent.has(segment)) parent.set(segment, new Map());
      parent = parent.get(segment);
    }
    parent.set(parts.at(-1), Buffer.from(bytes));
  }
  const trees = {};
  const build = (directory) => {
    const entries = [...directory]
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([name, value]) => {
        if (value instanceof Map) return ["40000", name, build(value)];
        return ["100644", name, objectId("blob", value)];
      });
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const rootTree = build(root);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\ncopy set fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  return new Map(
    folders.map((folder) => {
      const prefix = `${folder}/`;
      const entries = Object.entries(allFiles)
        .filter(([path]) => path.startsWith(prefix))
        .map(([path, bytes]) => ({
          path: path.slice(prefix.length),
          kind: "file",
          executable: false,
          bytes: Buffer.from(bytes),
        }));
      return [
        `${folder}@${commit}`,
        {
          repository,
          folder,
          commit,
          complete: true,
          git: { commit: commitBody.toString("base64"), trees },
          entries,
        },
      ];
    }),
  );
}

test("reads selected bytes from exact cached folder pins in input order", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-copy-set-"));
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const binary = Buffer.from([0, 255, 1, 128, 42]);
  const allFiles = {
    "skills/parent/SKILL.md": Buffer.from("parent skill\n"),
    "skills/parent/child/SKILL.md": Buffer.from("child skill\n"),
    "skills/parent/child/data.bin": binary,
    "skills/parent/child/empty": Buffer.alloc(0),
  };
  const folders = ["skills/parent", "skills/parent/child"];
  const snapshots = makeSnapshots(allFiles, folders);
  const commit = snapshots.values().next().value.commit;
  const misses = [];
  const readSnapshotOnMiss = async (identity) => {
    misses.push({ ...identity });
    const snapshot = snapshots.get(`${identity.folder}@${identity.commit}`);
    if (!snapshot) throw new Error("offline pin miss");
    return snapshot;
  };
  const parent = {
    repository: "GitHub.com/Example-Org/Copy-Fixture",
    folder: folders[0],
    commit,
  };
  const child = { repository, folder: folders[1], commit };
  const absent = { ...parent, commit: "b".repeat(40) };

  const output = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss,
    requests: [
      {
        ...parent,
        files: ["SKILL.md", "child/data.bin", "absent.txt", "child/data.bin"],
      },
      { ...child, files: ["data.bin", "SKILL.md", "empty"] },
      { ...absent, files: ["SKILL.md"] },
    ],
  });

  assert.deepEqual(
    output.results.map(
      ({ requestIndex, fileIndex, identity, path, status }) => ({
        requestIndex,
        fileIndex,
        identity,
        path,
        status,
      }),
    ),
    [
      {
        requestIndex: 0,
        fileIndex: 0,
        identity: parent,
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 1,
        identity: parent,
        path: "child/data.bin",
        status: "read",
      },
      {
        requestIndex: 0,
        fileIndex: 2,
        identity: parent,
        path: "absent.txt",
        status: "missing-file",
      },
      {
        requestIndex: 0,
        fileIndex: 3,
        identity: parent,
        path: "child/data.bin",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 0,
        identity: child,
        path: "data.bin",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 1,
        identity: child,
        path: "SKILL.md",
        status: "read",
      },
      {
        requestIndex: 1,
        fileIndex: 2,
        identity: child,
        path: "empty",
        status: "read",
      },
      {
        requestIndex: 2,
        fileIndex: 0,
        identity: absent,
        path: "SKILL.md",
        status: "missing-pin",
      },
    ],
  );
  assert.deepEqual(
    Buffer.from(output.results[0].bytes),
    Buffer.from("parent skill\n"),
  );
  assert.deepEqual(Buffer.from(output.results[1].bytes), binary);
  assert.equal(output.results[6].bytes.byteLength, 0);
  assert.deepEqual(
    misses.map(({ folder, commit }) => [folder, commit]),
    [
      [parent.folder, commit],
      [child.folder, commit],
      [absent.folder, absent.commit],
    ],
  );

  const firstCopy = output.results[1].bytes;
  const repeatedCopy = output.results[3].bytes;
  assert.notStrictEqual(firstCopy, repeatedCopy);
  firstCopy[0] = 99;
  assert.deepEqual(Buffer.from(repeatedCopy), binary);
  assert.deepEqual(allFiles["skills/parent/child/data.bin"], binary);

  let offlineMissCalls = 0;
  const replayed = await copyOfflineSkillFolderFiles({
    cacheRoot,
    readSnapshotOnMiss: async () => {
      offlineMissCalls += 1;
      throw new Error("unexpected cache miss");
    },
    requests: [
      { ...child, files: ["empty", "data.bin"] },
      { ...parent, files: ["child/SKILL.md"] },
    ],
  });
  assert.deepEqual(
    replayed.results.map(({ status }) => status),
    ["read", "read", "read"],
  );
  assert.equal(offlineMissCalls, 0);
});

test("rejects unsafe relative selections before reading any pin", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-copy-path-")),
  );
  try {
    let calls = 0;
    await assert.rejects(
      copyOfflineSkillFolderFiles({
        cacheRoot: join(root, "cache"),
        readSnapshotOnMiss: async () => {
          calls += 1;
          throw new Error("must not be called");
        },
        requests: [
          {
            repository,
            folder: "skills/demo",
            commit: "a".repeat(40),
            files: ["../neighbor/SKILL.md"],
          },
        ],
      }),
      /Invalid relative skill file path/,
    );
    assert.equal(calls, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
