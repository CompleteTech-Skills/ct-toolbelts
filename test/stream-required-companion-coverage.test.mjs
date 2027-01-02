import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineRequiredFileCoverage } from "../packages/core/src/offline-companion-coverage-stream.ts";
import { checkOfflineRequiredFileCoverage } from "../packages/core/src/offline-required-file-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/coverage-stream-fixture";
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

async function setup(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "stream-required-coverage-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const cacheRoot = join(root, "cache");
  await mkdir(cacheRoot);
  return cacheRoot;
}

async function populate(cacheRoot, saved) {
  return cacheSkillFolder({
    repository: saved.repository,
    folder: saved.folder,
    commit: saved.commit,
    cacheRoot,
    readSnapshot: async () => saved,
  });
}

async function collect(iterable) {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
}

test("matches checkOfflineRequiredFileCoverage across complete, missing-companions, missing-pin, empty files, and repeated pins", async (t) => {
  const cacheRoot = await setup(t);
  const folder = "skills/demo";
  const otherFolder = "skills/other";

  const completePin = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "demo skill",
      [`${folder}/one.md`]: "companion one",
      [`${folder}/zero.bin`]: Buffer.alloc(0),
      [`${folder}/nested/two.md`]: "companion two",
    },
    "complete commit",
  );
  const otherPin = snapshot(
    otherFolder,
    {
      [`${otherFolder}/SKILL.md`]: "other skill",
      [`${otherFolder}/extra.md`]: "extra companion",
    },
    "other pin commit",
  );

  await populate(cacheRoot, completePin);
  await populate(cacheRoot, otherPin);

  const absentCommit = "f".repeat(40);
  const requests = [
    {
      repository,
      folder,
      commit: completePin.commit,
      supportingFiles: ["one.md", "zero.bin", "one.md", "nested/two.md"],
    },
    {
      repository,
      folder,
      commit: completePin.commit,
      supportingFiles: ["one.md", "missing.md", "one.md"],
    },
    {
      repository,
      folder,
      commit: absentCommit,
      supportingFiles: ["one.md", "one.md"],
    },
    {
      repository,
      folder: otherFolder,
      commit: otherPin.commit,
      supportingFiles: [],
    },
  ];

  const expected = await checkOfflineRequiredFileCoverage({
    cacheRoot,
    requests,
  });
  const streamed = await collect(
    streamOfflineRequiredFileCoverage({ cacheRoot, requests }),
  );

  assert.deepEqual(streamed, expected);
  assert.deepEqual(
    streamed.map((record) => record.status),
    ["complete", "missing-companions", "missing-pin", "complete"],
  );
  assert.deepEqual(
    streamed.map((record) => record.entry),
    ["present", "present", "unavailable", "present"],
  );
  assert.deepEqual(
    streamed.map((record) => record.requestIndex),
    [0, 1, 2, 3],
  );
  assert.deepEqual(streamed[0].supportingFiles, [
    { fileIndex: 0, path: "one.md", status: "present" },
    { fileIndex: 1, path: "zero.bin", status: "present" },
    { fileIndex: 2, path: "one.md", status: "present" },
    { fileIndex: 3, path: "nested/two.md", status: "present" },
  ]);
  assert.deepEqual(streamed[1].supportingFiles, [
    { fileIndex: 0, path: "one.md", status: "present" },
    { fileIndex: 1, path: "missing.md", status: "missing" },
    { fileIndex: 2, path: "one.md", status: "present" },
  ]);
  assert.deepEqual(streamed[2].supportingFiles, [
    { fileIndex: 0, path: "one.md", status: "unavailable" },
    { fileIndex: 1, path: "one.md", status: "unavailable" },
  ]);
  for (const record of streamed) {
    assert.equal(Object.hasOwn(record, "contents"), false);
    for (const file of record.supportingFiles) {
      assert.equal(Object.hasOwn(file, "bytes"), false);
    }
  }
});

