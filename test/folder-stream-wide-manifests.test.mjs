import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/wide-stream-fixture";
const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(folder, files, marker) {
  const entries = Object.entries({ "SKILL.md": "fixture skill", ...files }).map(
    ([path, value]) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(value),
    }),
  );
  const root = new Map();
  const addFile = (path, bytes) => {
    const parts = path.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), bytes);
  };
  for (const entry of entries) addFile(`${folder}/${entry.path}`, entry.bytes);
  const trees = {};
  const buildTree = (directory) => {
    const body = Buffer.concat(
      [...directory]
        .sort(([a], [b]) => a.localeCompare(b))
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
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${marker}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

test("wide manifests use one membership index per revision and remain offline", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folder-stream-wide-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const manyFiles = Object.fromEntries(
    Array.from({ length: 900 }, (_, index) => [
      `companion-${String(index).padStart(4, "0")}.txt`,
      `companion bytes ${index}`,
    ]),
  );
  const latest = "companion-0899.txt";
  const first = snapshot("skills/wide", manyFiles, "first revision");
  const secondFiles = { ...manyFiles };
  delete secondFiles[latest];
  secondFiles["companion-0898.txt"] = "updated in second revision";
  const second = snapshot("skills/wide", secondFiles, "second revision");
  const requests = [
    {
      repository,
      folder: first.folder,
      commit: first.commit,
      files: [
        latest,
        "missing-a.txt",
        latest,
        "companion-0898.txt",
        "missing-b.txt",
      ],
    },
    {
      repository,
      folder: second.folder,
      commit: second.commit,
      files: [
        latest,
        "companion-0898.txt",
        "missing-a.txt",
        "companion-0898.txt",
      ],
    },
  ];
  const snapshots = new Map([
    [first.commit, first],
    [second.commit, second],
  ]);
  const readSnapshotOnMiss = async (identity) => {
    const found = snapshots.get(identity.commit);
    if (!found) throw new Error("synthetic snapshot not found");
    return found;
  };
  const options = { cacheRoot, requests, readSnapshotOnMiss };

  const bulk = await copyOfflineSkillFolderFiles(options);
  const manifestSizes = new Set([first.entries.length, second.entries.length]);
  const originalIncludes = Array.prototype.includes;
  const repeatedScans = new Map();
  Array.prototype.includes = function (value, fromIndex) {
    if (manifestSizes.has(this.length)) {
      repeatedScans.set(this.length, (repeatedScans.get(this.length) ?? 0) + 1);
    }
    return originalIncludes.call(this, value, fromIndex);
  };
  const streamed = [];
  try {
    for await (const result of streamOfflineSkillFolderFiles(
      {
        ...options,
        readSnapshotOnMiss: async () => {
          throw new Error("must reuse cached pin");
        },
      },
      2,
    )) {
      streamed.push(result);
    }
  } finally {
    Array.prototype.includes = originalIncludes;
  }

  const metadata = (results) =>
    results.map(({ requestIndex, fileIndex, identity, path, status }) => ({
      requestIndex,
      fileIndex,
      identity,
      path,
      status,
    }));
  assert.deepEqual(metadata(streamed), metadata(bulk.results));
  assert.deepEqual(
    streamed.map(({ status }) => status),
    [
      "read",
      "missing-file",
      "read",
      "read",
      "missing-file",
      "missing-file",
      "read",
      "missing-file",
      "read",
    ],
  );
  assert.equal(
    [...repeatedScans.values()].reduce((total, count) => total + count, 0),
    0,
  );
  const selectedPathCount = requests.reduce(
    (total, request) => total + request.files.length,
    0,
  );
  const indexedMembershipWork =
    first.entries.length + second.entries.length + selectedPathCount;
  const repeatedLinearMembershipWork = requests.reduce(
    (total, request, index) =>
      total +
      (index === 0 ? first.entries.length : second.entries.length) *
        request.files.length,
    0,
  );
  assert.ok(indexedMembershipWork < repeatedLinearMembershipWork);

  const firstHit = streamed[0];
  const duplicateHit = streamed[2];
  assert.notEqual(firstHit.bytes, duplicateHit.bytes);
  firstHit.bytes[0] = 0;
  assert.equal(Buffer.from(duplicateHit.bytes).toString(), manyFiles[latest]);
  assert.equal(
    Buffer.from(bulk.results[0].bytes).toString(),
    manyFiles[latest],
  );

  const secondRevisionHit = streamed[6];
  assert.equal(secondRevisionHit.status, "read");
  assert.equal(
    Buffer.from(secondRevisionHit.bytes).toString(),
    "updated in second revision",
  );
});
