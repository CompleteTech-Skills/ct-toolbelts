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
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/skills";
const folder = "skills/relocation";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "case-clash-relocation-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeSnapshot({
  message,
  parent,
  timestamp,
  files,
  directories = [],
  reusedSubtree,
}) {
  const trees = {};
  const algorithm = "sha1";
  const objectId = (type, body) =>
    createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const makeTree = (entries) => {
    const ordered = [...entries].sort(([modeA, nameA], [modeB, nameB]) =>
      Buffer.compare(
        Buffer.from(`${nameA}${modeA === "40000" ? "/" : ""}`),
        Buffer.from(`${nameB}${modeB === "40000" ? "/" : ""}`),
      ),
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
  };

  const root = new Map();
  const ensureDirectory = (path) => {
    let node = root;
    for (const segment of path.split("/")) {
      if (!node.has(segment)) node.set(segment, new Map());
      node = node.get(segment);
    }
    return node;
  };
  for (const path of directories) ensureDirectory(path);
  for (const file of files) {
    const parts = file.path.split("/");
    const node =
      parts.length === 1 ? root : ensureDirectory(parts.slice(0, -1).join("/"));
    node.set(parts.at(-1), {
      mode: file.executable ? "100755" : "100644",
      id: objectId("blob", file.bytes),
    });
  }
  const allFiles = [...files];
  if (reusedSubtree) {
    const subtree = new Map(
      reusedSubtree.files.map((file) => {
        allFiles.push(
          ...reusedSubtree.paths.map((prefix) => ({
            ...file,
            path: `${prefix}/${file.path}`,
          })),
        );
        return [
          file.path,
          {
            mode: file.executable ? "100755" : "100644",
            id: objectId("blob", file.bytes),
          },
        ];
      }),
    );
    for (const path of reusedSubtree.paths) {
      const parts = path.split("/");
      ensureDirectory(parts.slice(0, -1).join("/")).set(parts.at(-1), subtree);
    }
  }
  const writeTree = (node) =>
    makeTree(
      [...node.entries()].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, writeTree(value)]
          : [value.mode, name, value.id],
      ),
    );

  // Folder path wrapper, so the cache verifies the requested subtree.
  let rootTree = writeTree(root);
  for (const segment of folder.split("/").reverse())
    rootTree = makeTree([["40000", segment, rootTree]]);
  const parentLine = parent ? `parent ${parent}\n` : "";
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const body = Buffer.from(
    `tree ${rootTree}\n${parentLine}author ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository,
    folder,
    commit: objectId("commit", body),
    complete: true,
    git: { commit: body.toString("base64"), trees },
    entries: allFiles.map((file) => ({ ...file, kind: "file" })),
  };
}

function file(path, contents, executable = false) {
  return { path, bytes: Buffer.from(contents), executable };
}

async function assertFiles(cached, expected) {
  assert.deepEqual(cached.files, Object.keys(expected).sort());
  for (const [path, item] of Object.entries(expected)) {
    const fullPath = join(cached.path, ...path.split("/"));
    assert.deepEqual(await readFile(fullPath), item.bytes, path);
    if (process.platform !== "win32") {
      assert.equal(
        (await lstat(fullPath)).mode & 0o111,
        item.executable ? 0o111 : 0,
        `mode for ${path}`,
      );
    }
  }
}

test("rejects a case clash after a cached subtree is relocated", async (t) => {
  const cacheRoot = await sandbox(t);
  const skill = file("SKILL.md", "synthetic skill\n");
  const initialFiles = [
    skill,
    file("Area/deep/first.md", "initial first\n", true),
  ];
  const initial = makeSnapshot({
    message: "valid initial revision",
    timestamp: 1700000201,
    files: initialFiles,
  });

  // The initial revision already contains this exact tree at Area/deep.
  // The second revision reuses its object at area/nested/deeper, one level
  // lower. The sibling roots differ only by case, and their distinct leaves
  // would evade a whole-file-name check.
  const leafFirst = file("first.md", "ambiguous first\n", true);
  const ambiguous = makeSnapshot({
    message: "case collision after relocation",
    parent: initial.commit,
    timestamp: 1700000202,
    files: [
      skill,
      file("Area/direct.md", "upper branch\n"),
      file("area/second.md", "lower branch\n"),
    ],
    reusedSubtree: {
      paths: ["Area/deep", "area/nested/deeper"],
      files: [leafFirst],
    },
  });

  const corrected = makeSnapshot({
    message: "corrected case spelling",
    parent: ambiguous.commit,
    timestamp: 1700000203,
    files: [
      skill,
      file("UpperArea/direct.md", "corrected upper branch\n"),
      file("UpperArea/deep/first.md", "corrected first\n", true),
      file("lowerArea/second.md", "corrected lower branch\n"),
      file("lowerArea/nested/second.md", "corrected second\n"),
    ],
  });

  const cachedInitial = await cacheSkillFolder({
    repository,
    folder,
    commit: initial.commit,
    cacheRoot,
    readSnapshot: async () => initial,
  });
  await assertFiles(
    cachedInitial,
    Object.fromEntries(initialFiles.map((f) => [f.path, f])),
  );
  const entriesAfterInitial = (await readdir(cacheRoot)).sort();

  await assert.rejects(
    cacheSkillFolder({
      repository,
      folder,
      commit: ambiguous.commit,
      cacheRoot,
      readSnapshot: async () => ambiguous,
    }),
    /Duplicate portable snapshot path/,
  );
  assert.deepEqual((await readdir(cacheRoot)).sort(), entriesAfterInitial);

  let offlineReads = 0;
  const reopenedInitial = await cacheSkillFolder({
    repository,
    folder,
    commit: initial.commit,
    cacheRoot,
    readSnapshot: async () => {
      offlineReads++;
      throw new Error("offline");
    },
  });
  assert.equal(offlineReads, 0);
  assert.deepEqual(reopenedInitial, cachedInitial);
  await assertFiles(
    reopenedInitial,
    Object.fromEntries(initialFiles.map((f) => [f.path, f])),
  );

  const cachedCorrected = await cacheSkillFolder({
    repository,
    folder,
    commit: corrected.commit,
    cacheRoot,
    readSnapshot: async () => corrected,
  });
  await assertFiles(
    cachedCorrected,
    Object.fromEntries(corrected.entries.map((entry) => [entry.path, entry])),
  );
});
