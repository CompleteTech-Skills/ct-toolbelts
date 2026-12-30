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
import { pathToFileURL } from "node:url";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repo = "example-org/skills";
const folder = "skills/example";
const commitA = fixture().commit;
const commitB = fixture("sha1", "second").commit;
const commit256 = fixture("sha256").commit;

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), "skill-folder-cache-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

// Build raw Git objects independently of the cache. Only metadata for the
// requested path and its descendants is needed, even with sibling folders.
function fixture(
  algorithm = "sha1",
  message = "first",
  {
    extra = [],
    scriptMode = "100755",
    emptyNames = [],
    rootFolder = false,
  } = {},
) {
  const trees = {};
  function object(type, body) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }
  function tree(...items) {
    const body = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }
  const file = (path, contents, executable = false) => ({
    path,
    kind: "file",
    executable,
    bytes: Buffer.from(contents),
  });
  const skill = file("SKILL.md", "# Example skill\n");
  const guide = file("references/guide.md", "Guide bytes\n");
  const script = file("scripts/check.mjs", "export {};\n", true);
  const refs = tree(["100644", "guide.md", object("blob", guide.bytes)]);
  const scripts = tree([scriptMode, "check.mjs", object("blob", script.bytes)]);
  const empty = tree();
  const example = tree(
    ["100644", "SKILL.md", object("blob", skill.bytes)],
    ...emptyNames.map((name) => ["40000", name, empty]),
    ...extra.map(({ path, bytes }) => ["100644", path, object("blob", bytes)]),
    ["40000", "references", refs],
    ["40000", "scripts", scripts],
  );
  const skills = tree(
    ["40000", "example", example],
    ["40000", "other", example],
    ["40000", "sibling", refs],
  );
  const root = rootFolder ? example : tree(["40000", "skills", skills]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const body = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  return {
    repository: repo,
    folder: rootFolder ? "." : folder,
    commit: object("commit", body),
    complete: true,
    git: { commit: body.toString("base64"), trees },
    entries: [skill, guide, script, ...extra],
  };
}

