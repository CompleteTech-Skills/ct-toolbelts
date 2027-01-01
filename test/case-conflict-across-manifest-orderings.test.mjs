import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/case-conflict-orderings";
const folder = "skills/ordering-fixture";

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const result = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const tail of permutations(rest)) {
      result.push([items[i], ...tail]);
    }
  }
  return result;
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSnapshot(commitLabel, files) {
  const trees = {};
  const root = new Map();

  for (const { path, bytes } of files) {
    let directory = root;
    const segments = path.split("/");
    for (const segment of segments.slice(0, -1)) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set(segments.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }

  const encodeTree = (directory) => {
    const sorted = [...directory.entries()].sort(
      ([leftName, left], [rightName, right]) => {
        const leftKey = `${leftName}${left instanceof Map ? "/" : ""}`;
        const rightKey = `${rightName}${right instanceof Map ? "/" : ""}`;
        return Buffer.compare(Buffer.from(leftKey), Buffer.from(rightKey));
      },
    );
    const body = Buffer.concat(
      sorted.flatMap(([name, value]) => {
        const mode = value instanceof Map ? "40000" : value.mode;
        const id = value instanceof Map ? encodeTree(value) : value.id;
        return [Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")];
      }),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  let rootTree = encodeTree(root);
  for (const segment of folder.split("/").reverse()) {
    const body = Buffer.concat([
      Buffer.from(`40000 ${segment}\0`),
      Buffer.from(rootTree, "hex"),
    ]);
    rootTree = objectId("tree", body);
    trees[rootTree] = body.toString("base64");
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${commitLabel}\n`,
  );

  return {
    repository,
    folder,
    commit: objectId("commit", commitBytes),
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

function file(path, text) {
  return { path, bytes: Buffer.from(text, "utf8") };
}

async function freshCacheRoot(t) {
  const dir = await mkdtemp(join(tmpdir(), "case-conflict-orderings-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function readInventoryAndBytes(root) {
  const dirs = [];
  const files = {};

  async function walk(prefix) {
    const dirPath = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dirPath, { withFileTypes: true })) {
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${entry.name}`,
      );
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        dirs.push(rel);
        await walk(rel);
      } else {
        assert.equal(entry.isFile(), true, `unexpected entry type: ${rel}`);
        files[rel] = await readFile(join(root, ...rel.split("/")));
      }
    }
  }

  await walk("");
  dirs.sort(comparePaths);
  return { dirs, files };
}

function expectedBytesByPath(files) {
  return Object.fromEntries(
    [...files]
      .sort((a, b) => comparePaths(a.path, b.path))
      .map(({ path, bytes }) => [path, bytes]),
  );
}

const scenarios = [
  {
    name: "shallow",
    spellings: ["refs", "Refs", "REFS"],
    consistentDir: "refs",
    expectedDirs: ["clean", "clean/sub", "refs"],
  },
  {
    name: "nested",
    spellings: ["docs/refs", "docs/Refs", "docs/REFS"],
    consistentDir: "docs/refs",
    expectedDirs: ["clean", "clean/sub", "docs", "docs/refs"],
  },
];

for (const scenario of scenarios) {
  test(`${scenario.name} case collision is reported consistently across all six manifest orderings`, async (t) => {
    const baseFiles = [
      file("SKILL.md", `---\nname: ${scenario.name}-ordering\n---\n# Test\n`),
      file("clean/note.md", "clean subtree note\n"),
      file("clean/sub/info.txt", "clean nested info\n"),
    ];
    const children = [
      { name: "alpha.md", body: "alpha payload\n" },
      { name: "beta.md", body: "beta payload\n" },
      { name: "gamma.md", body: "gamma payload\n" },
    ];
    const variants = scenario.spellings.map((dir, index) => ({
      dir,
      entry: file(`${dir}/${children[index].name}`, children[index].body),
    }));
    const allOrders = permutations(variants);
    assert.equal(allOrders.length, 6);

    const retryFiles = [
      ...baseFiles,
      ...children.map(({ name, body }) =>
        file(`${scenario.consistentDir}/${name}`, body),
      ),
    ];
    const retrySnapshot = buildSnapshot(
      `${scenario.name} consistent retry`,
      retryFiles,
    );
    const expectedFiles = expectedBytesByPath(retryFiles);
    const expectedFilePaths = Object.keys(expectedFiles);

    for (const order of allOrders) {
      const label = order.map((item) => item.dir).join(" -> ");
      await t.test(label, async (t) => {
        const cacheRoot = await freshCacheRoot(t);
        const collidingFiles = [
          ...baseFiles,
          ...order.map((item) => item.entry),
        ];
        const collidingSnapshot = buildSnapshot(
          `${scenario.name} collision ${label}`,
          collidingFiles,
        );

        let collisionReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: collidingSnapshot.commit,
            cacheRoot,
            readSnapshot: async (identity) => {
              collisionReads++;
              assert.deepEqual(identity, {
                repository,
                folder,
                commit: collidingSnapshot.commit,
              });
              return collidingSnapshot;
            },
          }),
          (error) => {
            assert.ok(error instanceof Error);
            assert.equal(
              error.message,
              `Duplicate portable snapshot path: ${order[1].dir}`,
            );
            return true;
          },
        );
        assert.equal(collisionReads, 1);
        assert.deepEqual(await readdir(cacheRoot), []);

        let offlineMissReads = 0;
        await assert.rejects(
          cacheSkillFolder({
            repository,
            folder,
            commit: collidingSnapshot.commit,
            cacheRoot,
            readSnapshot: async () => {
              offlineMissReads++;
              throw new Error("offline: source unavailable");
            },
          }),
          /offline: source unavailable/,
        );
        assert.equal(offlineMissReads, 1);
        assert.deepEqual(await readdir(cacheRoot), []);

        let retryReads = 0;
        const cached = await cacheSkillFolder({
          repository,
          folder,
          commit: retrySnapshot.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            retryReads++;
            assert.deepEqual(identity, {
              repository,
              folder,
              commit: retrySnapshot.commit,
            });
            return retrySnapshot;
          },
        });
        assert.equal(retryReads, 1);
        assert.deepEqual(cached.files, expectedFilePaths);

        let offlineHitReads = 0;
        const reopened = await cacheSkillFolder({
          repository,
          folder,
          commit: retrySnapshot.commit,
          cacheRoot,
          readSnapshot: async () => {
            offlineHitReads++;
            throw new Error("offline reader must not be called on cache hit");
          },
        });
        assert.equal(offlineHitReads, 0);
        assert.deepEqual(reopened, cached);

        const inventory = await readInventoryAndBytes(reopened.path);
        assert.deepEqual(
          inventory.dirs,
          [...scenario.expectedDirs].sort(comparePaths),
        );
        assert.deepEqual(
          Object.keys(inventory.files).sort(comparePaths),
          expectedFilePaths,
        );
        assert.deepEqual(inventory.files, expectedFiles);
      });
    }
  });
}
