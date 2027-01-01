import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/coverage-ownership-fixture";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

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
  const prefix = `${folder}/`;
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: Object.entries(files).map(([path, bytes]) => ({
      path: path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes: Buffer.from(bytes),
    })),
  };
}

test("coverage keeps the identities and file lists it started with", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "coverage-request-ownership-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);

  const folder = "skills/demo";
  const first = snapshot(
    folder,
    { [`${folder}/SKILL.md`]: "first", [`${folder}/one.md`]: "one" },
    "first commit",
  );
  const second = snapshot(
    folder,
    { [`${folder}/SKILL.md`]: "second", [`${folder}/two.md`]: "two" },
    "second commit",
  );
  for (const saved of [first, second]) {
    await cacheSkillFolder({
      repository,
      folder,
      commit: saved.commit,
      cacheRoot,
      readSnapshot: async () => saved,
    });
  }

  const missingCommit = "f".repeat(40);
  const requests = [
    {
      repository,
      folder,
      commit: first.commit,
      supportingFiles: ["one.md", "absent.md", "one.md"],
    },
    {
      repository,
      folder,
      commit: second.commit,
      supportingFiles: ["two.md"],
    },
  ];

  const pending = checkOfflineRequiredFileCoverage({ cacheRoot, requests });
  requests[0].commit = missingCommit;
  requests.reverse();
  requests[0].supportingFiles.splice(0, 1, "one.md");

  const original = await pending;
  assert.deepEqual(
    original.map(({ requestIndex, identity, status, supportingFiles }) => ({
      requestIndex,
      identity,
      status,
      supportingFiles,
    })),
    [
      {
        requestIndex: 0,
        identity: { repository, folder, commit: first.commit },
        status: "missing-companions",
        supportingFiles: [
          { fileIndex: 0, path: "one.md", status: "present" },
          { fileIndex: 1, path: "absent.md", status: "missing" },
          { fileIndex: 2, path: "one.md", status: "present" },
        ],
      },
      {
        requestIndex: 1,
        identity: { repository, folder, commit: second.commit },
        status: "complete",
        supportingFiles: [{ fileIndex: 0, path: "two.md", status: "present" }],
      },
    ],
  );

  const fresh = await checkOfflineRequiredFileCoverage({ cacheRoot, requests });
  assert.deepEqual(
    fresh.map(({ requestIndex, identity, status, supportingFiles }) => ({
      requestIndex,
      identity,
      status,
      supportingFiles,
    })),
    [
      {
        requestIndex: 0,
        identity: { repository, folder, commit: second.commit },
        status: "missing-companions",
        supportingFiles: [{ fileIndex: 0, path: "one.md", status: "missing" }],
      },
      {
        requestIndex: 1,
        identity: { repository, folder, commit: missingCommit },
        status: "missing-pin",
        supportingFiles: [
          { fileIndex: 0, path: "one.md", status: "unavailable" },
          { fileIndex: 1, path: "absent.md", status: "unavailable" },
          { fileIndex: 2, path: "one.md", status: "unavailable" },
        ],
      },
    ],
  );
});
