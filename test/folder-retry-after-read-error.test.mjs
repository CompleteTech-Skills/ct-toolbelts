import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const repository = "example-org/skills";
const folder = "skills/nested/demo";
const originalFiles = [
  { path: "SKILL.md", bytes: Buffer.from("# Synthetic demo\n") },
  {
    path: "references/guide.md",
    bytes: Buffer.from("Nested reference bytes\n"),
  },
  {
    path: "scripts/check.mjs",
    bytes: Buffer.from("export const check = true;\n"),
  },
];

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "folder-read-retry-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeSnapshot(files = originalFiles) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const makeTree = (items) => {
    items.sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return Buffer.compare(Buffer.from(keyA), Buffer.from(keyB));
    });
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const nested = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = nested;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), file);
  }
  const writeTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : ["100644", name, objectId("blob", value.bytes)],
      ),
    );
  let rootTree = writeTree(nested);
  for (const segment of folder.split("/").reverse())
    rootTree = makeTree([["40000", segment, rootTree]]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic read retry\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", commitBody),
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map(({ path, bytes }) => ({
      path,
      kind: "file",
      executable: false,
      bytes,
    })),
  };
}

async function assertContents(result, files) {
  assert.deepEqual(result.files, files.map(({ path }) => path).sort());
  for (const file of files)
    assert.deepEqual(
      await readFile(join(result.path, ...file.path.split("/"))),
      file.bytes,
    );
}

test("transient record, manifest, and payload read errors preserve offline generation", async (t) => {
  for (const target of ["record", "manifest", "payload"]) {
    await t.test(target, async (t) => {
      const root = await sandbox(t);
      const snapshot = makeSnapshot();
      const { cacheSkillFolder } =
        await import("../packages/core/src/skill-folder-cache.ts");
      let snapshotCalls = 0;
      const readSnapshot = async () => {
        snapshotCalls++;
        return snapshot;
      };
      const initial = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot: root,
        readSnapshot,
      });
      const initialNames = await readdir(root);
      const recordPath = join(
        root,
        initialNames.find((name) => /^[a-f0-9]{64}$/.test(name)),
      );
      const failingPath =
        target === "record"
          ? recordPath
          : target === "manifest"
            ? join(initial.path, "..", "manifest.json")
            : join(initial.path, "references", "guide.md");
      const fs = process.getBuiltinModule("node:fs/promises");
      const originalReadFile = fs.readFile;
      const mock = t.mock.method(fs, "readFile", async (path, encoding) => {
        if (path === failingPath)
          throw Object.assign(new Error(`temporary ${target} read failure`), {
            code: "EIO",
          });
        return originalReadFile(path, encoding);
      });
      const isolated = await import(
        `../packages/core/src/skill-folder-cache.ts?read-error-${target}`
      );
      mock.mock.restore();
      await assert.rejects(
        isolated.cacheSkillFolder({
          repository,
          folder,
          commit: snapshot.commit,
          cacheRoot: root,
          readSnapshot,
        }),
        { code: "EIO" },
      );
      assert.equal(snapshotCalls, 1);
      assert.deepEqual(await readdir(root), initialNames);

      const reopened = await cacheSkillFolder({
        repository,
        folder,
        commit: snapshot.commit,
        cacheRoot: root,
        readSnapshot: async () => {
          assert.fail("offline reopen must not call the snapshot provider");
        },
      });
      assert.equal(reopened.path, initial.path);
      await assertContents(reopened, originalFiles);
      assert.deepEqual(await readdir(root), initialNames);
      assert.equal(snapshotCalls, 1);
    });
  }
});

test("a genuinely missing payload file triggers repair and then reopens offline", async (t) => {
  const root = await sandbox(t);
  const snapshot = makeSnapshot();
  const { cacheSkillFolder } =
    await import("../packages/core/src/skill-folder-cache.ts");
  let snapshotCalls = 0;
  const readSnapshot = async () => {
    snapshotCalls++;
    return snapshot;
  };
  const initial = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot,
  });
  const initialNames = await readdir(root);
  await unlink(join(initial.path, "references", "guide.md"));

  const repaired = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot,
  });
  assert.equal(snapshotCalls, 2);
  assert.notEqual(repaired.path, initial.path);
  await assertContents(repaired, originalFiles);

  const reopened = await cacheSkillFolder({
    repository,
    folder,
    commit: snapshot.commit,
    cacheRoot: root,
    readSnapshot: async () => {
      assert.fail("offline reopen must reuse the repaired generation");
    },
  });
  assert.equal(reopened.path, repaired.path);
  await assertContents(reopened, originalFiles);
  assert.equal((await readdir(root)).length, initialNames.length + 2);
  assert.equal(snapshotCalls, 2);
});
