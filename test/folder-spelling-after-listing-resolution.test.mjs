import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/folder-spelling-fixture";
const REPOSITORY = REPO.slice("github.com/".length);

const CANONICAL_CASES = [
  {
    label: "repository root",
    name: "root-skill",
    path: ".",
    bytes: "root skill fixture bytes\n",
  },
  {
    label: "nested dot-prefixed segments",
    name: "dot-nested-skill",
    path: ".agents/skills/.hidden",
    bytes: "nested dot-prefixed fixture bytes\n",
  },
  {
    label: "sibling segment with single internal dot",
    name: "sibling-single-dot",
    path: "skills/v1.0/check",
    bytes: "sibling single internal dot fixture bytes\n",
  },
  {
    label: "sibling segment with double internal dots",
    name: "sibling-double-dot",
    path: "skills/v1..0/check",
    bytes: "sibling double internal dots fixture bytes\n",
  },
  {
    label: "sibling segment with multiple internal dots",
    name: "sibling-multi-dot",
    path: "skills/a.b.c/check",
    bytes: "sibling multiple internal dots fixture bytes\n",
  },
];

const NONCANONICAL_CASES = [
  { label: "dot slash root", path: "./" },
  { label: "double separator", path: "skills//x" },
  { label: "inner dot segment", path: "skills/./x" },
  { label: "trailing slash", path: "skills/x/" },
  { label: "leading dot slash", path: "./skills/x" },
  { label: "parent segment", path: "skills/../x" },
  { label: "leading slash", path: "/skills/x" },
  { label: "empty path", path: "" },
];

function gitObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildRepositoryFixture(cases) {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(([aMode, aName], [bMode, bName]) => {
      const aKey = aMode === "40000" ? `${aName}/` : aName;
      const bKey = bMode === "40000" ? `${bName}/` : bName;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootNode = { files: new Map(), dirs: new Map() };
  for (const entry of cases) {
    let node = rootNode;
    if (entry.path !== ".") {
      for (const segment of entry.path.split("/")) {
        let child = node.dirs.get(segment);
        if (!child) {
          child = { files: new Map(), dirs: new Map() };
          node.dirs.set(segment, child);
        }
        node = child;
      }
    }
    node.files.set("SKILL.md", Buffer.from(entry.bytes, "utf8"));
  }

  const writeTree = (node) => {
    const items = [];
    for (const [name, bytes] of node.files) {
      items.push(["100644", name, gitObject("blob", bytes)]);
    }
    for (const [name, child] of node.dirs) {
      items.push(["40000", name, writeTree(child)]);
    }
    return saveTree(items);
  };

  const rootTree = writeTree(rootNode);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\nshared commit fixture\n`,
  );
  const commit = gitObject("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const collectEntries = (node, prefix = "") => {
    const entries = [];
    for (const [name, bytes] of node.files) {
      entries.push({
        path: `${prefix}${name}`,
        kind: "file",
        executable: false,
        bytes,
      });
    }
    for (const [name, child] of node.dirs) {
      entries.push(...collectEntries(child, `${prefix}${name}/`));
    }
    return entries;
  };

  const snapshotFor = (identity) => {
    let node = rootNode;
    if (identity.folder !== ".") {
      for (const segment of identity.folder.split("/")) {
        node = node.dirs.get(segment);
        assert.ok(node, `Missing fixture folder ${identity.folder}`);
      }
    }
    return {
      ...identity,
      complete: true,
      git,
      entries: collectEntries(node),
    };
  };

  return { commit, snapshotFor };
}

test("canonical folder spellings stay distinct from mergeOriginToBeltDiscovery through readBelt to offline cache lookup", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-spelling-resolution-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const { commit, snapshotFor } = buildRepositoryFixture(CANONICAL_CASES);
  const merged = mergeListings(
    CANONICAL_CASES.map((entry) => ({
      source: "fixture-catalog",
      name: entry.name,
      listingUrl: `https://fixture.invalid/${entry.name}`,
      repo: REPO,
      path: entry.path,
    })),
  );
  assert.equal(merged.length, CANONICAL_CASES.length);

  const byPath = new Map(CANONICAL_CASES.map((entry) => [entry.path, entry]));
  const convertedItems = merged.map((group) => {
    const result = mergeOriginToBeltDiscovery(group, commit);
    assert.equal(result.status, "converted", JSON.stringify(result));
    const expected = byPath.get(result.item.path);
    assert.ok(expected, `Unexpected converted path: ${result.item.path}`);
    assert.equal(result.item.repo, REPO);
    assert.equal(result.item.commit, commit);
    assert.equal(result.item.name, expected.name);
    assert.deepEqual(result.item.found_on, ["fixture-catalog"]);
    return result.item;
  });

  const beltJson = JSON.stringify({
    format_version: 1,
    name: "spelling-parity",
    version: "1.0.0",
    items: convertedItems,
  });
  const parsed = readBelt(beltJson, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.belt.items.length, CANONICAL_CASES.length);
  assert.deepEqual(parsed.belt.items, convertedItems);

  const snapshotReadsByFolder = new Map();
  const cachedPaths = new Set();

  for (const item of parsed.belt.items) {
    await t.test(`populate ${item.path}`, async () => {
      const expected = byPath.get(item.path);
      const identity = {
        repository: item.repo.slice("github.com/".length),
        folder: item.path,
        commit: item.commit,
      };
      const cached = await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: async (requested) => {
          snapshotReadsByFolder.set(
            requested.folder,
            (snapshotReadsByFolder.get(requested.folder) ?? 0) + 1,
          );
          assert.deepEqual(requested, identity);
          return snapshotFor(requested);
        },
      });
      assert.equal(cached.identity.repository, REPOSITORY);
      assert.equal(cached.identity.folder, item.path);
      assert.equal(cached.identity.commit, commit);
      assert.ok(
        !cachedPaths.has(cached.path),
        `Folder ${item.path} reused cache path ${cached.path}`,
      );
      cachedPaths.add(cached.path);
      assert.equal(
        await readFile(join(cached.path, "SKILL.md"), "utf8"),
        expected.bytes,
      );
    });
  }

  // Every folder must remain independently readable offline once all are cached.
  for (const item of parsed.belt.items) {
    await t.test(`offline lookup ${item.path}`, async () => {
      const expected = byPath.get(item.path);
      const identity = {
        repository: item.repo.slice("github.com/".length),
        folder: item.path,
        commit: item.commit,
      };
      const reused = await cacheSkillFolder({
        ...identity,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error(`offline lookup must not read ${item.path}`);
        },
      });
      assert.equal(snapshotReadsByFolder.get(item.path), 1);
      assert.equal(reused.identity.folder, item.path);
      assert.equal(reused.identity.commit, commit);
      assert.equal(
        await readFile(join(reused.path, "SKILL.md"), "utf8"),
        expected.bytes,
      );
      if (item.path === ".") {
        assert.equal(reused.files.length, CANONICAL_CASES.length);
      } else {
        assert.deepEqual(reused.files, ["SKILL.md"]);
      }
    });
  }
});

