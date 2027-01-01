import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisionSequence } from "../packages/core/src/folder-offline-intermediate-changes.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/streamed-companion-fixture";
const folder = "skills/demo";

const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function makeSnapshot(files, message) {
  const root = new Map();
  let directory = root;
  for (const segment of folder.split("/")) {
    const next = new Map();
    directory.set(segment, next);
    directory = next;
  }
  for (const [path, value] of Object.entries(files))
    directory.set(path, Buffer.from(value));

  const trees = {};
  const buildTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? buildTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const tree = buildTree(root);
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: Object.entries(files).map(([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    })),
  };
}

test("streams cached companion history across batches and distinguishes a cache gap", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "streamed-companions-equal-revisions-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  await mkdir(cacheRoot);

  const states = [
    {
      "SKILL.md": "synthetic instructions\n",
      "companion.txt": "restored bytes\n",
      "same-size.txt": "old!",
    },
    {
      "SKILL.md": "synthetic instructions\n",
      "same-size.txt": "new!",
    },
    {
      "SKILL.md": "synthetic instructions\n",
      "companion.txt": "restored bytes\n",
      "same-size.txt": "old!",
    },
  ];
  const snapshots = states.map((files, index) =>
    makeSnapshot(files, `distinct synthetic revision ${index}`),
  );
  const identities = snapshots.map(({ commit }) => ({
    repository,
    folder,
    commit,
  }));
  assert.equal(new Set(identities.map(({ commit }) => commit)).size, 3);
  assert.deepEqual(snapshots[0].entries, snapshots[2].entries);

  for (const [index, snapshot] of snapshots.entries())
    await cacheSkillFolder({
      ...identities[index],
      cacheRoot,
      readSnapshot: async (requested) => {
        assert.equal(requested.commit, identities[index].commit);
        return snapshot;
      },
    });

  const files = [
    "SKILL.md",
    "companion.txt",
    "same-size.txt",
    "companion.txt",
    "SKILL.md",
  ];
  const unexpectedReads = [];
  const streamed = [];
  for await (const result of streamOfflineSkillFolderFiles(
    {
      cacheRoot,
      requests: identities.map((identity) => ({ ...identity, files })),
      readSnapshotOnMiss: async (identity) => {
        unexpectedReads.push(identity);
        throw new Error("offline retrieval must stay disabled");
      },
    },
    2,
  ))
    streamed.push(result);

  assert.deepEqual(unexpectedReads, []);
  assert.deepEqual(
    streamed.map(({ requestIndex, fileIndex, path, status }) => [
      requestIndex,
      fileIndex,
      path,
      status,
    ]),
    [
      [0, 0, "SKILL.md", "read"],
      [0, 1, "companion.txt", "read"],
      [0, 2, "same-size.txt", "read"],
      [0, 3, "companion.txt", "read"],
      [0, 4, "SKILL.md", "read"],
      [1, 0, "SKILL.md", "read"],
      [1, 1, "companion.txt", "missing-file"],
      [1, 2, "same-size.txt", "read"],
      [1, 3, "companion.txt", "missing-file"],
      [1, 4, "SKILL.md", "read"],
      [2, 0, "SKILL.md", "read"],
      [2, 1, "companion.txt", "read"],
      [2, 2, "same-size.txt", "read"],
      [2, 3, "companion.txt", "read"],
      [2, 4, "SKILL.md", "read"],
    ],
  );
  for (
    let requestIndex = 0;
    requestIndex < snapshots.length;
    requestIndex += 1
  ) {
    for (const [fileIndex, path] of files.entries()) {
      const result = streamed[requestIndex * files.length + fileIndex];
      const expected = states[requestIndex][path];
      if (expected === undefined) assert.equal(result.status, "missing-file");
      else {
        assert.equal(result.status, "read");
        assert.deepEqual(Buffer.from(result.bytes), Buffer.from(expected));
      }
    }
  }

  const history = await compareCachedSkillFolderRevisionSequence({
    identities,
    cacheRoot,
  });
  assert.equal(history.complete, true);
  assert.deepEqual(
    history.intermediateOnly.map(({ path, changes }) => [
      path,
      changes.map(({ step, types }) => [step, types]),
    ]),
    [
      [
        "companion.txt",
        [
          [1, ["removed"]],
          [2, ["added"]],
        ],
      ],
      [
        "same-size.txt",
        [
          [1, ["byteChanged"]],
          [2, ["byteChanged"]],
        ],
      ],
    ],
  );

  const uncachedMiddle = {
    ...identities[1],
    commit: "f".repeat(40),
  };
  assert.ok(!identities.some(({ commit }) => commit === uncachedMiddle.commit));
  const gap = await compareCachedSkillFolderRevisionSequence({
    identities: [identities[0], uncachedMiddle, identities[2]],
    cacheRoot,
  });
  assert.equal(gap.complete, false);
  assert.deepEqual(
    gap.gaps.map(({ step, missing }) => [
      step,
      missing.map(({ commit }) => commit),
    ]),
    [
      [1, [uncachedMiddle.commit]],
      [2, [uncachedMiddle.commit]],
    ],
  );
  assert.equal(gap.netChanges.added.length, 0);
  assert.equal(gap.netChanges.removed.length, 0);
});
