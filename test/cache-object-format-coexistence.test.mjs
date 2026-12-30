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

const repository = "example-org/object-format-skills";
const rootFolder = ".";
const nestedFolder = "skills/nested";

async function sandbox(t) {
  const raw = await mkdtemp(join(tmpdir(), "cache-object-formats-"));
  const root = await realpath(raw);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function makeFixture(algorithm, nestedGuide = "Nested guide v1\n") {
  const trees = {};
  const entries = [];
  const width = algorithm === "sha1" ? 40 : 64;

  function object(type, bytes) {
    return createHash(algorithm)
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");
  }

  function tree(items) {
    const bytes = Buffer.concat(
      items.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = object("tree", bytes);
    trees[id] = bytes.toString("base64");
    return id;
  }

  function file(path, contents, executable = false) {
    const bytes = Buffer.from(contents);
    entries.push({ path, kind: "file", executable, bytes });
    return object("blob", bytes);
  }

  const rootSkill = file("SKILL.md", "Root skill contents\n");
  const rootTool = file("scripts/root-tool.mjs", "root tool bytes\n", true);
  const nestedSkill = file("skills/nested/SKILL.md", "Nested skill contents\n");
  const nestedGuideBlob = file("skills/nested/guide.md", nestedGuide);
  const nestedTool = file(
    "skills/nested/scripts/check.mjs",
    "nested tool bytes\n",
    true,
  );

  const nestedScripts = tree([["100755", "check.mjs", nestedTool]]);
  const nested = tree([
    ["100644", "SKILL.md", nestedSkill],
    ["100644", "guide.md", nestedGuideBlob],
    ["40000", "scripts", nestedScripts],
  ]);
  const skills = tree([["40000", "nested", nested]]);
  const rootScripts = tree([["100755", "root-tool.mjs", rootTool]]);
  const root = tree([
    ["100644", "SKILL.md", rootSkill],
    ["40000", "scripts", rootScripts],
    ["40000", "skills", skills],
  ]);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${root}\nauthor ${author}\ncommitter ${author}\n\nsynthetic ${algorithm} fixture\n`,
  );
  const commit = object("commit", commitBody);
  assert.equal(commit.length, width);
  return {
    repository,
    commit,
    root,
    entries,
    snapshot(folder) {
      const prefix = folder === "." ? "" : `${folder}/`;
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: entries
          .filter((entry) => entry.path.startsWith(prefix))
          .map((entry) => ({
            ...entry,
            path: prefix ? entry.path.slice(prefix.length) : entry.path,
            bytes: Buffer.from(entry.bytes),
          })),
      };
    },
  };
}

function relativePortable(root, path) {
  const value = relative(root, path);
  return sep === "/" ? value : value.split(sep).join("/");
}

async function inventory(root) {
  const files = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else files.push(relativePortable(root, path));
    }
  }
  await walk(root);
  return files.sort();
}

async function retrieve(cacheRoot, fixture, folder, readSnapshot) {
  return cacheSkillFolder({
    repository,
    folder,
    commit: fixture.commit,
    cacheRoot,
    readSnapshot,
  });
}

test("coexists across full SHA-1 and SHA-256 IDs and reuses snapshots offline", async (t) => {
  const cacheRoot = await sandbox(t);
  const fixtures = [makeFixture("sha1"), makeFixture("sha256")];
  const cached = new Map();

  for (const fixture of fixtures) {
    for (const folder of [rootFolder, nestedFolder]) {
      const result = await retrieve(cacheRoot, fixture, folder, async () =>
        fixture.snapshot(folder),
      );
      cached.set(`${fixture.commit}:${folder}`, result);
    }
  }

  assert.notEqual(fixtures[0].commit, fixtures[1].commit);
  assert.equal(new Set([...cached.values()].map(({ path }) => path)).size, 4);

  for (const [fixture, folder] of [
    [fixtures[1], nestedFolder],
    [fixtures[0], rootFolder],
    [fixtures[1], rootFolder],
    [fixtures[0], nestedFolder],
  ]) {
    const key = `${fixture.commit}:${folder}`;
    const expected = cached.get(key);
    const offline = await retrieve(cacheRoot, fixture, folder, async () => {
      assert.fail("offline reuse must not retrieve a snapshot");
    });
    assert.deepEqual(offline, expected);
    assert.equal(offline.identity.commit, fixture.commit);
    assert.equal(offline.identity.folder, folder);
    assert.equal(offline.identity.repository, repository);
    const names = await inventory(offline.path);
    assert.deepEqual(
      names,
      folder === rootFolder
        ? [
            "SKILL.md",
            "scripts/root-tool.mjs",
            "skills/nested/SKILL.md",
            "skills/nested/guide.md",
            "skills/nested/scripts/check.mjs",
          ]
        : ["SKILL.md", "guide.md", "scripts/check.mjs"],
    );
    assert.equal(
      await readFile(
        join(offline.path, folder === "." ? "SKILL.md" : "guide.md"),
        "utf8",
      ),
      folder === "." ? "Root skill contents\n" : "Nested guide v1\n",
    );
    if (process.platform !== "win32") {
      const modePath = join(
        offline.path,
        folder === "." ? "scripts/root-tool.mjs" : "scripts/check.mjs",
      );
      assert.notEqual((await lstat(modePath)).mode & 0o111, 0);
    }
  }

  const changed = makeFixture("sha1", "Nested guide v2\n");
  assert.notEqual(changed.commit, fixtures[0].commit);
  const changedNested = await retrieve(
    cacheRoot,
    changed,
    nestedFolder,
    async () => changed.snapshot(nestedFolder),
  );
  assert.equal(
    await readFile(join(changedNested.path, "guide.md"), "utf8"),
    "Nested guide v2\n",
  );

  for (const [fixture, folder] of [
    [fixtures[1], rootFolder],
    [fixtures[0], nestedFolder],
    [fixtures[1], nestedFolder],
    [fixtures[0], rootFolder],
  ]) {
    const expected = cached.get(`${fixture.commit}:${folder}`);
    const offline = await retrieve(cacheRoot, fixture, folder, async () => {
      assert.fail("existing snapshots must remain reusable offline");
    });
    assert.deepEqual(offline, expected);
  }
});
