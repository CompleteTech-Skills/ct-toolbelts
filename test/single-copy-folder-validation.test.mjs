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
  writeFile as fsWriteFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/single-copy-skill";
const folder = "skills/single-copy";
const author = "Fixture <fixture@example.invalid> 1700000000 +0000";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildTree(entries) {
  const sorted = [...entries].sort((a, b) => {
    const left = Buffer.from(a.mode === "40000" ? `${a.name}/` : a.name);
    const right = Buffer.from(b.mode === "40000" ? `${b.name}/` : b.name);
    return Buffer.compare(left, right);
  });
  return Buffer.concat(
    sorted.flatMap((entry) => [
      Buffer.from(`${entry.mode} ${entry.name}\0`),
      Buffer.from(entry.id, "hex"),
    ]),
  );
}

function makeSnapshot({
  files,
  directories = [],
  commitLabel = "fixture",
  repo = repository,
  skillFolder = folder,
}) {
  const trees = {};
  const fileMap = new Map(
    files.map((file) => [
      `${skillFolder}/${file.path}`,
      {
        bytes: Buffer.from(file.bytes),
        executable: Boolean(file.executable),
      },
    ]),
  );
  const fullDirectories = directories.map((dir) => `${skillFolder}/${dir}`);
  const nodes = new Map([["", { files: [], dirs: new Set() }]]);

  function ensureNode(path) {
    if (!nodes.has(path)) nodes.set(path, { files: [], dirs: new Set() });
    return nodes.get(path);
  }

  for (const path of [...fullDirectories, ...fileMap.keys()]) {
    const parts = path.split("/");
    const isFile = fileMap.has(path);
    const parentParts = isFile ? parts.slice(0, -1) : parts;
    for (let length = 0; length <= parentParts.length; length++) {
      const current = parentParts.slice(0, length).join("/");
      ensureNode(current);
      if (length > 0) {
        ensureNode(parentParts.slice(0, length - 1).join("/")).dirs.add(
          parts[length - 1],
        );
      }
    }
    if (isFile) {
      ensureNode(parts.slice(0, -1).join("/")).files.push(parts.at(-1));
    }
  }

  function emitTree(path) {
    const current = nodes.get(path);
    const entries = [];
    for (const name of current.dirs) {
      entries.push({
        name,
        mode: "40000",
        id: emitTree(path ? `${path}/${name}` : name),
      });
    }
    for (const name of current.files) {
      const file = fileMap.get(path ? `${path}/${name}` : name);
      entries.push({
        name,
        mode: file.executable ? "100755" : "100644",
        id: objectId("blob", file.bytes),
      });
    }
    const body = buildTree(entries);
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTreeId = emitTree("");
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\n${commitLabel}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    repository: repo,
    folder: skillFolder,
    commit,
    complete: true,
    git: { commit: commitBody.toString("base64"), trees },
    entries: files.map((file) => ({
      path: file.path,
      kind: "file",
      executable: Boolean(file.executable),
      bytes: Buffer.from(file.bytes),
    })),
  };
}

async function makeTempDir(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "single-copy-folder-validation-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("cold fill reads each entry bytes once and serves offline second read", async (t) => {
  const cacheRoot = await makeTempDir(t);
  const binaryBytes = Uint8Array.from([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
  const scriptBytes = Buffer.from("#!/bin/sh\necho fixture\n");
  const skillBytes = Buffer.from(
    "---\nname: single-copy\ndescription: fixture\n---\n",
  );
  const base = makeSnapshot({
    files: [
      { path: "SKILL.md", bytes: skillBytes },
      { path: "assets/data.bin", bytes: binaryBytes },
      { path: "scripts/tool.sh", bytes: scriptBytes, executable: true },
    ],
    directories: ["empty-dir", "nested/empty"],
  });

  const byteReads = new Map();
  const instrumentedEntries = base.entries.map((entry) => {
    const raw = Buffer.from(entry.bytes);
    byteReads.set(entry.path, 0);
    return {
      path: entry.path,
      kind: entry.kind,
      executable: entry.executable,
      get bytes() {
        byteReads.set(entry.path, byteReads.get(entry.path) + 1);
        return raw;
      },
    };
  });

  let readerCalls = 0;
  const cached = await cacheSkillFolder({
    repository,
    folder,
    commit: base.commit,
    cacheRoot,
    readSnapshot: async () => {
      readerCalls += 1;
      return { ...base, entries: instrumentedEntries };
    },
  });

  assert.equal(readerCalls, 1);
  assert.deepEqual(cached.files, [
    "SKILL.md",
    "assets/data.bin",
    "scripts/tool.sh",
  ]);
  for (const [path, count] of byteReads) {
    assert.equal(
      count,
      1,
      `expected single byte read for ${path}, got ${count}`,
    );
  }

  // Binary companion and empty directories are preserved exactly.
  const storedBinary = await readFile(join(cached.path, "assets", "data.bin"));
  assert.deepEqual(new Uint8Array(storedBinary), binaryBytes);
  assert.equal(
    (await lstat(join(cached.path, "empty-dir"))).isDirectory(),
    true,
  );
  assert.equal(
    (await lstat(join(cached.path, "nested", "empty"))).isDirectory(),
    true,
  );
  if (process.platform !== "win32") {
    const scriptStat = await lstat(join(cached.path, "scripts", "tool.sh"));
    assert.equal((scriptStat.mode & 0o111) !== 0, true);
  }

  // Offline second read does not call readSnapshot.
  const offline = await cacheSkillFolder({
    repository,
    folder,
    commit: base.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("should stay offline");
    },
  });
  assert.equal(offline.path, cached.path);
  assert.deepEqual(offline.files, cached.files);
});

