import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const identity = {
  repository: "example-org/empty-directory-case-clash",
  folder: "skills/synthetic",
};

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function treeBytes(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(`${a.kind === "tree" ? `${a.name}/` : a.name}`);
    const right = Buffer.from(`${b.kind === "tree" ? `${b.name}/` : b.name}`);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(
        `${entry.kind === "tree" ? "40000" : "100644"} ${entry.name}\0`,
      ),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

function makeSnapshot({ files, directories = [] }) {
  const allTrees = {};
  const fullPath = (path) => `${identity.folder}/${path}`;
  const fileMap = new Map(
    files.map((file) => [fullPath(file.path), Buffer.from(file.text)]),
  );
  const fullDirectories = directories.map(fullPath);
  const nodes = new Map([["", { files: [], dirs: new Set() }]]);
  function node(path) {
    if (!nodes.has(path)) nodes.set(path, { files: [], dirs: new Set() });
    return nodes.get(path);
  }
  for (const path of [...fullDirectories, ...fileMap.keys()]) {
    const parts = path.split("/");
    const isFile = fileMap.has(path);
    const parentParts = isFile ? parts.slice(0, -1) : parts;
    for (let length = 0; length <= parentParts.length; length++) {
      const current = parentParts.slice(0, length).join("/");
      node(current);
      if (length)
        node(parentParts.slice(0, length - 1).join("/")).dirs.add(
          parts[length - 1],
        );
    }
    if (isFile) node(parts.slice(0, -1).join("/")).files.push(parts.at(-1));
  }
  function build(path) {
    const current = node(path);
    const entries = [];
    for (const name of current.dirs)
      entries.push({
        name,
        kind: "tree",
        id: build(path ? `${path}/${name}` : name),
      });
    for (const name of current.files) {
      const bytes = fileMap.get(path ? `${path}/${name}` : name);
      entries.push({ name, kind: "file", id: objectId("blob", bytes) });
    }
    const body = treeBytes(entries);
    const id = objectId("tree", body);
    allTrees[id] = body.toString("base64");
    return id;
  }
  const rootId = build("");
  const commitBytes = Buffer.from(
    `tree ${rootId}\nauthor Fixture <fixture@example.invalid> 1 +0000\ncommitter Fixture <fixture@example.invalid> 1 +0000\n\nsynthetic fixture\n`,
  );
  const commitId = objectId("commit", commitBytes);
  const selectedTrees = {};
  function collect(id) {
    selectedTrees[id] = allTrees[id];
    const body = Buffer.from(allTrees[id], "base64");
    for (let offset = 0; offset < body.length;) {
      const end = body.indexOf(0, offset);
      const mode = body.toString("utf8", offset, end).split(" ", 1)[0];
      const next = end + 21;
      if (mode === "40000") collect(body.toString("hex", end + 1, next));
      offset = next;
    }
  }
  collect(rootId);
  const entries = files.map((file) => ({
    path: file.path,
    kind: "file",
    executable: false,
    bytes: fileMap.get(fullPath(file.path)),
  }));
  return {
    ...identity,
    commit: commitId,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees: selectedTrees },
    entries,
  };
}

async function sandbox(t) {
  const path = await realpath(
    await mkdtemp(join(tmpdir(), "case-clash-empty-subdirs-")),
  );
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function options(cacheRoot, snapshot, readSnapshot) {
  return {
    ...identity,
    commit: snapshot.commit,
    cacheRoot,
    readSnapshot: readSnapshot ?? (async () => snapshot),
  };
}

test("case-colliding explicit empty directories and populated paths are rejected in either entry order", async (t) => {
  const variants = [
    {
      empty: "Assets/Empty/void",
      populated: "assets/full/content.txt",
      file: "assets/full/content.txt",
    },
    {
      empty: "docs/Empty/Deep",
      populated: "docs/empty/deep/other.md",
      file: "docs/empty/deep/other.md",
    },
    {
      empty: "assets/empty/void",
      populated: "Assets/full/content.txt",
      file: "Assets/full/content.txt",
    },
  ];
  for (const [index, variant] of variants.entries()) {
    await t.test(
      `variant ${index + 1}: ${variant.empty} vs ${variant.populated}`,
      async (t) => {
        const root = await sandbox(t);
        const baseFiles = [
          { path: "SKILL.md", text: "synthetic skill\n" },
          { path: variant.file, text: "synthetic leaf\n" },
        ];
        for (const reverse of [false, true]) {
          const files = reverse ? [...baseFiles].reverse() : baseFiles;
          const snapshot = makeSnapshot({
            files,
            directories: [variant.empty],
          });
          let reads = 0;
          await assert.rejects(
            cacheSkillFolder(
              options(root, snapshot, async () => {
                reads++;
                return snapshot;
              }),
            ),
            /Duplicate portable snapshot path/,
          );
          assert.equal(reads, 1);
          assert.deepEqual(
            await readdir(root),
            [],
            "refusal leaves no cache generation to reopen",
          );
          await assert.rejects(
            cacheSkillFolder(
              options(root, snapshot, async () => {
                throw new Error("offline");
              }),
            ),
            /offline/,
            "offline reopen cannot observe a partial folder",
          );
          assert.deepEqual(await readdir(root), []);
        }
      },
    );
  }
});

test("one consistently spelled parent allows distinct empty and populated children", async (t) => {
  const root = await sandbox(t);
  const snapshot = makeSnapshot({
    files: [
      { path: "SKILL.md", text: "synthetic skill\n" },
      { path: "assets/populated/leaf.txt", text: "payload\n" },
    ],
    directories: ["assets/empty/deeper"],
  });
  const cached = await cacheSkillFolder(options(root, snapshot));
  assert.deepEqual(cached.files, ["SKILL.md", "assets/populated/leaf.txt"]);
  const reopened = await cacheSkillFolder(
    options(root, snapshot, async () => {
      throw new Error("offline");
    }),
  );
  assert.deepEqual(reopened.files, cached.files);
});

test("different parent folders may contain identically named empty children", async (t) => {
  const root = await sandbox(t);
  const snapshot = makeSnapshot({
    files: [{ path: "SKILL.md", text: "synthetic skill\n" }],
    directories: ["alpha/empty", "beta/empty"],
  });
  const cached = await cacheSkillFolder(options(root, snapshot));
  assert.deepEqual(cached.files, ["SKILL.md"]);
  const reopened = await cacheSkillFolder(
    options(root, snapshot, async () => {
      throw new Error("offline");
    }),
  );
  assert.deepEqual(reopened.files, cached.files);
});
