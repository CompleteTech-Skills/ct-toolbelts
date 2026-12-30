import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmod,
  lstat,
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
import { basename, dirname, join, relative, sep } from "node:path";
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
    complete: true,
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: Buffer.from("# Example skill\n"),
      },
      {
        path: "references/guide.md",
        kind: "file",
        executable: false,
        bytes: Buffer.from("Guide bytes\n"),
      },
      {
        path: "scripts/check.mjs",
        kind: "file",
        executable: false,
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

test("a false completeness assertion is trusted, so commit matching remains open", async (t) => {
  const cacheRoot = await sandbox(t);
  const partial = snapshot();
  partial.entries = [partial.entries[0]];
  const first = await request(cacheRoot, async () => partial);
  assert.deepEqual(first.files, ["SKILL.md"]);
  let reads = 0;
  const reused = await request(cacheRoot, async () => {
    reads++;
    return snapshot();
  });
  assert.equal(reads, 0);
  assert.deepEqual(reused, first);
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

test("a reader cannot change the pinned identity through its argument", async (t) => {
  const root = await sandbox(t);
  await assert.rejects(
    request(root, async (identity) => {
      identity.commit = commitB;
      return snapshot(identity.commit);
    }),
    /identity/i,
  );
  assert.deepEqual(await readdir(root), []);

  let retained;
  const result = await request(root, async (identity) => {
    retained = identity;
    return snapshot();
  });
  retained.folder = "skills/other";
  assert.deepEqual(result.identity, {
    repository: repo,
    folder,
    commit: commitA,
  });
});

test("canonicalizes commit hex for requests, snapshots, manifests, and offline hits", async (t) => {
  const root = await sandbox(t);
  for (const commit of [commitA, "ab12".repeat(16)]) {
    const upper = commit.toUpperCase();
    const first = await request(
      root,
      async (identity) => {
        assert.equal(identity.commit, commit);
        return snapshot(upper);
      },
      { commit: upper },
    );
    assert.equal(first.identity.commit, commit);
    const manifest = JSON.parse(
      await readFile(join(dirname(first.path), "manifest.json"), "utf8"),
    );
    assert.equal(manifest.identity.commit, commit);
    const offline = await request(root, async () => assert.fail("cache miss"), {
      commit,
    });
    assert.deepEqual(offline, first);
  }
});

test("resolves the cache root before the reader changes cwd or options", async (t) => {
  const root = await sandbox(t);
  const other = join(root, "other");
  await mkdir(other);
  const original = process.cwd();
  try {
    process.chdir(root);
    const cacheRoot = join(process.cwd(), "cache");
    const options = {
      repository: repo,
      folder,
      commit: commitA,
      cacheRoot: "cache",
      readSnapshot: async () => {
        process.chdir(other);
        options.cacheRoot = "moved";
        return snapshot();
      },
    };
    const result = await cacheSkillFolder(options);
    assert.equal(dirname(dirname(result.path)), cacheRoot);
    assert.deepEqual(await readdir(other), []);
    assert.deepEqual(
      await request(cacheRoot, async () => assert.fail("cache miss")),
      result,
    );
  } finally {
    process.chdir(original);
  }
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

test("requires a complete reader attestation and explicit file modes", async (t) => {
  const root = await sandbox(t);
  for (const complete of [undefined, false, "true"]) {
    const partial = {
      ...snapshot(),
      complete,
      entries: [snapshot().entries[0]],
    };
    await assert.rejects(request(root, async () => partial), /completeness/i);
    assert.deepEqual(await readdir(root), []);
  }
  const missingMode = snapshot();
  delete missingMode.entries[1].executable;
  await assert.rejects(request(root, async () => missingMode), /executable/i);
  assert.deepEqual(await readdir(root), []);
  const complete = await request(root, async () => snapshot());
  assert.equal(complete.files.length, 3);
  assert.deepEqual(
    await request(root, async () => assert.fail("miss")),
    complete,
  );
});

test("refreshes entries published before the completeness contract", async (t) => {
  const root = await sandbox(t);
  const old = await request(root, async () => snapshot());
  const entry = dirname(old.path);
  const manifestPath = join(entry, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  delete manifest.complete;
  const raw = JSON.stringify(manifest);
  await writeFile(manifestPath, raw);
  const publication = join(entry, "publication");
  const parts = (await readFile(publication, "utf8")).split(" ");
  parts[2] = createHash("sha256").update(raw).digest("hex");
  await writeFile(publication, parts.join(" "));
  await assert.rejects(
    request(root, async () => {
      throw new Error("offline");
    }),
    /completeness attestation.*offline/i,
  );
  const refreshed = await request(root, async () => snapshot());
  assert.notEqual(refreshed.path, old.path);
  assert.deepEqual(
    await request(root, async () => assert.fail("miss")),
    refreshed,
  );
});

test("does not publish a failed read or a snapshot missing file bytes", async (t) => {
  const root = await sandbox(t);
  await assert.rejects(
    request(root, async () => {
      throw new Error("incomplete folder enumeration");
    }),
    /incomplete folder enumeration/,
  );
  const partial = snapshot();
  delete partial.entries[1].bytes;
  await assert.rejects(
    request(root, async () => partial),
    /file bytes/i,
  );
  assert.deepEqual(await readdir(root), []);
});

async function publicationKey(root) {
  const keys = (await readdir(root)).filter((name) =>
    /^[a-f0-9]{64}$/.test(name),
  );
  assert.equal(keys.length, 1);
  return keys[0];
}

test("preserves an empty destination created after the initial miss", async (t) => {
  const root = await sandbox(t);
  await request(join(root, "seed"), async () => snapshot());
  const key = await publicationKey(join(root, "seed"));
  const cacheRoot = join(root, "cache");
  const occupied = join(cacheRoot, key);
  await assert.rejects(
    request(cacheRoot, async () => {
      await mkdir(occupied, { recursive: true });
      return snapshot();
    }),
    { code: "ENOENT" },
  );
  assert.deepEqual(await readdir(cacheRoot), [key]);
  assert.deepEqual(await readdir(occupied), []);
});

test("concurrent fills reuse the published winner and clean up staging", async (t) => {
  const root = await sandbox(t);
  let readers = 0;
  const ready = Promise.withResolvers();
  const read = async () => {
    if (++readers === 2) ready.resolve();
    await ready.promise;
    return snapshot();
  };
  const [first, second] = await Promise.all([
    request(root, read),
    request(root, read),
  ]);
  assert.deepEqual(first, second);
  const key = await publicationKey(root);
  assert.deepEqual((await readdir(root)).sort(), [
    basename(dirname(first.path)),
    key,
  ]);
  assert.ok((await lstat(join(root, key))).isFile());
  assert.deepEqual(await request(root, async () => assert.fail("miss")), first);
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
  const file = (path) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(path),
  });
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
    executable: false,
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

for (const part of ["entry", "manifest", "payload"]) {
  test(`rejects a linked cache ${part} during offline reuse`, async (t) => {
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
    if (part === "manifest") {
      try {
        await symlink(outside, target, "file");
      } catch (error) {
        if (
          process.platform === "win32" &&
          ["EPERM", "EACCES"].includes(error.code)
        )
          return t.skip("Windows file symlink privilege unavailable");
        throw error;
      }
    } else {
      await symlink(
        outside,
        target,
        process.platform === "win32" ? "junction" : "dir",
      );
    }
    await assert.rejects(
      request(cacheRoot, async () => {
        throw new Error("reader unavailable");
      }),
      /link|unsupported/i,
      part,
    );
  });
}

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

test("does not claim an unrelated directory or file as a damaged cache", async (t) => {
  const root = await sandbox(t);
  await request(join(root, "seed"), async () => snapshot());
  const key = await publicationKey(join(root, "seed"));
  for (const kind of ["file", "directory"]) {
    const cache = join(root, kind);
    await mkdir(cache);
    const destination = join(cache, key);
    if (kind === "directory") await mkdir(destination);
    const unrelated =
      kind === "file" ? destination : join(destination, "notes");
    await writeFile(unrelated, "keep");
    let reads = 0;
    await assert.rejects(
      request(cache, async () => {
        reads++;
        return snapshot();
      }),
      /ENOENT|unrecognized/i,
    );
    assert.equal(reads, 0);
    assert.equal(await readFile(unrelated, "utf8"), "keep");
    assert.deepEqual(await readdir(cache), [key]);
  }
});

const offline = async () => {
  throw new Error("reader unavailable");
};

for (const [name, damage] of [
  [
    "empty publication record",
    (path) => writeFile(join(dirname(path), "publication"), ""),
  ],
  ["missing manifest", (path) => rm(join(dirname(path), "manifest.json"))],
  [
    "empty manifest",
    (path) => writeFile(join(dirname(path), "manifest.json"), ""),
  ],
  [
    "malformed manifest",
    (path) => writeFile(join(dirname(path), "manifest.json"), "{"),
  ],
  ["short file", (path) => writeFile(join(path, "SKILL.md"), "#")],
  ["missing file", (path) => rm(join(path, "references/guide.md"))],
  ["extra file", (path) => writeFile(join(path, "scripts/extra"), "extra")],
  [
    "shortened manifest and folder",
    async (path) => {
      const manifestPath = join(dirname(path), "manifest.json");
      const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
      await rm(join(path, manifest.files.pop().path));
      await writeFile(manifestPath, JSON.stringify(manifest));
    },
  ],
]) {
  test(`explains damage offline and refetches online: ${name}`, async (t) => {
    const root = await sandbox(t);
    const original = await request(root, async () => snapshot());
    await damage(original.path);
    await assert.rejects(
      request(root, offline),
      /stored copy is damaged.*reader unavailable/i,
    );
    let reads = 0;
    const repaired = await request(root, async () => {
      reads++;
      return snapshot();
    });
    assert.equal(reads, 1);
    assert.notEqual(original.path, repaired.path);
    assert.deepEqual(repaired.files, original.files);
    assert.equal(
      await readFile(join(repaired.path, "SKILL.md"), "utf8"),
      "# Example skill\n",
    );
    assert.deepEqual(await request(root, offline), repaired);
  });
}

test("uses the highest numeric publication despite damaged or missing older records", async (t) => {
  const root = await sandbox(t);
  const read = async () => snapshot();
  let latest = await request(root, read);
  const key = await publicationKey(root);
  for (let i = 1; i <= 10; i++) {
    await writeFile(join(latest.path, "SKILL.md"), "short");
    latest = await request(root, read);
  }
  await writeFile(join(root, key), "");
  await rm(join(root, `${key}.1`));
  await writeFile(join(root, `${key}.9`), "truncated");
  assert.deepEqual(await request(root, offline), latest);
  await rm(join(root, key));
  assert.deepEqual(await request(root, offline), latest);
  await writeFile(join(root, `${key}.10`), "");
  const repaired = await request(root, read);
  assert.notEqual(repaired.path, latest.path);
  assert.deepEqual(await request(root, offline), repaired);
  assert.ok((await lstat(join(root, `${key}.11`))).isFile());
  assert.ok(!(await readdir(root)).includes(key));
});

test("refreshes a matching legacy directory without trusting or replacing it", async (t) => {
  const root = await sandbox(t);
  const seed = join(root, "seed");
  const first = await request(seed, async () => snapshot());
  const legacy = join(root, await publicationKey(seed));
  await mkdir(legacy);
  await rename(first.path, join(legacy, "payload"));
  const manifest = JSON.parse(
    await readFile(join(dirname(first.path), "manifest.json"), "utf8"),
  );
  for (const file of manifest.files) delete file.executable;
  const path = join(legacy, "manifest.json");
  const unrelated = JSON.stringify({
    ...manifest,
    identity: { ...manifest.identity, commit: commitB },
  });
  await writeFile(path, unrelated);
  await assert.rejects(
    request(root, async () => snapshot()),
    /manifest identity/i,
  );
  assert.equal(await readFile(path, "utf8"), unrelated);
  await writeFile(path, JSON.stringify(manifest));
  await assert.rejects(request(root, offline), /legacy.*reader unavailable/i);
  const refreshed = await request(root, async () => snapshot());
  assert.notEqual(dirname(refreshed.path), legacy);
  assert.equal(await readFile(path, "utf8"), JSON.stringify(manifest));
  await rm(path);
  assert.deepEqual(await request(root, offline), refreshed);
});

test("sync failures before publication abort; after publication they preserve the winner", async (t) => {
  const root = await sandbox(t);
  const fs = process.getBuiltinModule("node:fs/promises");
  const open = fs.open;
  let failAt;
  const mock = t.mock.method(fs, "open", async (path, flags) => {
    const handle = await open(path, flags);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (
        basename(path) === failAt ||
        (path === root &&
          failAt === "published" &&
          (await readdir(root)).some((name) => /^[a-f0-9]{64}$/.test(name)))
      ) {
        throw Object.assign(new Error("sync failure"), { code: "EIO" });
      }
      await sync();
    };
    return handle;
  });
  // Only this isolated module instance captures the synthetic failure.
  const { cacheSkillFolder: fill } =
    await import("../packages/core/src/skill-folder-cache.ts?sync-failure");
  mock.mock.restore();
  const run = () =>
    fill({
      cacheRoot: root,
      repository: repo,
      folder,
      commit: commitA,
      readSnapshot: async () => snapshot(),
    });
  const targets = ["SKILL.md", "manifest.json", "publication"];
  if (process.platform !== "win32") targets.push("scripts", "payload");
  for (failAt of targets) {
    await assert.rejects(run(), /sync failure/);
    assert.deepEqual(await readdir(root), []);
  }
  if (process.platform !== "win32") {
    failAt = "published";
    await assert.rejects(run(), /sync failure/);
    assert.equal((await request(root, offline)).files.length, 3);
  }
});

test("an interruption immediately before publication leaves no reservation to recover", async (t) => {
  const root = await sandbox(t);
  const original = await request(root, async () => snapshot());
  // Recreate the on-disk state after the generation was synced but before link().
  await rm(join(root, await publicationKey(root)));
  await assert.rejects(request(root, offline), /reader unavailable/);
  const result = await request(root, async () => snapshot());
  assert.notEqual(original.path, result.path);
  assert.deepEqual(await request(root, offline), result);
  assert.ok((await lstat(original.path)).isDirectory());
});

test("a partial fill is invisible, and a late writer cannot displace a complete winner", async (t) => {
  const root = await sandbox(t);
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const slow = request(root, async () => snapshot(), {
    writeFile: async (path, bytes) => {
      await writeFile(path, bytes);
      paused.resolve();
      await resume.promise;
    },
  });
  await paused.promise;
  try {
    assert.ok(
      (await readdir(root)).every((name) => name.startsWith(".entry-")),
    );
    await assert.rejects(request(root, offline), /reader unavailable/);
    const winner = await request(root, async () => snapshot());
    resume.resolve();
    assert.deepEqual(await slow, winner);
    assert.deepEqual(await request(root, offline), winner);
  } finally {
    resume.resolve();
  }
});

test("concurrent repairs converge without moving a generation out from under a reader", async (t) => {
  const root = await sandbox(t);
  const first = await request(root, async () => snapshot());
  await writeFile(join(first.path, "SKILL.md"), "short");
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let count = 0;
  const wait = async () => {
    if (++count === 2) ready.resolve();
    await resume.promise;
  };
  const staleWriter = request(root, async () => {
    await wait();
    return snapshot();
  });
  const staleReader = request(root, async () => {
    await wait();
    return offline();
  });
  await ready.promise;
  const winner = await request(root, async () => snapshot());
  resume.resolve();
  assert.deepEqual(await staleWriter, winner);
  assert.deepEqual(await staleReader, winner);
  assert.equal(await readFile(join(first.path, "SKILL.md"), "utf8"), "short");
  assert.deepEqual(await request(root, offline), winner);
});

test("a late repair skips a vacated slot below a newer publication", async (t) => {
  const root = await sandbox(t);
  const read = async () => snapshot();
  const first = await request(root, read);
  const key = await publicationKey(root);
  await writeFile(join(first.path, "SKILL.md"), "short");
  let winner;
  const late = await request(root, async () => {
    const intermediate = await request(root, read);
    await writeFile(join(intermediate.path, "SKILL.md"), "short");
    winner = await request(root, read);
    await rm(join(root, `${key}.1`));
    return snapshot();
  });
  assert.deepEqual(late, winner);
  assert.deepEqual(await request(root, offline), winner);
  assert.ok(!(await readdir(root)).includes(`${key}.1`));
});

test("a successful link into a concurrently vacated slot still returns the newest winner", async (t) => {
  const root = await sandbox(t);
  const read = async () => snapshot();
  const first = await request(root, read);
  await writeFile(join(first.path, "SKILL.md"), "short");
  const fs = process.getBuiltinModule("node:fs/promises");
  const link = fs.link;
  let winner;
  const expectedSlot = join(root, `${await publicationKey(root)}.1`);
  const mock = t.mock.method(fs, "link", async (from, slot) => {
    assert.equal(slot, expectedSlot);
    const intermediate = await request(root, read);
    await writeFile(join(intermediate.path, "SKILL.md"), "short");
    winner = await request(root, read);
    await rm(slot);
    return link(from, slot);
  });
  const { cacheSkillFolder: fill } =
    await import("../packages/core/src/skill-folder-cache.ts?link-race");
  mock.mock.restore();
  const late = await fill({
    repository: repo,
    folder,
    commit: commitA,
    cacheRoot: root,
    readSnapshot: read,
  });
  assert.deepEqual(late, winner);
  assert.deepEqual(await request(root, offline), winner);
});

test("preserves ordinary Git executability without running any files", async (t) => {
  const root = await sandbox(t);
  const read = async () => {
    const data = snapshot();
    data.entries[2].executable = true;
    return data;
  };
  const result = await request(root, read);
  const manifest = JSON.parse(
    await readFile(join(dirname(result.path), "manifest.json"), "utf8"),
  );
  assert.deepEqual(
    manifest.files.map((f) => f.executable),
    [false, false, true],
  );
  assert.deepEqual(await request(root, offline), result);
  if (process.platform !== "win32") {
    const script = join(result.path, "scripts/check.mjs");
    assert.equal((await lstat(script)).mode & 0o7777, 0o755);
    assert.equal(
      (await lstat(join(result.path, "SKILL.md"))).mode & 0o7777,
      0o644,
    );
    await chmod(script, 0o644);
    await assert.rejects(request(root, offline), /mode does not match/);
    const repaired = await request(root, read);
    assert.equal(
      (await lstat(join(repaired.path, "scripts/check.mjs"))).mode & 0o7777,
      0o755,
    );
  }
});

test("normalizes GitHub spelling and case but never folds Git paths", async (t) => {
  const root = await sandbox(t);
  const first = await request(
    root,
    async (identity) => {
      assert.deepEqual(identity, { repository: repo, folder, commit: commitA });
      return { ...snapshot(), repository: `github.com/${repo}` };
    },
    {
      repository: `GITHUB.COM/${repo.toUpperCase()}`,
      commit: commitA.toUpperCase(),
    },
  );
  assert.deepEqual(await request(root, offline), first);
  await assert.rejects(
    request(root, offline, { folder: folder.toUpperCase() }),
    /reader unavailable/,
  );
  for (const repository of [
    "other.host/owner/name",
    "../name",
    "owner/..",
    "https://github.com/owner/name",
  ]) {
    await assert.rejects(
      request(root, offline, { repository }),
      /repository identity/,
    );
  }
});