test("noncanonical folder spellings stay separate from raw normalization and never become belt or cache aliases", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-spelling-rejected-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const commit = "a".repeat(40);

  // Raw listing normalization keeps distinct noncanonical path spellings separate
  // rather than folding them onto canonical "skills/x" or ".".
  const rawListings = [
    {
      source: "canonical",
      name: "target",
      listingUrl: "https://fixture.invalid/canonical",
      repo: REPO,
      path: "skills/x",
    },
    ...NONCANONICAL_CASES.map((entry, index) => ({
      source: `raw-${index}`,
      name: "target",
      listingUrl: `https://fixture.invalid/raw-${index}`,
      repo: REPO,
      path: entry.path,
    })),
  ];
  const merged = mergeListings(rawListings);
  assert.equal(merged.length, rawListings.length);

  for (const entry of NONCANONICAL_CASES) {
    await t.test(entry.label, async () => {
      const group = merged.find((item) => item.origin?.path === entry.path);
      assert.ok(group, `Raw listing kept path ${JSON.stringify(entry.path)}`);

      const converted = mergeOriginToBeltDiscovery(group, commit);
      assert.deepEqual(converted, {
        status: "unrepresentable-skill",
        field: "path",
      });

      const parsed = readBelt(
        JSON.stringify({
          format_version: 1,
          name: "noncanonical-check",
          version: "1.0.0",
          items: [
            {
              kind: "skill",
              name: "target",
              repo: REPO,
              path: entry.path,
              commit,
            },
          ],
        }),
        "portable",
      );
      assert.equal(
        parsed.ok,
        false,
        `Expected readBelt to reject ${entry.path}`,
      );
      assert.ok(
        parsed.problems.some((problem) => problem.field.endsWith(".path")),
        JSON.stringify(parsed.problems),
      );

      let snapshotReads = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository: REPOSITORY,
            folder: entry.path,
            commit,
            cacheRoot,
            readSnapshot: async () => {
              snapshotReads += 1;
              throw new Error(
                "cache must reject invalid folder before reading",
              );
            },
          }),
        /Invalid folder identity/,
      );
      assert.equal(snapshotReads, 0);
    });
  }

  // No rejected spelling should have created any entry in the cache directory.
  await assert.rejects(() => readdir(cacheRoot), { code: "ENOENT" });
});
