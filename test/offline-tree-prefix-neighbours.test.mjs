import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/tree-prefix-neighbours";
const folder = "skills/docs";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function saveTree(trees, entries) {
  const sorted = [...entries].sort((left, right) => {
    const key = ([mode, name]) =>
      Buffer.from(`${name}${mode === "40000" ? "/" : ""}`);
    return Buffer.compare(key(left), key(right));
  });
  const body = Buffer.concat(
    sorted.flatMap(([mode, name, id]) => [
      Buffer.from(`${mode} ${name}\0`),
      Buffer.from(id, "hex"),
    ]),
  );
  const id = objectId("tree", body);
  trees[id] = body.toString("base64");
  return id;
}

function makeRevision({ label, timestamp, parent, moved }) {
  const files = [
    {
      path: "SKILL.md",
      bytes: Buffer.from("# Prefix neighbours\n"),
      executable: false,
    },
    {
      path: "docs/runner.sh",
      bytes: Buffer.from("#!/bin/sh\nprintf fixture\\n\n"),
      executable: true,
    },
    {
      path: "docs-old/kept.bin",
      bytes: Buffer.from([0, 255, 9, 0]),
      executable: false,
    },
    {
      path: moved ? "docs-old/guide.md" : "docs/guide.md",
      bytes: Buffer.from("same guide bytes across revisions\n"),
      executable: false,
    },
    {
      path: "docs.md",
      bytes: Buffer.from("a file beside docs/\n"),
      executable: false,
    },
  ];
  const trees = {};
  const root = new Map();
  for (const file of files) {
    const segments = file.path.split("/");
    let node = root;
    for (const segment of segments.slice(0, -1)) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    node.set(segments.at(-1), file);
  }
  const buildDir = (node) => {
    const children = [];
    for (const [name, value] of node) {
      if (value instanceof Map) {
        children.push(["40000", name, buildDir(value)]);
      } else {
        children.push([
          value.executable ? "100755" : "100644",
          name,
          objectId("blob", value.bytes),
        ]);
      }
    }
    return saveTree(trees, children);
  };
  const selectedTree = buildDir(root);
  const omittedTree = objectId("tree", Buffer.from(`omitted-${label}`));
  const omittedBlob = objectId("blob", Buffer.from(`outside-${label}`));
  const skillsTree = saveTree(trees, [
    ["40000", "docs", selectedTree],
    ["100644", "docs.md", omittedBlob],
    ["40000", "docs-old", omittedTree],
  ]);
  const rootTree = saveTree(trees, [
    ["40000", "skills", skillsTree],
    ["100644", "skills.md", omittedBlob],
    ["40000", "skills-old", omittedTree],
  ]);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBody);
  return {
    commit,
    skillsTree,
    files,
    snapshot: {
      repository,
      folder,
      commit,
      complete: true,
      git: { commit: commitBody.toString("base64"), trees },
      entries: files.map((file) => ({
        ...file,
        kind: "file",
        bytes: Buffer.from(file.bytes),
      })),
    },
  };
}

async function inventory(root) {
  const result = new Map();
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = join(directory, entry.name);
      assert.equal(
        entry.isSymbolicLink(),
        false,
        `unexpected link: ${entry.name}`,
      );
      if (entry.isDirectory()) await visit(fullPath);
      else
        result.set(
          relative(root, fullPath).split(sep).join("/"),
          await readFile(fullPath),
        );
    }
  }
  await visit(root);
  return result;
}

async function assertRevision(cached, revision, label) {
  assert.deepEqual(cached.files, revision.files.map(({ path }) => path).sort());
  const actual = await inventory(cached.path);
  assert.deepEqual(
    [...actual.keys()].sort(),
    revision.files.map(({ path }) => path).sort(),
    label,
  );
  for (const file of revision.files) {
    assert.deepEqual(
      actual.get(file.path),
      file.bytes,
      `${label}: ${file.path}`,
    );
    const info = await lstat(join(cached.path, ...file.path.split("/")));
    if (process.platform !== "win32")
      assert.equal(
        info.mode & 0o111,
        file.executable ? 0o111 : 0,
        `${label}: ${file.path} executable`,
      );
  }
}

test("retrieves exact folders beside similarly named tree entries and reopens offline", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "offline-tree-prefix-neighbours-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));

  const first = makeRevision({
    label: "first",
    timestamp: 1700003101,
    moved: false,
  });
  const second = makeRevision({
    label: "second",
    timestamp: 1700003102,
    parent: first.commit,
    moved: true,
  });
  const incomplete = makeRevision({
    label: "incomplete",
    timestamp: 1700003103,
    parent: second.commit,
    moved: true,
  });
  assert.notEqual(first.commit, second.commit);
  const skillsTree = Buffer.from(
    first.snapshot.git.trees[first.skillsTree],
    "base64",
  );
  const siblingOrder = [];
  for (let offset = 0; offset < skillsTree.length;) {
    const end = skillsTree.indexOf(0, offset);
    const field = skillsTree.toString("utf8", offset, end);
    siblingOrder.push(field.slice(field.indexOf(" ") + 1));
    offset = end + 21;
  }
  assert.deepEqual(siblingOrder, ["docs-old", "docs.md", "docs"]);
  assert.deepEqual(
    first.files.find(({ path }) => path.endsWith("guide.md")).bytes,
    second.files.find(({ path }) => path.endsWith("guide.md")).bytes,
    "the moved file keeps its bytes",
  );
  const revisions = [first, second];
  const coldPaths = new Map();
  for (const revision of revisions) {
    let reads = 0;
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async () => {
        reads += 1;
        return revision.snapshot;
      },
    });
    assert.equal(reads, 1);
    await assertRevision(cached, revision, `cold/${revision.commit}`);
    coldPaths.set(revision.commit, cached.path);
  }

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: incomplete.commit,
      cacheRoot,
      readSnapshot: async () => ({
        ...incomplete.snapshot,
        entries: incomplete.snapshot.entries.slice(0, -1),
      }),
    }),
    /Snapshot does not match pinned Git folder/,
  );

  for (const revision of [...revisions].reverse()) {
    const cached = await cacheSkillFolder({
      repository,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async () =>
        assert.fail("offline reopen called snapshot reader"),
    });
    assert.equal(cached.path, coldPaths.get(revision.commit));
    await assertRevision(cached, revision, `offline/${revision.commit}`);
  }
});
