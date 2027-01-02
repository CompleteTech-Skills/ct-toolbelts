import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamOfflineSkillFolderFiles } from "../packages/core/src/offline-folder-copy-stream.ts";

const repository = "example-org/stream-case-recovery";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body]))
    .digest("hex");
}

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
    const sorted = [...directory].sort(([nameA, valA], [nameB, valB]) => {
      const keyA = valA instanceof Map ? `${nameA}/` : nameA;
      const keyB = valB instanceof Map ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      sorted.flatMap(([name, value]) => {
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
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function makeCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "stream-case-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const requestFor = (fixture, files = ["SKILL.md"]) => ({
  repository: fixture.repository,
  folder: fixture.folder,
  commit: fixture.commit,
  files,
});

async function collectStream(options, batchSize = 1) {
  const results = [];
  for await (const result of streamOfflineSkillFolderFiles(
    options,
    batchSize,
  )) {
    results.push(result);
  }
  return results;
}

test("stream rejects conflicting siblings before selected bytes and recovers with corrected snapshot", async (t) => {
  const cacheRoot = await makeCacheRoot(t);
  const firstGood = snapshot(
    "skills/first-good",
    {
      "SKILL.md": "first good skill\n",
      "guide.md": "first guide\n",
    },
    "first good pin",
  );
  const conflicting = snapshot(
    "skills/problematic",
    {
      "SKILL.md": "unambiguous file in conflicting pin\n",
      "ref/notes.md": "lowercase sibling\n",
      "ref/NOTES.md": "uppercase sibling\n",
    },
    "conflicting sibling file names",
  );
  const corrected = snapshot(
    "skills/problematic",
    {
      "SKILL.md": "unambiguous file in corrected pin\n",
      "ref/notes.md": "lowercase sibling\n",
      "ref/notes-upper.md": "renamed sibling\n",
    },
    "corrected pin without case conflict",
  );
  const laterGood = snapshot(
    "skills/later-good",
    {
      "SKILL.md": "later good skill\n",
      "summary.md": "later summary\n",
    },
    "later good pin",
  );

  const initialByCommit = new Map([
    [firstGood.commit, firstGood],
    [conflicting.commit, conflicting],
    [laterGood.commit, laterGood],
  ]);
  const initialCalls = [];
  const yieldedBeforeError = [];

  await assert.rejects(async () => {
    for await (const result of streamOfflineSkillFolderFiles(
      {
        cacheRoot,
        requests: [
          requestFor(firstGood),
          requestFor(conflicting),
          requestFor(laterGood),
        ],
        readSnapshotOnMiss: async (identity) => {
          initialCalls.push(identity.commit);
          const found = initialByCommit.get(identity.commit);
          assert.ok(found, `unexpected commit lookup: ${identity.commit}`);
          return found;
        },
      },
      1,
    )) {
      yieldedBeforeError.push(result);
    }
  }, /Duplicate portable snapshot path/);

  assert.deepEqual(initialCalls, [firstGood.commit, conflicting.commit]);
  assert.equal(yieldedBeforeError.length, 1);
  assert.equal(yieldedBeforeError[0].status, "read");
  assert.equal(yieldedBeforeError[0].identity.commit, firstGood.commit);
  assert.equal(
    Buffer.from(yieldedBeforeError[0].bytes).toString("utf8"),
    "first good skill\n",
  );

  const entriesAfterFailure = (await readdir(cacheRoot)).sort();
  assert.ok(
    entriesAfterFailure.every(
      (name) => !name.startsWith(".entry-") || entriesAfterFailure.length === 2,
    ),
    `expected only the first good pin to remain cached, got: ${entriesAfterFailure.join(", ")}`,
  );

  const recoveryByCommit = new Map([
    [firstGood.commit, firstGood],
    [corrected.commit, corrected],
    [laterGood.commit, laterGood],
  ]);
  const recoveryCalls = [];
  const recovered = await collectStream({
    cacheRoot,
    requests: [
      requestFor(firstGood),
      requestFor(corrected),
      requestFor(laterGood),
    ],
    readSnapshotOnMiss: async (identity) => {
      recoveryCalls.push(identity.commit);
      const found = recoveryByCommit.get(identity.commit);
      assert.ok(found, `unexpected recovery lookup: ${identity.commit}`);
      return found;
    },
  });

  assert.deepEqual(recoveryCalls, [corrected.commit, laterGood.commit]);
  assert.deepEqual(
    recovered.map((item) => ({
      commit: item.identity.commit,
      path: item.path,
      status: item.status,
      text: Buffer.from(item.bytes).toString("utf8"),
    })),
    [
      {
        commit: firstGood.commit,
        path: "SKILL.md",
        status: "read",
        text: "first good skill\n",
      },
      {
        commit: corrected.commit,
        path: "SKILL.md",
        status: "read",
        text: "unambiguous file in corrected pin\n",
      },
      {
        commit: laterGood.commit,
        path: "SKILL.md",
        status: "read",
        text: "later good skill\n",
      },
    ],
  );

  const offlineReused = await collectStream({
    cacheRoot,
    requests: [
      requestFor(firstGood),
      requestFor(corrected),
      requestFor(laterGood),
    ],
    readSnapshotOnMiss: async () => {
      throw new Error("offline reader must not be called for cached pins");
    },
  });
  assert.deepEqual(
    offlineReused.map((item) => item.status),
    ["read", "read", "read"],
  );
  assert.deepEqual(
    offlineReused.map((item) => Buffer.from(item.bytes).toString("utf8")),
    [
      "first good skill\n",
      "unambiguous file in corrected pin\n",
      "later good skill\n",
    ],
  );
});

test("stream rejects file versus directory case collisions and keeps good pins reusable", async (t) => {
  for (const variant of [
    { file: "Entry", directory: "entry" },
    { file: "entry", directory: "Entry" },
  ]) {
    await t.test(
      `${variant.file} file collides with ${variant.directory}/ directory`,
      async (t) => {
        const cacheRoot = await makeCacheRoot(t);
        const firstGood = snapshot(
          "skills/good-before",
          { "SKILL.md": "good before\n" },
          "good before file-dir collision",
        );
        const collision = snapshot(
          "skills/file-dir",
          {
            "SKILL.md": "unambiguous file in file-dir collision\n",
            [`nested/${variant.file}`]: "file entry\n",
            [`nested/${variant.directory}/child.txt`]: "directory child\n",
          },
          "file versus directory case collision",
        );
        const corrected = snapshot(
          "skills/file-dir",
          {
            "SKILL.md": "unambiguous file in corrected file-dir\n",
            "nested/entry/child.txt": "directory child\n",
            "nested/entry-file.txt": "separate file entry\n",
          },
          "corrected file-dir layout",
        );
        const laterGood = snapshot(
          "skills/good-after",
          { "SKILL.md": "good after\n" },
          "good after file-dir collision",
        );

        const initialByCommit = new Map([
          [firstGood.commit, firstGood],
          [collision.commit, collision],
          [laterGood.commit, laterGood],
        ]);
        const initialCalls = [];
        const yielded = [];

        await assert.rejects(async () => {
          for await (const result of streamOfflineSkillFolderFiles(
            {
              cacheRoot,
              requests: [
                requestFor(firstGood),
                requestFor(collision),
                requestFor(laterGood),
              ],
              readSnapshotOnMiss: async (identity) => {
                initialCalls.push(identity.commit);
                return initialByCommit.get(identity.commit);
              },
            },
            1,
          )) {
            yielded.push(result);
          }
        }, /Duplicate portable snapshot path/);

        assert.deepEqual(initialCalls, [firstGood.commit, collision.commit]);
        assert.equal(yielded.length, 1);
        assert.equal(yielded[0].identity.commit, firstGood.commit);

        const cacheAfterFailure = (await readdir(cacheRoot)).sort();
        assert.equal(cacheAfterFailure.length, 2);

        const recoveryByCommit = new Map([
          [firstGood.commit, firstGood],
          [corrected.commit, corrected],
          [laterGood.commit, laterGood],
        ]);
        const recoveryCalls = [];
        const recovered = await collectStream({
          cacheRoot,
          requests: [
            requestFor(firstGood),
            requestFor(corrected),
            requestFor(laterGood),
          ],
          readSnapshotOnMiss: async (identity) => {
            recoveryCalls.push(identity.commit);
            return recoveryByCommit.get(identity.commit);
          },
        });
        assert.deepEqual(recoveryCalls, [corrected.commit, laterGood.commit]);
        assert.deepEqual(
          recovered.map((item) => Buffer.from(item.bytes).toString("utf8")),
          [
            "good before\n",
            "unambiguous file in corrected file-dir\n",
            "good after\n",
          ],
        );

        const reused = await collectStream({
          cacheRoot,
          requests: [requestFor(firstGood), requestFor(laterGood)],
          readSnapshotOnMiss: async () => {
            throw new Error("offline reader must not be called");
          },
        });
        assert.deepEqual(
          reused.map((item) => Buffer.from(item.bytes).toString("utf8")),
          ["good before\n", "good after\n"],
        );
      },
    );
  }
});

test("stream allows identical leaf names under distinct parent directories", async (t) => {
  const cacheRoot = await makeCacheRoot(t);
  const control = snapshot(
    "skills/distinct-parents",
    {
      "SKILL.md": "control skill\n",
      "alpha/notes.md": "alpha notes\n",
      "beta/notes.md": "beta notes\n",
      "gamma/NOTES.md": "gamma notes\n",
    },
    "identical leaf names under distinct parents",
  );
  const files = [
    "SKILL.md",
    "alpha/notes.md",
    "beta/notes.md",
    "gamma/NOTES.md",
  ];
  let calls = 0;
  const results = await collectStream({
    cacheRoot,
    requests: [requestFor(control, files)],
    readSnapshotOnMiss: async () => {
      calls += 1;
      return control;
    },
  });

  assert.equal(calls, 1);
  assert.deepEqual(
    results.map((item) => ({
      path: item.path,
      status: item.status,
      text: Buffer.from(item.bytes).toString("utf8"),
    })),
    [
      { path: "SKILL.md", status: "read", text: "control skill\n" },
      { path: "alpha/notes.md", status: "read", text: "alpha notes\n" },
      { path: "beta/notes.md", status: "read", text: "beta notes\n" },
      { path: "gamma/NOTES.md", status: "read", text: "gamma notes\n" },
    ],
  );

  const reused = await collectStream({
    cacheRoot,
    requests: [requestFor(control, files)],
    readSnapshotOnMiss: async () => {
      throw new Error("offline reader must not be called for cached control");
    },
  });
  assert.deepEqual(
    reused.map((item) => Buffer.from(item.bytes).toString("utf8")),
    ["control skill\n", "alpha notes\n", "beta notes\n", "gamma notes\n"],
  );
});