test("stopping consumption early avoids reading later independent pins", async (t) => {
  const cacheRoot = await setup(t);
  const firstFolder = "skills/first";
  const secondFolder = "skills/second";

  const firstPin = snapshot(
    firstFolder,
    {
      [`${firstFolder}/SKILL.md`]: "first skill",
      [`${firstFolder}/doc.md`]: "first doc",
    },
    "first commit",
  );
  const secondPin = snapshot(
    secondFolder,
    {
      [`${secondFolder}/SKILL.md`]: "second skill",
      [`${secondFolder}/doc.md`]: "second doc",
    },
    "second commit",
  );

  await populate(cacheRoot, firstPin);
  const secondCached = await populate(cacheRoot, secondPin);
  // Corrupt the cached payload of the second independent pin so reading it would fail.
  await writeFile(join(secondCached.path, "SKILL.md"), "tampered bytes");

  const iterator = streamOfflineRequiredFileCoverage({
    cacheRoot,
    requests: [
      {
        repository,
        folder: firstFolder,
        commit: firstPin.commit,
        supportingFiles: ["doc.md"],
      },
      {
        repository,
        folder: secondFolder,
        commit: secondPin.commit,
        supportingFiles: ["doc.md"],
      },
      {
        repository,
        folder: "skills/never-validated",
        commit: "a".repeat(40),
        supportingFiles: ["../outside.md"],
      },
    ],
  });

  const first = await iterator.next();
  assert.equal(first.done, false);
  assert.equal(first.value.requestIndex, 0);
  assert.equal(first.value.status, "complete");

  const stopped = await iterator.return();
  assert.equal(stopped.done, true);

  // Confirm the second pin really would fail if consumption continued.
  await assert.rejects(() =>
    collect(
      streamOfflineRequiredFileCoverage({
        cacheRoot,
        requests: [
          {
            repository,
            folder: secondFolder,
            commit: secondPin.commit,
            supportingFiles: ["doc.md"],
          },
        ],
      }),
    ),
  );
});

test("consumer error after first record prevents reading later pins", async (t) => {
  const cacheRoot = await setup(t);
  const firstFolder = "skills/error-first";
  const firstPin = snapshot(
    firstFolder,
    { [`${firstFolder}/SKILL.md`]: "first" },
    "first commit",
  );
  await populate(cacheRoot, firstPin);

  let seen = 0;
  await assert.rejects(async () => {
    for await (const record of streamOfflineRequiredFileCoverage({
      cacheRoot,
      requests: [
        {
          repository,
          folder: firstFolder,
          commit: firstPin.commit,
          supportingFiles: [],
        },
        {
          repository,
          folder: "skills/later-invalid",
          commit: "b".repeat(40),
          supportingFiles: ["../escape.md"],
        },
      ],
    })) {
      seen += 1;
      assert.equal(record.status, "complete");
      throw new Error("consumer stopped");
    }
  }, /consumer stopped/);
  assert.equal(seen, 1);
});

test("rejects invalid batch sizes and invalid supporting file paths without populating cache", async (t) => {
  const cacheRoot = await setup(t);

  await assert.rejects(
    () =>
      collect(
        streamOfflineRequiredFileCoverage({ cacheRoot, requests: [] }, 0),
      ),
    /Batch size must be a positive safe integer/,
  );

  await assert.rejects(
    () =>
      collect(
        streamOfflineRequiredFileCoverage({
          cacheRoot,
          requests: [
            {
              repository,
              folder: "skills/absent",
              commit: "c".repeat(40),
              supportingFiles: ["../secret.md"],
            },
          ],
        }),
      ),
    /Invalid relative skill file path/,
  );
});

test("missing pins remain absent and empty requests yield nothing", async (t) => {
  const cacheRoot = await setup(t);
  const empty = await collect(
    streamOfflineRequiredFileCoverage({ cacheRoot, requests: [] }),
  );
  assert.deepEqual(empty, []);

  const absentCommit = "d".repeat(40);
  const missing = await collect(
    streamOfflineRequiredFileCoverage({
      cacheRoot,
      requests: [
        {
          repository,
          folder: "skills/absent",
          commit: absentCommit,
          supportingFiles: ["one.md"],
        },
      ],
    }),
  );
  assert.equal(missing[0].status, "missing-pin");

  // Re-reading the same pin still reports missing-pin (nothing was populated).
  const missingAgain = await collect(
    streamOfflineRequiredFileCoverage({
      cacheRoot,
      requests: [
        {
          repository,
          folder: "skills/absent",
          commit: absentCommit,
          supportingFiles: ["one.md"],
        },
      ],
    }),
  );
  assert.deepEqual(missingAgain, missing);
});

test("snapshots caller request arrays before iteration yields", async (t) => {
  const cacheRoot = await setup(t);
  const folder = "skills/snapshot";
  const pin = snapshot(
    folder,
    {
      [`${folder}/SKILL.md`]: "skill",
      [`${folder}/a.md`]: "a",
    },
    "snapshot commit",
  );
  await populate(cacheRoot, pin);

  const supportingFiles = ["a.md"];
  const requests = [
    { repository, folder, commit: pin.commit, supportingFiles },
    { repository, folder, commit: pin.commit, supportingFiles },
  ];

  const iterator = streamOfflineRequiredFileCoverage({ cacheRoot, requests });
  const first = await iterator.next();
  assert.equal(first.done, false);
  supportingFiles.push("mutated.md");
  requests.length = 0;

  const second = await iterator.next();
  assert.equal(second.done, false);
  assert.deepEqual(second.value.supportingFiles, [
    { fileIndex: 0, path: "a.md", status: "present" },
  ]);
  assert.equal((await iterator.next()).done, true);
});