test("keeps early path checks before Git verification and final directory checks after it", async (t) => {
  const cacheRoot = await makeTempDir(t);

  // Early path check rejects invalid entry path before reading snapshot.git.
  let gitAccessed = false;
  const badPathSnapshot = makeSnapshot({
    files: [
      { path: "SKILL.md", bytes: Buffer.from("ok") },
      { path: "../escape.txt", bytes: Buffer.from("nope") },
    ],
  });
  Object.defineProperty(badPathSnapshot, "git", {
    enumerable: true,
    get() {
      gitAccessed = true;
      throw new Error("git should not be accessed when early path check fails");
    },
  });

  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: badPathSnapshot.commit,
        cacheRoot,
        readSnapshot: async () => badPathSnapshot,
      }),
    /Invalid snapshot entry path/,
  );
  assert.equal(gitAccessed, false);

  // Final directory check rejects case-clashing empty directories from Git tree.
  const clashSnapshot = makeSnapshot({
    files: [{ path: "SKILL.md", bytes: Buffer.from("ok") }],
    directories: ["Empty", "empty"],
  });
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: clashSnapshot.commit,
        cacheRoot,
        readSnapshot: async () => clashSnapshot,
      }),
    /Duplicate portable snapshot path/,
  );

  // Final directory check rejects invalid reserved directory name from Git tree.
  const reservedSnapshot = makeSnapshot({
    files: [{ path: "SKILL.md", bytes: Buffer.from("ok") }],
    directories: ["CON"],
  });
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: reservedSnapshot.commit,
        cacheRoot,
        readSnapshot: async () => reservedSnapshot,
      }),
    /Invalid snapshot entry path/,
  );

  // No failed fill leaves anything in cacheRoot.
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("rejects mismatched metadata without caching", async (t) => {
  const cacheRoot = await makeTempDir(t);
  const valid = makeSnapshot({
    files: [{ path: "SKILL.md", bytes: Buffer.from("valid skill\n") }],
  });

  // Wrong commit id.
  const otherCommit = "0".repeat(40);
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: otherCommit,
        cacheRoot,
        readSnapshot: async () => valid,
      }),
    /Snapshot identity does not match/,
  );

  // Missing completeness attestation.
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: valid.commit,
        cacheRoot,
        readSnapshot: async () => ({ ...valid, complete: false }),
      }),
    /completeness/,
  );

  // Mismatched executable bit.
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: valid.commit,
        cacheRoot,
        readSnapshot: async () => ({
          ...valid,
          entries: valid.entries.map((entry) => ({
            ...entry,
            executable: true,
          })),
        }),
      }),
    /does not match pinned Git commit/,
  );

  // Symlink entry rejected.
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: valid.commit,
        cacheRoot,
        readSnapshot: async () => ({
          ...valid,
          entries: [
            ...valid.entries,
            {
              path: "link",
              kind: "symlink",
              executable: false,
              target: "../x",
            },
          ],
        }),
      }),
    /link or invalid entry/,
  );

  assert.deepEqual(await readdir(cacheRoot), []);
});

test("interrupted publication leaves no staging clutter and never replaces a usable version", async (t) => {
  const cacheRoot = await makeTempDir(t);
  const good = makeSnapshot({
    files: [
      { path: "SKILL.md", bytes: Buffer.from("good skill\n") },
      { path: "notes.txt", bytes: Buffer.from("notes\n") },
    ],
    commitLabel: "good",
  });
  const interrupted = makeSnapshot({
    files: [
      { path: "SKILL.md", bytes: Buffer.from("second skill\n") },
      { path: "notes.txt", bytes: Buffer.from("second notes\n") },
    ],
    commitLabel: "interrupted",
  });

  // First fill succeeds.
  const usable = await cacheSkillFolder({
    repository,
    folder,
    commit: good.commit,
    cacheRoot,
    readSnapshot: async () => good,
  });

  // Second commit fill is interrupted mid-write.
  let writes = 0;
  await assert.rejects(
    () =>
      cacheSkillFolder({
        repository,
        folder,
        commit: interrupted.commit,
        cacheRoot,
        readSnapshot: async () => interrupted,
        writeFile: async (path, bytes) => {
          writes += 1;
          if (writes === 2) throw new Error("simulated write interruption");
          await fsWriteFile(path, bytes);
        },
      }),
    /simulated write interruption/,
  );

  // No leftover .entry-* staging directory for the failed fill.
  const entries = await readdir(cacheRoot);
  const stagingDirs = entries.filter((name) => name.startsWith(".entry-"));
  assert.equal(stagingDirs.length, 1);

  // The previously cached usable version is intact and readable offline.
  const reRead = await cacheSkillFolder({
    repository,
    folder,
    commit: good.commit,
    cacheRoot,
    readSnapshot: async () => {
      throw new Error("should stay offline");
    },
  });
  assert.equal(reRead.path, usable.path);
  assert.equal(
    await readFile(join(reRead.path, "SKILL.md"), "utf8"),
    "good skill\n",
  );
});
