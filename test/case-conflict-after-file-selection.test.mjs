import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyOfflineSkillFolderFiles } from "../packages/core/src/folder-offline-copy-set.ts";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/case-selection";
const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(folder, files, marker) {
  const entries = Object.entries(files).map(([path, value]) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(value),
  }));
  const root = new Map();
  for (const entry of entries) {
    const parts = `${folder}/${entry.path}`.split("/");
    let directory = root;
    for (const part of parts.slice(0, -1)) {
      if (!directory.has(part)) directory.set(part, new Map());
      directory = directory.get(part);
    }
    directory.set(parts.at(-1), entry.bytes);
  }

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
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${marker}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function cacheRoot(t) {
  const root = await mkdtemp(join(tmpdir(), "case-conflict-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const conflicting = snapshot(
  "skills/conflicting",
  {
    "SKILL.md": "conflicting skill body",
    "notes.md": "lowercase sibling",
    "NOTES.md": "uppercase sibling",
  },
  "conflicting siblings",
);
const valid = snapshot(
  "skills/valid",
  {
    "SKILL.md": "valid skill body",
    "first/notes.md": "first lowercase sibling",
    "second/NOTES.md": "second uppercase sibling",
  },
  "same base names in different directories",
);
const selectedRequest = (fixture) => ({
  repository: fixture.repository,
  folder: fixture.folder,
  commit: fixture.commit,
  files: ["SKILL.md"],
});

async function copy(reader, options) {
  if (reader === "bulk") {
    return (await copyOfflineSkillFolderFiles(options)).results;
  }
  const results = [];
  for await (const result of streamOfflineSkillFolderFiles(options, 1))
    results.push(result);
  return results;
}

for (const reader of ["bulk", "streaming"]) {
  test(`${reader} selection retains whole-folder case checks`, async (t) => {
    for (const order of [
      [conflicting, valid],
      [valid, conflicting],
    ]) {
      const root = await cacheRoot(t);
      const requests = order.map(selectedRequest);
      const calls = [];
      const readSnapshotOnMiss = async (identity) => {
        calls.push(identity.folder);
        return [conflicting, valid].find(
          (fixture) => fixture.folder === identity.folder,
        );
      };

      await assert.rejects(
        copy(reader, { cacheRoot: root, requests, readSnapshotOnMiss }),
        /Duplicate portable snapshot path/,
      );
      assert.deepEqual(
        calls,
        order
          .slice(0, order.indexOf(conflicting) + 1)
          .map((fixture) => fixture.folder),
      );

      let warmReaderCalls = 0;
      await assert.rejects(
        copy(reader, {
          cacheRoot: root,
          requests: [selectedRequest(conflicting)],
          readSnapshotOnMiss: async (identity) => {
            warmReaderCalls += 1;
            assert.equal(identity.folder, conflicting.folder);
            return conflicting;
          },
        }),
        /Duplicate portable snapshot path/,
      );
      assert.equal(warmReaderCalls, 1);

      const validRoot = await cacheRoot(t);
      const validResults = await copy(reader, {
        cacheRoot: validRoot,
        requests: [selectedRequest(valid)],
        readSnapshotOnMiss: async () => valid,
      });
      assert.equal(validResults[0].status, "read");
      assert.equal(
        Buffer.from(validResults[0].bytes).toString(),
        "valid skill body",
      );
    }
  });
}
