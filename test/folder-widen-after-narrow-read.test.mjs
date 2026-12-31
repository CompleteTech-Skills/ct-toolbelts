import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/widen-after-narrow";
const parentFolder = "skills/parent";
const childFolder = `${parentFolder}/child`;
const alphaFolder = `${parentFolder}/alpha`;
const betaFolder = `${parentFolder}/beta`;
const contents = new Map([
  [`${parentFolder}/SKILL.md`, Buffer.from("parent skill\n")],
  [`${parentFolder}/parent.txt`, Buffer.from("parent body\n")],
  [`${childFolder}/SKILL.md`, Buffer.from("child skill\n")],
  [`${childFolder}/guide.txt`, Buffer.from("shared sibling bytes\n")],
  [`${alphaFolder}/SKILL.md`, Buffer.from("alpha skill\n")],
  [`${alphaFolder}/guide.txt`, Buffer.from("shared sibling bytes\n")],
  [`${betaFolder}/SKILL.md`, Buffer.from("beta skill\n")],
  [`${betaFolder}/guide.txt`, Buffer.from("shared sibling bytes\n")],
]);

function makeCommit() {
  const trees = {};
  const oid = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  const saveTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort(([a], [b]) => a.localeCompare(b))
        .flatMap(([name, mode, id]) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = oid("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };
  const blobIds = new Map(
    [...contents].map(([path, bytes]) => [path, oid("blob", bytes)]),
  );
  const directory = (prefix) => {
    const direct = [...contents.keys()].filter((path) => {
      if (prefix && !path.startsWith(`${prefix}/`)) return false;
      const rest = path.slice(prefix ? prefix.length + 1 : 0);
      return rest && !rest.includes("/");
    });
    const dirs = new Set();
    for (const path of contents.keys()) {
      if (prefix && !path.startsWith(`${prefix}/`)) continue;
      const rest = path.slice(prefix ? prefix.length + 1 : 0);
      const slash = rest.indexOf("/");
      if (slash > 0) dirs.add(rest.slice(0, slash));
    }
    return saveTree([
      ...direct.map((path) => [
        path.slice(prefix ? prefix.length + 1 : 0),
        "100644",
        blobIds.get(path),
      ]),
      ...[...dirs].map((name) => [
        name,
        "40000",
        directory(prefix ? `${prefix}/${name}` : name),
      ]),
    ]);
  };
  const root = directory("");
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic folder widening\n`,
  );
  return {
    commit: oid("commit", commitBody),
    git: { commit: commitBody.toString("base64"), trees },
  };
}

const source = makeCommit();
const identity = (folder) => ({ repository, folder, commit: source.commit });
function snapshot(folder) {
  const prefix = `${folder}/`;
  return {
    ...identity(folder),
    complete: true,
    git: source.git,
    entries: [...contents]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, bytes]) => ({
        path: path.slice(prefix.length),
        kind: "file",
        executable: false,
        bytes: new Uint8Array(bytes),
      })),
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "folder-widen-after-narrow-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function inventory(root) {
  const files = {};
  const walk = async (prefix = "") => {
    const dir = prefix ? join(root, ...prefix.split("/")) : root;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected symlink: ${path}`,
      );
      if (entry.isDirectory()) await walk(path);
      else if (entry.name !== "manifest.json")
        files[path] = await readFile(join(dir, entry.name));
    }
  };
  await walk();
  return files;
}

async function manifest(result) {
  return JSON.parse(
    await readFile(join(dirname(result.path), "manifest.json"), "utf8"),
  );
}

async function assertSnapshot(result, folder) {
  const expected = Object.fromEntries(
    [...contents]
      .filter(([path]) => path.startsWith(`${folder}/`))
      .map(([path, bytes]) => [path.slice(folder.length + 1), bytes]),
  );
  assert.deepEqual(result.files, Object.keys(expected).sort());
  assert.deepEqual(await inventory(result.path), expected);
}

test("widening an interrupted parent read leaves a complete child and sibling available offline", async (t) => {
  const cacheRoot = await makeRoot(t);
  let childCalls = 0;
  const child = await cacheSkillFolder({
    ...identity(childFolder),
    cacheRoot,
    readSnapshot: async () => {
      childCalls++;
      return snapshot(childFolder);
    },
  });
  assert.equal(childCalls, 1);
  await assertSnapshot(child, childFolder);

  const interruption = new Error(
    "synthetic parent read interrupted after sibling data",
  );
  let parentReads = 0;
  await assert.rejects(
    cacheSkillFolder({
      ...identity(parentFolder),
      cacheRoot,
      readSnapshot: async () => {
        parentReads++;
        const partial = snapshot(parentFolder);
        assert.ok(
          partial.entries.some((entry) => entry.path === "alpha/guide.txt"),
        );
        throw interruption;
      },
    }),
    (error) => error === interruption,
  );
  assert.equal(parentReads, 1);

  const alpha = await cacheSkillFolder({
    ...identity(alphaFolder),
    cacheRoot,
    readSnapshot: async () => snapshot(alphaFolder),
  });
  await assertSnapshot(alpha, alphaFolder);

  const offline = async () => {
    throw new Error("offline reader must not run for published folders");
  };
  const reopenedChild = await cacheSkillFolder({
    ...identity(childFolder),
    cacheRoot,
    readSnapshot: offline,
  });
  await assertSnapshot(reopenedChild, childFolder);
  await assert.rejects(
    cacheSkillFolder({
      ...identity(parentFolder),
      cacheRoot,
      readSnapshot: offline,
    }),
    /offline reader must not run/,
  );
  const reopenedAlpha = await cacheSkillFolder({
    ...identity(alphaFolder),
    cacheRoot,
    readSnapshot: offline,
  });
  await assertSnapshot(reopenedAlpha, alphaFolder);

  const retriedParent = await cacheSkillFolder({
    ...identity(parentFolder),
    cacheRoot,
    readSnapshot: async () => snapshot(parentFolder),
  });
  await assertSnapshot(retriedParent, parentFolder);

  const cleanRoot = await makeRoot(t);
  for (const folder of [childFolder, alphaFolder, parentFolder]) {
    const clean = await cacheSkillFolder({
      ...identity(folder),
      cacheRoot: cleanRoot,
      readSnapshot: async () => snapshot(folder),
    });
    const replayed = await cacheSkillFolder({
      ...identity(folder),
      cacheRoot,
      readSnapshot: offline,
    });
    assert.deepEqual(await manifest(replayed), await manifest(clean));
    assert.deepEqual(
      await inventory(replayed.path),
      await inventory(clean.path),
    );
  }
});