function snapshot(commit = commitA, overrides = {}) {
  const data = fixture(
    commit.length === 64 ? "sha256" : "sha1",
    commit.toLowerCase() === commitB ? "second" : "first",
  );
  data.commit = commit;
  data.entries.push(...(overrides.entries ?? []));
  return data;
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

test("preserves empty Git trees and verifies them on offline reuse", async (t) => {
  for (const algorithm of ["sha1", "sha256"]) {
    const root = await sandbox(t);
    const data = fixture(algorithm, "empty trees", {
      emptyNames: ["empty", "vacant"],
    });
    const options = { commit: data.commit };
    const result = await request(root, async () => data, options);
    assert.deepEqual(await readdir(join(result.path, "empty")), []);
    assert.deepEqual(await readdir(join(result.path, "vacant")), []);
    assert.deepEqual(await request(root, offline, options), result);
    await rm(join(result.path, "empty"), { recursive: true });
    await assert.rejects(request(root, offline, options), /damaged/i);
    const repaired = await request(root, async () => data, options);
    assert.deepEqual(await readdir(join(repaired.path, "empty")), []);
    await mkdir(join(repaired.path, "extra"));
    await assert.rejects(request(root, offline, options), /damaged/i);
  }
});

test("rejects unsafe or colliding empty Git tree names", async (t) => {
  for (const name of ["CON", "references.", "REFERENCES", "SKILL.md"]) {
    const root = await sandbox(t);
    const data = fixture("sha1", name, { emptyNames: [name] });
    await assert.rejects(
      request(root, async () => data, { commit: data.commit }),
      /path|conflict|Git/i,
    );
    assert.deepEqual(await readdir(root), []);
  }
});

test("a complete flag cannot substitute for the pinned Git folder", async (t) => {
  for (const commit of [commitA, commit256]) {
    const root = await sandbox(t);
    for (const change of [
      (data) => (data.entries.length = 1),
      (data) => (data.entries[1].bytes = Buffer.from("wrong guide")),
      (data) => (data.entries[2].executable = false),
      (data) => (data.entries[1].path = "references/Guide.md"),
      (data) => data.entries.push({ ...data.entries[0], path: "extra" }),
      (data) => delete data.git,
      (data) => (data.git.commit = snapshot(commitB).git.commit),
      (data) => (data.git.trees = {}),
      (data) => {
        const trees = data.git.trees;
        trees[Object.keys(trees)[0]] = Buffer.from("short").toString("base64");
      },
    ]) {
      const data = snapshot(commit);
      change(data);
      await assert.rejects(
        request(root, async () => data, { commit }),
        /Git/,
      );
      assert.deepEqual(await readdir(root), []);
    }
    const full = await request(root, async () => snapshot(commit), { commit });
    assert.equal(full.files.length, 3);
    assert.deepEqual(await request(root, offline, { commit }), full);
  }
});

test("rejects a Git link represented as a regular snapshot file", async (t) => {
  const root = await sandbox(t);
  const data = fixture("sha1", "link", { scriptMode: "120000" });
  data.entries[2].executable = false;
  await assert.rejects(
    request(root, async () => data, { commit: data.commit }),
    /unsupported Git mode/i,
  );
  assert.deepEqual(await readdir(root), []);
});

test("follows the exact folder from the commit root", async (t) => {
  const root = await sandbox(t);
  for (const path of ["skills/sibling", "Skills/example", "example"]) {
    await assert.rejects(
      request(root, async () => ({ ...snapshot(), folder: path }), {
        folder: path,
      }),
      /Git/,
    );
    assert.deepEqual(await readdir(root), []);
  }
});

test("accepts every schema-valid skill path and rejects unsafe folder spellings", async (t) => {
  const valid = [
    ".",
    "site-review",
    "skills/site-review",
    "skills/.hidden/v1.2_alpha",
    "skills/...",
    "a".repeat(240),
  ];
  for (const path of valid) {
    if (path === ".") {
      const root = await sandbox(t);
      const data = fixture("sha1", "root", { rootFolder: true });
      const result = await cacheSkillFolder({
        repository: repo,
        folder: path,
        commit: data.commit,
        cacheRoot: root,
        readSnapshot: async () => data,
      });
      assert.equal(result.identity.folder, ".");
      continue;
    }
    const root = await sandbox(t);
    let reads = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository: repo,
        folder: path,
        commit: commitA,
        cacheRoot: root,
        readSnapshot: async () => {
          reads++;
          return { ...snapshot(), folder: path };
        },
      }),
      /Git/,
      path,
    );
    assert.equal(reads, 1, path);
    assert.deepEqual(await readdir(root), []);
  }
  for (const path of ["./a", "a/.", "..", "", "/absolute"]) {
    const root = await sandbox(t);
    let reads = 0;
    await assert.rejects(
      cacheSkillFolder({
        repository: repo,
        folder: path,
        commit: commitA,
        cacheRoot: root,
        readSnapshot: async () => {
          reads++;
          return snapshot();
        },
      }),
      /Invalid folder identity/,
      path,
    );
    assert.equal(reads, 0, path);
    assert.deepEqual(await readdir(root), []);
  }
});

test("caches a repository-root skill and reads it back offline", async (t) => {
  const root = await sandbox(t);
  const data = fixture("sha1", "root skill", { rootFolder: true });
  const options = {
    repository: repo,
    folder: ".",
    commit: data.commit,
    cacheRoot: root,
  };
  const first = await cacheSkillFolder({
    ...options,
    readSnapshot: async () => data,
  });
  assert.equal(
    await readFile(join(first.path, "SKILL.md"), "utf8"),
    "# Example skill\n",
  );
  assert.deepEqual(
    await cacheSkillFolder({ ...options, readSnapshot: offline }),
    first,
  );
  const nested = await request(root, async () => snapshot());
  assert.notEqual(first.path, nested.path);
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
  for (const commit of [commitA, commit256]) {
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
    await assert.rejects(
      request(root, async () => partial),
      /completeness/i,
    );
    assert.deepEqual(await readdir(root), []);
  }
  const missingMode = snapshot();
  delete missingMode.entries[1].executable;
  await assert.rejects(
    request(root, async () => missingMode),
    /executable/i,
  );
  assert.deepEqual(await readdir(root), []);
  const complete = await request(root, async () => snapshot());
  assert.equal(complete.files.length, 3);
  assert.deepEqual(
    await request(root, async () => assert.fail("miss")),
    complete,
  );
});

