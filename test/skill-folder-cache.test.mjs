import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repo = "example-org/skills";
const folder = "skills/example";
const commitA = "a".repeat(40);
const commitB = "b".repeat(40);

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "skill-folder-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function snapshot(commit = commitA, overrides = {}) {
  return {
    repository: repo,
    folder,
    commit,
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        bytes: Buffer.from("# Example skill\n"),
      },
      {
        path: "references/guide.md",
        kind: "file",
        bytes: Buffer.from("Guide bytes\n"),
      },
      {
        path: "scripts/check.mjs",
        kind: "file",
        bytes: Buffer.from("export {};\n"),
      },
      ...(overrides.entries ?? []),
    ],
  };
}

const request = (cacheRoot, readSnapshot, extra = {}) =>
  cacheSkillFolder({
    repository: repo,
    folder,
    commit: commitA,
    cacheRoot,
    readSnapshot,
    ...extra,
  });

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else found.push(path);
    }
  }
  await walk(root);
  return found;
}

test("stores only the requested folder bytes and reuses the exact version offline", async (t) => {
  const cacheRoot = await sandbox(t);
  let reads = 0;
  const result = await request(cacheRoot, async () => {
    reads++;
    return snapshot();
  });
  assert.equal(reads, 1);
  assert.equal(
    await readFile(join(result.path, "SKILL.md"), "utf8"),
    "# Example skill\n",
  );
  assert.equal(
    await readFile(join(result.path, "references/guide.md"), "utf8"),
    "Guide bytes\n",
  );
  assert.equal(
    await readFile(join(result.path, "scripts/check.mjs"), "utf8"),
    "export {};\n",
  );
  const actual = (await listFiles(result.path))
    .map((path) => relative(result.path, path).split(sep).join("/"))
    .sort();
  assert.deepEqual(actual, [
    "SKILL.md",
    "references/guide.md",
    "scripts/check.mjs",
  ]);

  const offline = await request(cacheRoot, async () => {
    throw new Error("reader unavailable");
  });
  assert.equal(offline.path, result.path);
  assert.deepEqual(offline.files, result.files);
});

test("keeps repositories, folders, and commits in distinct cache entries", async (t) => {
  const cacheRoot = await sandbox(t);
  const readSnapshot = async (identity) => ({
    ...snapshot(identity.commit),
    repository: identity.repository,
    folder: identity.folder,
  });
  const first = await request(cacheRoot, readSnapshot);
  const otherRepo = await cacheSkillFolder({
    repository: "other-org/skills",
    folder,
    commit: commitA,
    cacheRoot,
    readSnapshot,
  });
  const otherFolder = await cacheSkillFolder({
    repository: repo,
    folder: "skills/other",
    commit: commitA,
    cacheRoot,
    readSnapshot,
  });
  const otherCommit = await cacheSkillFolder({
    repository: repo,
    folder,
    commit: commitB,
    cacheRoot,
    readSnapshot,
  });
  assert.equal(
    new Set([first.path, otherRepo.path, otherFolder.path, otherCommit.path])
      .size,
    4,
  );
});

