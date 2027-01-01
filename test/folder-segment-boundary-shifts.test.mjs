import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const beltRepo = "github.com/example-org/synthetic-skills";
const canonicalRepo = "example-org/synthetic-skills";
const companionFile = "companion.txt";

const nestedLocations = [
  {
    name: "dotted-trailing-period",
    path: "skills/alpha./beta",
    companion: "Companion bytes for skills/alpha./beta\n",
  },
  {
    name: "dotted-leading-period",
    path: "skills/alpha/.beta",
    companion: "Companion bytes for skills/alpha/.beta\n",
  },
  {
    name: "numeric-one-then-twentythree",
    path: "skills/1/23",
    companion: "Companion bytes for skills/1/23\n",
  },
  {
    name: "numeric-twelve-then-three",
    path: "skills/12/3",
    companion: "Companion bytes for skills/12/3\n",
  },
];

const rootControl = {
  name: "root-control",
  path: ".",
  companion: "Companion bytes for repository root .\n",
};

const validLocations = [...nestedLocations, rootControl];

const nearbyRejectedForms = [
  "",
  "./",
  "/skills/alpha./beta",
  "skills/alpha./beta/",
  "skills//alpha./beta",
  "skills/alpha//.beta",
  "skills/1//23",
  "skills/12/3/",
  "./skills/alpha./beta",
  "skills/./alpha./beta",
  "skills/alpha././beta",
  "skills/alpha/./.beta",
  "skills/alpha./beta/.",
  "skills/1/./23",
  "skills/12/./3",
];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function makeFileEntry(path, contents) {
  return {
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(contents),
  };
}

