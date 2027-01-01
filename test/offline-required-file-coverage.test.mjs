import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/coverage-fixture";
const objectId = (type, body) =>
  createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");

function snapshot(folder, files, message) {
  const tree = new Map();
  for (const [path, value] of Object.entries(files)) {
    const parts = path.split("/");
    let parent = tree;
    for (const part of parts.slice(0, -1)) {
      if (!parent.has(part)) parent.set(part, new Map());
      parent = parent.get(part);
    }
    parent.set(parts.at(-1), Buffer.from(value));
  }

  const trees = {};
  const buildTree = (directory) => {
    const entries = [...directory]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : ["100644", name, objectId("blob", value)],
      );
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

  const rootTree = buildTree(tree);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBody);
  const prefix = folder === "." ? "" : `${folder}/`;
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files)
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        path: path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      })),
  };
}

test("checks exact offline pins and requested files without returning contents", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "required-file-coverage-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const folder = "skills/demo";
  const neighbor = "skills/demonstration";
  const first = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "first skill",
      [`${folder}/one.md`]: "first companion",
      [`${folder}/zero.bin`]: Buffer.alloc(0),
      [`${neighbor}/SKILL.md`]: "neighbor skill",
      [`${neighbor}/neighbor-only.md`]: "neighbor companion",
    },
    "first commit",
  );
  const second = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "second skill",
      [`${folder}/two.md`]: "second companion",
      [`${neighbor}/SKILL.md`]: "neighbor skill second commit",
    },
    "second commit",
  );
  const neighborSnapshot = snapshot(
    neighbor,
    {
      [`${neighbor}/SKILL.md`]: "neighbor skill",
      [`${neighbor}/neighbor-only.md`]: "neighbor companion",
    },
    "neighbor pin",
  );
  const snapshots = [first, second, neighborSnapshot];

  for (const saved of snapshots) {
    await cacheSkillFolder({
      repository,
      folder: saved.folder,
      commit: saved.commit,
      cacheRoot,
      readSnapshot: async () => saved,
    });
  }

  const absentCommit = "f".repeat(40);
  const coverage = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      {
        repository,
        folder,
        commit: first.commit,
        supportingFiles: ["one.md", "one.md", "zero.bin", "two.md"],
      },
      {
        repository,
        folder,
        commit: second.commit,
        supportingFiles: ["two.md", "one.md"],
      },
      {
        repository,
        folder,
        commit: absentCommit,
        supportingFiles: ["one.md"],
      },
      {
        repository,
        folder: neighbor,
        commit: neighborSnapshot.commit,
        supportingFiles: ["neighbor-only.md"],
      },
    ],
  });

  assert.deepEqual(
    coverage.map(({ status, entry, supportingFiles }) => ({
      status,
      entry,
      supportingFiles: supportingFiles.map(
        ({ fileIndex, path, status: fileStatus }) => ({
          fileIndex,
          path,
          status: fileStatus,
        }),
      ),
    })),
    [
      {
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "one.md", status: "present" },
          { fileIndex: 1, path: "one.md", status: "present" },
          { fileIndex: 2, path: "zero.bin", status: "present" },
          { fileIndex: 3, path: "two.md", status: "missing" },
        ],
      },
      {
        status: "missing-companions",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "two.md", status: "present" },
          { fileIndex: 1, path: "one.md", status: "missing" },
        ],
      },
      {
        status: "missing-pin",
        entry: "unavailable",
        supportingFiles: [
          { fileIndex: 0, path: "one.md", status: "unavailable" },
        ],
      },
      {
        status: "complete",
        entry: "present",
        supportingFiles: [
          { fileIndex: 0, path: "neighbor-only.md", status: "present" },
        ],
      },
    ],
  );
  assert.deepEqual(
    coverage.map(({ requestIndex }) => requestIndex),
    [0, 1, 2, 3],
  );
  assert.equal(Object.hasOwn(coverage[0], "contents"), false);
  assert.equal(Object.hasOwn(coverage[0].supportingFiles[0], "bytes"), false);
});