async function rewriteManifest(entry, change) {
  const manifestPath = join(entry, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  change(manifest);
  const raw = JSON.stringify(manifest);
  await writeFile(manifestPath, raw);
  const publication = join(entry, "publication");
  const parts = (await readFile(publication, "utf8")).split(" ");
  parts[2] = createHash("sha256").update(raw).digest("hex");
  await writeFile(publication, parts.join(" "));
}

test("refreshes entries published before the completeness contract", async (t) => {
  const root = await sandbox(t);
  const old = await request(root, async () => snapshot());
  await rewriteManifest(
    dirname(old.path),
    (manifest) => delete manifest.complete,
  );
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

test("rechecks Git evidence on hits even if local checksums agree", async (t) => {
  const root = await sandbox(t);
  const old = await request(root, async () => snapshot());
  await rewriteManifest(dirname(old.path), (manifest) => delete manifest.git);
  await assert.rejects(request(root, offline), /Git.*reader unavailable/);
  const fresh = await request(root, async () => snapshot());
  assert.notEqual(fresh.path, old.path);

  const changed = Buffer.from("changed");
  await writeFile(join(fresh.path, "SKILL.md"), changed);
  await rewriteManifest(dirname(fresh.path), (manifest) => {
    manifest.files[0].sha256 = createHash("sha256")
      .update(changed)
      .digest("hex");
  });
  await assert.rejects(request(root, offline), /Git.*reader unavailable/);
  const repaired = await request(root, async () => snapshot());
  assert.notEqual(repaired.path, fresh.path);
  assert.deepEqual(await request(root, offline), repaired);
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

test("rejects Unicode case-fold collisions in files and parent folders", async (t) => {
  const pairs = [
    ["ΟΔΟΣ", "οδοσ"],
    ["Σ", "σ"],
    ["Σ", "ς"],
    ["ſ", "s"],
    ["ß", "SS"],
    ["ß", "ẞ"],
    ["K", "K"],
    ["É", "e\u0301"],
  ];
  for (const [first, second] of pairs) {
    const root = await sandbox(t);
    const file = (path) => ({
      path,
      kind: "file",
      executable: false,
      bytes: Buffer.from(path),
    });
    const data = fixture("sha1", `${first}-${second}`, {
      extra: [file(first), file(second)],
    });
    await assert.rejects(
      request(root, async () => data, { commit: data.commit }),
      /duplicate|conflict/i,
      `${first} / ${second} files`,
    );
    assert.deepEqual(await readdir(root), []);

    const folderRoot = await sandbox(t);
    const folders = fixture("sha1", `${first}-${second}`, {
      emptyNames: [first, second],
    });
    await assert.rejects(
      request(folderRoot, async () => folders, { commit: folders.commit }),
      /duplicate|conflict/i,
      `${first} / ${second} parent folders`,
    );
    assert.deepEqual(await readdir(folderRoot), []);
  }
});

test("revalidates generations made with the previous portable folding", async (t) => {
  const root = await sandbox(t);
  // Model the previous version's folding while retaining the real publication
  // and Git verification code. The module and cache live in the fixture only.
  const source = await readFile(
    new URL("../packages/core/src/skill-folder-cache.ts", import.meta.url),
    "utf8",
  );
  const oldSource = source.replace(
    /function portablePathKey\(path: string\): string \{[\s\S]*?\n\}/,
    'function portablePathKey(path: string): string { return path.normalize("NFD").toLowerCase().normalize("NFD"); }',
  );
  assert.notEqual(oldSource, source);
  const oldModule = join(root, "old-cache.ts");
  await writeFile(oldModule, oldSource);
  const { cacheSkillFolder: oldCache } = await import(
    pathToFileURL(oldModule).href
  );
  const pair = ["Σ", "ς"];
  for (const kind of ["files", "directories", "distinct"]) {
    const names = kind === "distinct" ? ["alpha", "beta"] : pair;
    const extra =
      kind === "directories"
        ? []
        : names.map((path) => ({
            path,
            kind: "file",
            executable: false,
            bytes: Buffer.from(path),
          }));
    const data = fixture("sha1", kind, {
      extra,
      emptyNames: kind === "directories" ? names : [],
    });
    const cacheRoot = join(root, kind);
    const options = {
      repository: repo,
      folder,
      commit: data.commit,
      cacheRoot,
      readSnapshot: async () => data,
    };
    // A filesystem that folds these names cannot contain an old generation.
    try {
      await oldCache(options);
    } catch (error) {
      if (kind !== "distinct" && ["EEXIST", "ENOTEMPTY"].includes(error.code)) {
        t.diagnostic(`Filesystem cannot store the ${kind} collision`);
        continue;
      }
      throw error;
    }
    if (kind === "distinct") {
      assert.deepEqual(
        (
          await request(cacheRoot, offline, { commit: data.commit })
        ).files.sort(),
        data.entries.map((entry) => entry.path).sort(),
      );
    } else {
      await assert.rejects(
        request(cacheRoot, offline, { commit: data.commit }),
        /stored copy is damaged.*duplicate portable snapshot path.*reader unavailable/i,
      );
      let reads = 0;
      await assert.rejects(
        request(
          cacheRoot,
          async () => {
            reads++;
            return data;
          },
          { commit: data.commit },
        ),
        /duplicate portable snapshot path/i,
      );
      assert.equal(reads, 1);
    }
  }
});

test("allows ordinary distinct portable names", async (t) => {
  const root = await sandbox(t);
  const files = ["alpha.txt", "beta.txt"].map((path) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(path),
  }));
  const data = fixture("sha1", "different names", { extra: files });
  const result = await request(root, async () => data, { commit: data.commit });
  assert.ok(result.files.includes("alpha.txt"));
  assert.ok(result.files.includes("beta.txt"));
});

test("uses code-unit ordering for distinct paths that collate equally", async (t) => {
  const cacheRoot = await sandbox(t);
  const entries = ["a\u00adb.md", "ab.md"].map((path) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(path),
  }));
  const data = fixture("sha1", "ordering", { extra: entries.toReversed() });
  data.entries.reverse();
  const options = { commit: data.commit };
  const first = await request(cacheRoot, async () => data, options);
  const reused = await request(cacheRoot, offline, options);
  assert.deepEqual(reused.files, [
    "SKILL.md",
    "ab.md",
    "a\u00adb.md",
    "references/guide.md",
    "scripts/check.mjs",
  ]);
  assert.deepEqual(reused.files, first.files);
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

for (const [name, contents] of [
  ["missing", undefined],
  ["empty", ""],
  ["malformed", "{"],
]) {
  test(`refreshes a legacy payload with ${name} manifest`, async (t) => {
    const root = await sandbox(t);
    const seed = join(root, "seed");
    const first = await request(seed, async () => snapshot());
    const legacy = join(root, await publicationKey(seed));
    await mkdir(legacy);
    await rename(first.path, join(legacy, "payload"));
    const manifest = join(legacy, "manifest.json");
    if (contents !== undefined) await writeFile(manifest, contents);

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
    assert.notEqual(dirname(repaired.path), legacy);
    assert.equal(
      await readFile(join(legacy, "payload", "SKILL.md"), "utf8"),
      "# Example skill\n",
    );
    if (contents === undefined)
      await assert.rejects(lstat(manifest), { code: "ENOENT" });
    else assert.equal(await readFile(manifest, "utf8"), contents);
    assert.deepEqual(await request(root, offline), repaired);
  });
}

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
  const read = async () => snapshot();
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
