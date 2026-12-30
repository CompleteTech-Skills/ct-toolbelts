import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/literal-folder-names";
const folder = "skills/field notes+100%#";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildRevision(changedSpaceFile) {
  const trees = {};
  const files = new Map([
    ["SKILL.md", Buffer.from("synthetic skill\n")],
    ["guide with space.txt", Buffer.from(changedSpaceFile)],
    ["guide%20.txt", Buffer.from("literal percent-two-zero filename\n")],
    ["plus+hash#.md", Buffer.from("plus and hash filename\n")],
    [
      "nested folder/deeper+%23/hash #.txt",
      Buffer.from("nested literal path bytes\n"),
    ],
  ]);

  function makeTree(entries) {
    const ordered = [...entries].sort(
      ([leftMode, leftName], [rightMode, rightName]) => {
        const left = Buffer.from(leftName + (leftMode === "40000" ? "/" : ""));
        const right = Buffer.from(
          rightName + (rightMode === "40000" ? "/" : ""),
        );
        return Buffer.compare(left, right);
      },
    );
    const body = Buffer.concat(
      ordered.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  function directory(entries) {
    const grouped = new Map();
    const leaves = [];
    for (const [path, bytes] of entries) {
      const [head, ...tail] = path.split("/");
      if (tail.length === 0) {
        leaves.push(["100644", head, objectId("blob", bytes)]);
      } else {
        const children = grouped.get(head) ?? [];
        children.push([tail.join("/"), bytes]);
        grouped.set(head, children);
      }
    }
    for (const [name, children] of grouped)
      leaves.push(["40000", name, directory(children)]);
    return makeTree(leaves);
  }

  const selectedTree = directory([...files]);
  const rootTree = makeTree([
    [
      "40000",
      "skills",
      makeTree([["40000", "field notes+100%#", selectedTree]]),
    ],
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nliteral path fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    commit,
    files,
    snapshot(target) {
      assert.equal(target, folder);
      return {
        repository,
        folder: target,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [...files].map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      };
    },
  };
}

async function inventory(root) {
  const files = [];
  async function walk(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else files.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return files.sort();
}

async function assertCached(result, expected) {
  const names = [...expected.keys()].sort();
  assert.deepEqual(result.files, names);
  assert.deepEqual(await inventory(result.path), names);
  for (const [path, bytes] of expected)
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
}

test("literal filesystem names are cached and reused independently per commit", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "folder-literal-name-reuse-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const first = buildRevision("space filename revision one\n");
  const second = buildRevision("space filename revision two\n");
  assert.notEqual(first.commit, second.commit);
  assert.notEqual(
    first.files.get("guide with space.txt").toString(),
    first.files.get("guide%20.txt").toString(),
  );

  async function request(revision, readSnapshot) {
    return cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot,
    });
  }

  for (const revision of [first, second]) {
    const filled = await request(revision, async (identity) =>
      revision.snapshot(identity.folder),
    );
    await assertCached(filled, revision.files);
  }

  const unavailable = async () => {
    throw new Error(
      "snapshot reader must not be consulted for a cached commit",
    );
  };
  for (const revision of [first, second]) {
    const reopened = await request(revision, unavailable);
    await assertCached(reopened, revision.files);
  }
});