function compareNames(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function makeGitFixture(locations = validLocations) {
  const trees = {};

  function buildTree(entries) {
    const sorted = [...entries].sort((a, b) => compareNames(a.name, b.name));
    const body = Buffer.concat(
      sorted.flatMap((entry) => [
        Buffer.from(`${entry.mode} ${entry.name}\0`),
        Buffer.from(entry.id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  function makeFolderFiles(location) {
    return [
      makeFileEntry(
        "SKILL.md",
        `---\nname: ${location.name}\ndescription: Fixture for ${location.path}\n---\n`,
      ),
      makeFileEntry(companionFile, location.companion),
    ];
  }

  const folderEntriesByPath = new Map(
    locations.map((location) => [location.path, makeFolderFiles(location)]),
  );

  // Build nested folder tree objects bottom-up under the shared root.
  const folderNodes = new Map();
  function ensureNode(segments) {
    const key = segments.join("/");
    if (!folderNodes.has(key)) {
      folderNodes.set(key, { files: [], children: new Map() });
    }
    return folderNodes.get(key);
  }
  ensureNode([]);

  for (const location of locations) {
    const segments = location.path === "." ? [] : location.path.split("/");
    for (let i = 0; i < segments.length; i += 1) {
      const parent = ensureNode(segments.slice(0, i));
      const childPath = segments.slice(0, i + 1);
      const child = ensureNode(childPath);
      parent.children.set(segments[i], child);
    }
    const target = ensureNode(segments);
    for (const file of folderEntriesByPath.get(location.path)) {
      target.files.push(file);
    }
  }

  const treeIdByKey = new Map();
  function compileNode(key, node) {
    const entries = [];
    for (const file of node.files) {
      entries.push({
        mode: "100644",
        name: file.path,
        id: objectId("blob", file.bytes),
      });
    }
    for (const [name, child] of node.children) {
      const childKey = key ? `${key}/${name}` : name;
      entries.push({
        mode: "40000",
        name,
        id: compileNode(childKey, child),
      });
    }
    const id = buildTree(entries);
    treeIdByKey.set(key, id);
    return id;
  }

  const rootTree = compileNode("", ensureNode([]));
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic segment boundary shift fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  function collectSubtreeIds(key, out) {
    out.add(treeIdByKey.get(key));
    const node = folderNodes.get(key);
    for (const name of node.children.keys()) {
      const childKey = key ? `${key}/${name}` : name;
      collectSubtreeIds(childKey, out);
    }
  }

  function ancestorTreeIds(locationPath) {
    const ids = new Set([treeIdByKey.get("")]);
    if (locationPath === ".") return ids;
    const segments = locationPath.split("/");
    for (let i = 1; i <= segments.length; i += 1) {
      ids.add(treeIdByKey.get(segments.slice(0, i).join("/")));
    }
    return ids;
  }

  const allRootEntries = [];
  for (const location of locations) {
    const prefix = location.path === "." ? "" : `${location.path}/`;
    for (const file of folderEntriesByPath.get(location.path)) {
      allRootEntries.push(makeFileEntry(`${prefix}${file.path}`, file.bytes));
    }
  }

  const snapshots = new Map();
  for (const location of locations) {
    const key = location.path === "." ? "" : location.path;
    const neededTrees = ancestorTreeIds(location.path);
    collectSubtreeIds(key, neededTrees);
    const entries =
      location.path === "."
        ? allRootEntries
        : folderEntriesByPath.get(location.path);
    snapshots.set(location.path, {
      repository: beltRepo,
      folder: location.path,
      commit,
      complete: true,
      git: {
        commit: commitBase64,
        trees: Object.fromEntries(
          [...neededTrees].map((id) => [id, trees[id]]),
        ),
      },
      entries,
    });
  }

  return { commit, snapshots };
}

function beltYaml(name, items) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "description: Synthetic belt for segment boundary shift tests.",
    "license: CC-BY-4.0",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${JSON.stringify(item.path)}`,
      `    commit: ${item.commit}`,
    ]),
  ];
  return `${lines.join("\n")}\n`;
}

async function listRelativeFiles(root, current = root) {
  const files = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    assert.equal(entry.isSymbolicLink(), false);
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, full)));
    } else if (entry.isFile()) {
      files.push(relative(root, full).split(sep).join("/"));
    } else {
      assert.fail(`Unexpected entry type at ${full}`);
    }
  }
  return files.sort();
}

test("segment boundary shifts and root control stay distinct from belt reader to offline cache", async (t) => {
  // Confirm the paired paths differ only in slash placement.
  assert.equal(
    "skills/alpha./beta".replaceAll("/", ""),
    "skills/alpha/.beta".replaceAll("/", ""),
  );
  assert.equal(
    "skills/1/23".replaceAll("/", ""),
    "skills/12/3".replaceAll("/", ""),
  );

  const temporary = await mkdtemp(
    join(tmpdir(), "folder-segment-boundary-shifts-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const { commit, snapshots } = makeGitFixture();
  const parsed = readBelt(
    beltYaml(
      "segment-boundary-shifts",
      validLocations.map((location) => ({
        name: location.name,
        repo: beltRepo,
        path: location.path,
        commit,
      })),
    ),
    "portable",
  );
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.items.length, validLocations.length);
  assert.deepEqual(
    parsed.belt.items.map((item) => item.path),
    validLocations.map((location) => location.path),
  );

  const requestedIdentities = [];
  const cachedByPath = new Map();
  const cachedRoots = new Set();

  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    if (item.path === ".") {
      // At the same commit, folder "." passes identity validation and reads
      // the snapshot, then validatePortablePaths rejects the descendant
      // directory whose name ends in a period.
      await assert.rejects(
        cacheSkillFolder({
          repository: item.repo,
          folder: item.path,
          commit: item.commit,
          cacheRoot,
          readSnapshot: async (identity) => {
            requestedIdentities.push(identity);
            const snapshot = snapshots.get(identity.folder);
            assert.ok(snapshot, `Missing snapshot for ${identity.folder}`);
            return snapshot;
          },
        }),
        /^Error: Invalid snapshot entry path: skills\/alpha\.\/beta\/SKILL\.md$/,
      );
      continue;
    }
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        requestedIdentities.push(identity);
        const snapshot = snapshots.get(identity.folder);
        assert.ok(snapshot, `Missing snapshot for ${identity.folder}`);
        return snapshot;
      },
    });
    assert.deepEqual(cached.identity, {
      repository: canonicalRepo,
      folder: item.path,
      commit,
    });
    assert.equal(
      cachedRoots.has(cached.path),
      false,
      `Cache path collided for ${item.path}`,
    );
    cachedRoots.add(cached.path);
    cachedByPath.set(item.path, cached);
  }

  assert.deepEqual(
    requestedIdentities,
    validLocations.map((location) => ({
      repository: canonicalRepo,
      folder: location.path,
      commit,
    })),
  );

  let failingReaderCalls = 0;
  const failingReader = async () => {
    failingReaderCalls += 1;
    throw new Error("reader should not be called during offline reopen");
  };

  for (const item of [...parsed.belt.items]
    .filter((entry) => entry.path !== ".")
    .reverse()) {
    const reopened = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: failingReader,
    });
    assert.deepEqual(reopened, cachedByPath.get(item.path));

    const expectedSnapshot = snapshots.get(item.path);
    const expectedFiles = expectedSnapshot.entries.map((e) => e.path).sort();
    assert.deepEqual(reopened.files, expectedFiles);

    const actualFiles = await listRelativeFiles(reopened.path);
    assert.deepEqual(actualFiles, expectedFiles);

    for (const entry of expectedSnapshot.entries) {
      const actualBytes = await readFile(
        join(reopened.path, ...entry.path.split("/")),
      );
      assert.deepEqual(actualBytes, entry.bytes);
    }

    for (const other of nestedLocations) {
      if (other.path === item.path) continue;
      const otherBytes = Buffer.from(other.companion);
      const actualCompanion = await readFile(
        join(reopened.path, companionFile),
      );
      assert.equal(actualCompanion.includes(otherBytes), false);
    }
  }
  assert.equal(failingReaderCalls, 0);

  // Confirm the root skill control "." caches and reopens cleanly when the
  // commit contains only portable descendant segment names.
  const portableFixture = makeGitFixture(
    validLocations.filter((location) => location.path !== "skills/alpha./beta"),
  );
  const rootCached = await cacheSkillFolder({
    repository: beltRepo,
    folder: ".",
    commit: portableFixture.commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.deepEqual(identity, {
        repository: canonicalRepo,
        folder: ".",
        commit: portableFixture.commit,
      });
      return portableFixture.snapshots.get(".");
    },
  });
  const rootReopened = await cacheSkillFolder({
    repository: beltRepo,
    folder: ".",
    commit: portableFixture.commit,
    cacheRoot,
    readSnapshot: failingReader,
  });
  assert.equal(failingReaderCalls, 0);
  assert.deepEqual(rootReopened, rootCached);
  const rootExpectedSnapshot = portableFixture.snapshots.get(".");
  const rootExpectedFiles = rootExpectedSnapshot.entries
    .map((e) => e.path)
    .sort();
  assert.deepEqual(rootReopened.files, rootExpectedFiles);
  assert.deepEqual(
    await listRelativeFiles(rootReopened.path),
    rootExpectedFiles,
  );
  for (const entry of rootExpectedSnapshot.entries) {
    assert.deepEqual(
      await readFile(join(rootReopened.path, ...entry.path.split("/"))),
      entry.bytes,
    );
  }
});

test("belt reader and cache validator both reject empty and standalone dot segments", async (t) => {
  const temporary = await mkdtemp(
    join(tmpdir(), "folder-segment-boundary-reject-"),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(await realpath(temporary), "never-created");
  const commit = "0123456789abcdef0123456789abcdef01234567";

  let readerCalls = 0;
  for (const invalidPath of nearbyRejectedForms) {
    const yaml = beltYaml("invalid-path-check", [
      {
        name: "rejected-skill",
        repo: beltRepo,
        path: invalidPath,
        commit,
      },
    ]);

    const portable = readBelt(yaml, "portable");
    assert.equal(
      portable.ok,
      false,
      `portable readBelt should reject ${JSON.stringify(invalidPath)}`,
    );
    assert.ok(
      portable.problems.some((problem) => problem.field === "items[0].path"),
      `portable readBelt should report items[0].path for ${JSON.stringify(invalidPath)}`,
    );

    const local = readBelt(yaml, "local");
    assert.equal(
      local.ok,
      false,
      `local readBelt should reject ${JSON.stringify(invalidPath)}`,
    );
    assert.ok(
      local.problems.some((problem) => problem.field === "items[0].path"),
      `local readBelt should report items[0].path for ${JSON.stringify(invalidPath)}`,
    );

    await assert.rejects(
      cacheSkillFolder({
        repository: beltRepo,
        folder: invalidPath,
        commit,
        cacheRoot,
        readSnapshot: async () => {
          readerCalls += 1;
          throw new Error("reader must not be called for invalid folder");
        },
      }),
      /^Error: Invalid folder identity$/,
      `cacheSkillFolder should reject ${JSON.stringify(invalidPath)}`,
    );
  }

  assert.equal(readerCalls, 0);
  await assert.rejects(access(cacheRoot), { code: "ENOENT" });
});
