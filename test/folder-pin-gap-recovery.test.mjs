import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/pin-gap-skills";
const folder = "skills/guide";

function makeSnapshot(files, parent, timestamp) {
  const trees = {};
  const objectId = (type, body) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  const writeTree = (children) => {
    const sorted = [...children].sort(([modeA, nameA], [modeB, nameB]) => {
      const keyA = modeA === "40000" ? `${nameA}/` : nameA;
      const keyB = modeB === "40000" ? `${nameB}/` : nameB;
      return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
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
  };
  const root = new Map();
  for (const { path, bytes } of files) {
    let node = root;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      if (!node.has(part)) node.set(part, new Map());
      node = node.get(part);
    }
    node.set(parts.at(-1), {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  }
  const buildTree = (node) =>
    writeTree(
      [...node].map(([name, value]) =>
        value instanceof Map
          ? ["40000", name, buildTree(value)]
          : [value.mode, name, value.id],
      ),
    );
  const rootTree = buildTree(root);
  const author = `Fixture <fixture@example.invalid> ${timestamp} +0000`;
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\nrevision ${timestamp}\n`,
  );
  const commit = objectId("commit", commitBody);
  const prefix = `${folder}/`;
  const entries = files
    .filter(({ path }) => path.startsWith(prefix))
    .map(({ path, bytes }) => ({
      path: path.slice(prefix.length),
      kind: "file",
      executable: false,
      bytes,
    }));
  return {
    repository,
    folder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries,
  };
}

async function inventory(root) {
  const files = [];
  const directories = [];
  async function walk(directory) {
    for (const item of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, item.name);
      assert.equal(item.isSymbolicLink(), false);
      if (item.isDirectory()) {
        directories.push(relative(root, path).split(sep).join("/"));
        await walk(path);
      } else {
        assert.equal(item.isFile(), true);
        files.push(relative(root, path).split(sep).join("/"));
      }
    }
  }
  await walk(root);
  return {
    files: files.sort(),
    directories: directories.sort(),
  };
}

async function assertCached(cached, snapshot) {
  const expectedFiles = snapshot.entries.map(({ path }) => path).sort();
  assert.deepEqual(cached.files, expectedFiles);
  assert.deepEqual(await inventory(cached.path), {
    files: expectedFiles,
    directories: [
      ...new Set(
        expectedFiles.flatMap((path) => {
          const parts = path.split("/");
          return parts
            .slice(0, -1)
            .map((_, index) => parts.slice(0, index + 1).join("/"));
        }),
      ),
    ].sort(),
  });
  for (const entry of snapshot.entries) {
    assert.equal(
      (await lstat(join(cached.path, ...entry.path.split("/")))).isFile(),
      true,
    );
    assert.deepEqual(
      await readFile(join(cached.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  }
}

const siblingBytes = Buffer.from("sibling survives every revision\n");
const originalBytes = Buffer.from("reference bytes from the first pin\n");
const restoredBytes = Buffer.from("different reference bytes after the gap\n");
const first = makeSnapshot(
  [
    { path: `${folder}/SKILL.md`, bytes: Buffer.from("first skill\n") },
    { path: `${folder}/references/topic.txt`, bytes: originalBytes },
    { path: "skills/sibling/SKILL.md", bytes: siblingBytes },
  ],
  undefined,
  1700000001,
);
const missing = makeSnapshot(
  [{ path: "skills/sibling/SKILL.md", bytes: siblingBytes }],
  first.commit,
  1700000002,
);
const restored = makeSnapshot(
  [
    { path: `${folder}/SKILL.md`, bytes: Buffer.from("restored skill\n") },
    { path: `${folder}/references/topic.txt`, bytes: restoredBytes },
    { path: "skills/sibling/SKILL.md", bytes: siblingBytes },
  ],
  missing.commit,
  1700000003,
);
const snapshots = new Map(
  [first, missing, restored].map((snapshot) => [snapshot.commit, snapshot]),
);

test("folder pins recover after an absent revision without borrowing cached bytes", async (t) => {
  for (const restoredFirst of [false, true]) {
    await t.test(
      `successful pins remain independent (restored first: ${restoredFirst})`,
      async (t) => {
        const temporary = await mkdtemp(
          join(tmpdir(), "folder-pin-gap-recovery-"),
        );
        const cacheRoot = await realpath(temporary);
        t.after(() => rm(cacheRoot, { recursive: true, force: true }));
        const calls = [];
        const readSnapshot = async (identity) => {
          calls.push(identity.commit);
          const snapshot = snapshots.get(identity.commit);
          if (!snapshot) throw new Error("unexpected fixture pin");
          return snapshot;
        };
        const fetch = (snapshot, reader = readSnapshot) =>
          cacheSkillFolder({
            repository,
            folder,
            commit: snapshot.commit,
            cacheRoot,
            readSnapshot: reader,
          });

        const original = await fetch(first);
        await assertCached(original, first);
        await assert.rejects(
          fetch(missing),
          /Snapshot is incomplete: SKILL\.md is missing/,
        );
        assert.deepEqual(calls, [first.commit, missing.commit]);
        await assertCached(original, first);

        const sibling = {
          ...missing,
          folder: "skills/sibling",
          entries: [
            {
              path: "SKILL.md",
              kind: "file",
              executable: false,
              bytes: siblingBytes,
            },
          ],
        };
        const siblingPin = await cacheSkillFolder({
          repository,
          folder: "skills/sibling",
          commit: missing.commit,
          cacheRoot,
          readSnapshot: async () => sibling,
        });
        await assertCached(siblingPin, sibling);

        const restoredPin = await fetch(restored);
        await assertCached(restoredPin, restored);
        assert.notEqual(original.path, restoredPin.path);
        assert.deepEqual(
          await readFile(join(original.path, "references", "topic.txt")),
          originalBytes,
        );
        assert.deepEqual(
          await readFile(join(restoredPin.path, "references", "topic.txt")),
          restoredBytes,
        );

        const forbiddenReader = async () => {
          assert.fail(
            "cached successful pins must be readable with the fixture reader disconnected",
          );
        };
        const order = restoredFirst ? [restored, first] : [first, restored];
        for (const snapshot of order) {
          const cached = await fetch(snapshot, forbiddenReader);
          assert.deepEqual(cached, snapshot === first ? original : restoredPin);
          await assertCached(cached, snapshot);
        }
        assert.deepEqual(calls, [
          first.commit,
          missing.commit,
          restored.commit,
        ]);
      },
    );
  }
});
