import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/path-length-skills";
const payloads = new Map([[".", Buffer.from("tiny synthetic root skill\n")]]);

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildRevision(folders) {
  const trees = {};
  const root = new Map();
  for (const folder of folders) {
    let current = root;
    const segments = folder === "." ? [] : folder.split("/");
    for (const segment of segments) {
      if (!current.has(segment)) current.set(segment, new Map());
      current = current.get(segment);
    }
    current.set("SKILL.md", payloads.get(folder));
  }

  function writeTree(entries) {
    const body = Buffer.concat(
      [...entries]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .flatMap(([name, value]) => {
          const isDirectory = value instanceof Map;
          const id = isDirectory ? writeTree(value) : objectId("blob", value);
          return [
            Buffer.from(`${isDirectory ? "40000" : "100644"} ${name}\0`),
            Buffer.from(id, "hex"),
          ];
        }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commit = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\npath length fixture\n`,
  );
  const actualCommit = objectId("commit", commit);
  return {
    commit: actualCommit,
    snapshot(folder) {
      return {
        repository,
        folder,
        commit: actualCommit,
        complete: true,
        git: { commit: commit.toString("base64"), trees },
        entries: [
          {
            path: "SKILL.md",
            kind: "file",
            executable: false,
            bytes: payloads.get(folder),
          },
        ],
      };
    },
  };
}

function beltText(folder, commit) {
  return `format_version: 1\nname: path-length-check\nversion: 1.0.0\nitems:\n  - kind: skill\n    name: synthetic-skill\n    repo: github.com/${repository}\n    path: ${folder}\n    commit: ${commit}\n`;
}

function parsedBelt(folder, commit) {
  const result = readBelt(beltText(folder, commit), "portable");
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.belt;
}

async function cacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-path-length-handoff-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function layouts(length) {
  const manyShort = Array.from({ length: Math.ceil(length / 2) }, () => "a");
  if (manyShort.join("/").length > length) manyShort.pop();
  manyShort[manyShort.length - 1] += "a".repeat(
    length - manyShort.join("/").length,
  );
  return [`a`.repeat(length), manyShort.join("/")];
}

test("folder path length identity passes schema, snapshot handoff, and offline cache", async (t) => {
  const cache = await cacheRoot(t);
  const rootRevision = buildRevision(["."]);
  const rootBelt = parsedBelt(".", rootRevision.commit);
  const rootCalls = [];
  const rootCached = await cacheSkillFolder({
    repository: rootBelt.items[0].repo,
    folder: rootBelt.items[0].path,
    commit: rootBelt.items[0].commit,
    cacheRoot: cache,
    readSnapshot: async (identity) => {
      rootCalls.push({ ...identity });
      return rootRevision.snapshot(identity.folder);
    },
  });
  assert.deepEqual(rootCalls, [
    { repository, folder: ".", commit: rootRevision.commit },
  ]);
  assert.deepEqual(rootCached.identity, {
    repository,
    folder: ".",
    commit: rootRevision.commit,
  });
  assert.deepEqual(
    await readFile(join(rootCached.path, "SKILL.md")),
    payloads.get("."),
  );

  for (const length of [239, 240]) {
    await t.test(
      `${length} characters preserve both segment layouts`,
      async (st) => {
        const folders = layouts(length);
        assert.equal(folders[0].length, length);
        assert.equal(folders[1].length, length);
        assert.notEqual(folders[0], folders[1]);
        payloads.set(
          folders[0],
          Buffer.from(`payload for long component ${length}\n`),
        );
        payloads.set(
          folders[1],
          Buffer.from(`payload for short segments ${length}\n`),
        );
        const revision = buildRevision(folders);
        const calls = [];

        for (const folder of folders) {
          const belt = parsedBelt(folder, revision.commit);
          assert.equal(belt.items[0].path, folder);
          const cached = await cacheSkillFolder({
            repository: belt.items[0].repo,
            folder: belt.items[0].path,
            commit: belt.items[0].commit,
            cacheRoot: cache,
            readSnapshot: async (identity) => {
              calls.push({ ...identity });
              return revision.snapshot(identity.folder);
            },
          });
          assert.deepEqual(cached.identity, {
            repository,
            folder,
            commit: revision.commit,
          });
          assert.deepEqual(
            await readFile(join(cached.path, "SKILL.md")),
            payloads.get(folder),
          );
        }
        assert.deepEqual(
          calls,
          folders.map((folder) => ({
            repository,
            folder,
            commit: revision.commit,
          })),
        );

        for (const folder of folders) {
          const reopened = await cacheSkillFolder({
            repository,
            folder,
            commit: revision.commit,
            cacheRoot: cache,
            readSnapshot: async () => {
              assert.fail(
                "offline cache reuse must not call the snapshot reader",
              );
            },
          });
          assert.deepEqual(reopened.identity, {
            repository,
            folder,
            commit: revision.commit,
          });
          assert.deepEqual(
            await readFile(join(reopened.path, "SKILL.md")),
            payloads.get(folder),
          );
        }
        assert.equal(calls.length, folders.length);
        await st.test(
          "last-character difference keeps separate payloads",
          async () => {
            const first = folders[0].slice(0, -1) + "x";
            const second = folders[0].slice(0, -1) + "y";
            payloads.set(first, Buffer.from("last character x payload\n"));
            payloads.set(second, Buffer.from("last character y payload\n"));
            const distinctRevision = buildRevision([first, second]);
            const results = [];
            for (const folder of [first, second]) {
              const cached = await cacheSkillFolder({
                repository,
                folder,
                commit: distinctRevision.commit,
                cacheRoot: cache,
                readSnapshot: async (identity) =>
                  distinctRevision.snapshot(identity.folder),
              });
              results.push(cached);
            }
            assert.notEqual(results[0].path, results[1].path);
            assert.deepEqual(
              await readFile(join(results[0].path, "SKILL.md")),
              payloads.get(first),
            );
            assert.deepEqual(
              await readFile(join(results[1].path, "SKILL.md")),
              payloads.get(second),
            );
          },
        );
      },
    );
  }

  const tooLong = "a".repeat(241);
  const rejected = readBelt(beltText(tooLong, rootRevision.commit), "portable");
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.problems.some((problem) => problem.field.endsWith(".path")),
  );
  let handoffs = 0;
  if (rejected.ok)
    await cacheSkillFolder({
      repository,
      folder: rejected.belt.items[0].path,
      commit: rejected.belt.items[0].commit,
      cacheRoot: cache,
      readSnapshot: async () => {
        handoffs += 1;
        return rootRevision.snapshot(tooLong);
      },
    });
  assert.equal(handoffs, 0);
});