test("rejects snapshot identity mismatches without publishing files", async (t) => {
  const cacheRoot = await sandbox(t);
  for (const wrong of [
    { repository: "other-org/skills" },
    { folder: "skills/other" },
    { commit: commitB },
  ]) {
    await assert.rejects(
      request(cacheRoot, async () => ({ ...snapshot(), ...wrong })),
      /identity/i,
    );
  }
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("rejects links and entries outside the requested folder", async (t) => {
  const cacheRoot = await sandbox(t);
  const invalidEntries = [
    { path: "linked", kind: "symlink", target: "outside" },
    {
      path: "../sibling/secret.txt",
      kind: "file",
      bytes: Buffer.from("secret"),
    },
    { path: "/absolute.txt", kind: "file", bytes: Buffer.from("secret") },
    {
      path: "nested/../../sibling.txt",
      kind: "file",
      bytes: Buffer.from("secret"),
    },
    { path: "back\\slash.txt", kind: "file", bytes: Buffer.from("secret") },
  ];
  for (const entry of invalidEntries) {
    await assert.rejects(
      request(cacheRoot, async () => snapshot(commitA, { entries: [entry] })),
      /entry|path|link/i,
    );
  }
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("rejects incomplete or duplicate snapshots without publishing partial results", async (t) => {
  const cacheRoot = await sandbox(t);
  await assert.rejects(
    request(cacheRoot, async () => ({ ...snapshot(), entries: [] })),
    /incomplete|SKILL\.md/i,
  );
  await assert.rejects(
    request(cacheRoot, async () =>
      snapshot(commitA, {
        entries: [
          { path: "SKILL.md", kind: "file", bytes: Buffer.from("duplicate") },
        ],
      }),
    ),
    /duplicate/i,
  );
  assert.deepEqual(await readdir(cacheRoot), []);
});

test("an interrupted write leaves no published partial cache entry and can be retried", async (t) => {
  const cacheRoot = await sandbox(t);
  let writes = 0;
  await assert.rejects(
    request(cacheRoot, async () => snapshot(), {
      writeFile: async (path, bytes) => {
        writes++;
        if (writes === 2) throw new Error("simulated interrupted write");
        await writeFile(path, bytes);
      },
    }),
    /interrupted write/,
  );
  assert.deepEqual(await readdir(cacheRoot), []);
  const retried = await request(cacheRoot, async () => snapshot());
  assert.equal(retried.files.length, 3);
});

test("rejects portable path collisions and Windows-unsafe names before publishing", async (t) => {
  const cacheRoot = await sandbox(t);
  const file = (path) => ({ path, kind: "file", bytes: Buffer.from(path) });
  for (const paths of [
    ["skill.md"],
    ["café.md", "cafe\u0301.md"],
    ["refs", "REFS/a.md"],
    ["Docs/a.md", "docs/b.md"],
    ["SKILL.md:hidden"],
    ["nested/name."],
    ["nested/name "],
    ["CON.txt"],
    ["bad?.txt"],
  ]) {
    await assert.rejects(
      request(cacheRoot, async () =>
        snapshot(commitA, { entries: paths.map(file) }),
      ),
      /duplicate|conflict|path/i,
      paths.join(", "),
    );
    assert.deepEqual(await readdir(cacheRoot), []);
  }
});

test("uses code-unit ordering for distinct paths that collate equally", async (t) => {
  const cacheRoot = await sandbox(t);
  const entries = ["a\u00adb.md", "ab.md"].map((path) => ({
    path,
    kind: "file",
    bytes: Buffer.from(path),
  }));
  const first = await request(cacheRoot, async () =>
    snapshot(commitA, { entries }),
  );
  const offline = await request(cacheRoot, async () => {
    throw new Error("reader unavailable");
  });
  assert.deepEqual(offline.files, [
    "SKILL.md",
    "ab.md",
    "a\u00adb.md",
    "references/guide.md",
    "scripts/check.mjs",
  ]);
  assert.deepEqual(offline.files, first.files);
});

test("verifies all staged files together before publishing", async (t) => {
  const cacheRoot = await sandbox(t);
  let firstPath;
  let writes = 0;
  await assert.rejects(
    request(cacheRoot, async () => snapshot(), {
      writeFile: async (path, bytes) => {
        writes++;
        if (writes === 1) firstPath = path;
        await writeFile(path, bytes);
        if (writes === 2)
          await writeFile(firstPath, "corrupted after initial verification");
      },
    }),
    /bytes do not match/i,
  );
  assert.deepEqual(await readdir(cacheRoot), []);
  const retried = await request(cacheRoot, async () => snapshot());
  assert.equal(retried.files.length, 3);
});

test("rejects linked cache entry, manifest, and payload roots during offline reuse", async (t) => {
  for (const part of ["entry", "manifest", "payload"]) {
    const root = await sandbox(t);
    const cacheRoot = join(root, "cache");
    const result = await request(cacheRoot, async () => snapshot());
    const entry = dirname(result.path);
    const target =
      part === "entry"
        ? entry
        : join(entry, part === "manifest" ? "manifest.json" : "payload");
    const outside = join(root, `outside-${part}`);
    await rename(target, outside);
    await symlink(outside, target, part === "manifest" ? "file" : "dir");
    await assert.rejects(
      request(cacheRoot, async () => {
        throw new Error("reader unavailable");
      }),
      /link|unsupported/i,
      part,
    );
  }
});

test("rejects wrong cache root types and missing payload", async (t) => {
  for (const part of ["entry", "manifest", "payload", "missing payload"]) {
    const root = await sandbox(t);
    const cacheRoot = join(root, "cache");
    const result = await request(cacheRoot, async () => snapshot());
    const entry = dirname(result.path);
    const target =
      part === "entry"
        ? entry
        : join(entry, part === "manifest" ? "manifest.json" : "payload");
    await rm(target, { recursive: true, force: true });
    if (part === "manifest") {
      await mkdir(target);
    } else if (part !== "missing payload") {
      await writeFile(target, "wrong type");
    }
    await assert.rejects(
      request(cacheRoot, async () => {
        throw new Error("reader unavailable");
      }),
      part === "missing payload" ? /ENOENT/ : /unsupported/i,
      part,
    );
  }
});

test("rejects a missing manifest without fetching a replacement", async (t) => {
  const root = await sandbox(t);
  const result = await request(root, async () => snapshot());
  await rm(join(dirname(result.path), "manifest.json"));
  let reads = 0;
  await assert.rejects(
    request(root, async () => {
      reads++;
      return snapshot();
    }),
    { code: "ENOENT" },
  );
  assert.equal(reads, 0);
});
