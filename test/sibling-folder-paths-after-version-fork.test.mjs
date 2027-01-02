import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPOSITORY = "example-org/sibling-root-and-dotted";
const BELT_REPO = `github.com/${REPOSITORY}`;
const ROOT_PATH = ".";
const NESTED_PATH = ".agents/skills/nested-helper";

const FIXTURE_FILES_V1 = new Map([
  ["SKILL.md", "# Root Skill v1\nroot-v1-body\n"],
  [`${NESTED_PATH}/SKILL.md`, "# Nested Helper v1\nnested-v1-body\n"],
  [`${NESTED_PATH}/notes.txt`, "nested-v1-notes\n"],
]);

const FIXTURE_FILES_NESTED_CHANGED = new Map([
  ["SKILL.md", "# Root Skill v1\nroot-v1-body\n"],
  [`${NESTED_PATH}/SKILL.md`, "# Nested Helper v2\nnested-v2-body\n"],
  [`${NESTED_PATH}/notes.txt`, "nested-v2-notes\n"],
]);

const FIXTURE_FILES_ROOT_CHANGED = new Map([
  ["SKILL.md", "# Root Skill v2\nroot-v2-body\n"],
  [`${NESTED_PATH}/SKILL.md`, "# Nested Helper v1\nnested-v1-body\n"],
  [`${NESTED_PATH}/notes.txt`, "nested-v1-notes\n"],
]);

function gitObjectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildCommitFixture(files, message) {
  const trees = {};
  const root = {};

  for (const [path, contents] of files) {
    const segments = path.split("/");
    let dir = root;
    for (const segment of segments.slice(0, -1)) {
      dir[segment] ??= {};
      dir = dir[segment];
    }
    dir[segments.at(-1)] = Buffer.from(contents, "utf8");
  }

  function writeTree(dir) {
    const entries = Object.entries(dir)
      .map(([name, value]) => {
        const isDir = !(value instanceof Uint8Array);
        return {
          mode: isDir ? "40000" : "100644",
          name,
          id: isDir ? writeTree(value) : gitObjectId("blob", value),
        };
      })
      .sort((left, right) => {
        const a = left.mode === "40000" ? `${left.name}/` : left.name;
        const b = right.mode === "40000" ? `${right.name}/` : right.name;
        return Buffer.compare(Buffer.from(a), Buffer.from(b));
      });
    const body = Buffer.concat(
      entries.flatMap(({ mode, name, id }) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObjectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootTree = writeTree(root);
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
    "utf8",
  );
  const commit = gitObjectId("commit", commitBytes);
  return {
    commit,
    git: { commit: commitBytes.toString("base64"), trees },
    files,
  };
}

function makeSnapshot(fixture, folder) {
  const prefix = folder === "." ? "" : `${folder}/`;
  const entries = [];
  for (const [path, contents] of fixture.files) {
    if (prefix && !path.startsWith(prefix)) continue;
    entries.push({
      path: prefix ? path.slice(prefix.length) : path,
      kind: "file",
      executable: false,
      bytes: new Uint8Array(Buffer.from(contents, "utf8")),
    });
  }
  return {
    repository: REPOSITORY,
    folder,
    commit: fixture.commit,
    complete: true,
    git: { commit: fixture.git.commit, trees: { ...fixture.git.trees } },
    entries,
  };
}

function skillItem(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: BELT_REPO,
    path,
    commit,
  };
}

function beltText({ name, version, items }) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      description: "Offline fixture belt with root and dot-prefixed skills.",
      license: "CC-BY-4.0",
      tasks: ["verify sibling folder paths across a version fork"],
      category: "testing-and-quality",
      items,
    },
    null,
    2,
  );
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function parseSavedBelt(entry) {
  const parsed = readBelt(entry.text, "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  return parsed.belt;
}

async function createSandbox(t, label) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), `ct-sibling-fork-${label}-`)),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listDirOrEmpty(path) {
  try {
    return (await readdir(path)).sort();
  } catch (error) {
    if (error && typeof error === "object" && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

test("root and dot-prefixed sibling skills survive a saved version fork and reopen offline", async (t) => {
  const sandbox = await createSandbox(t, "nested-pin-change");
  const fixtureV1 = buildCommitFixture(
    FIXTURE_FILES_V1,
    "synthetic v1 with root and dot-prefixed sibling",
  );
  const fixtureV2 = buildCommitFixture(
    FIXTURE_FILES_NESTED_CHANGED,
    "synthetic v2 with nested skill updated",
  );
  assert.notEqual(fixtureV1.commit, fixtureV2.commit);

  const fixturesByCommit = new Map([
    [fixtureV1.commit, fixtureV1],
    [fixtureV2.commit, fixtureV2],
  ]);

  let tick = 0;
  const library = openBeltLibrary({
    root: join(sandbox, "library"),
    read: readForLibrary,
    now: () => new Date(Date.UTC(2027, 0, 1, 0, 0, tick++)),
  });

  const savedV1 = await library.put(
    beltText({
      name: "sibling-skills",
      version: "1.0.0",
      items: [
        skillItem("root-skill", ROOT_PATH, fixtureV1.commit),
        skillItem("nested-skill", NESTED_PATH, fixtureV1.commit),
      ],
    }),
    "saved",
  );
  assert.equal(savedV1.status, "stored");

  // Fork a new saved version changing only the nested skill's commit pin.
  const savedFork = await library.put(
    beltText({
      name: "sibling-skills-fork",
      version: "1.1.0",
      items: [
        skillItem("root-skill", ROOT_PATH, fixtureV1.commit),
        skillItem("nested-skill", NESTED_PATH, fixtureV2.commit),
      ],
    }),
    "saved",
  );
  assert.equal(savedFork.status, "stored");

  // Read both versions back from the temporary library and use their actual paths.
  const entryV1 = await library.get(savedV1.entry.id);
  const entryFork = await library.get(savedFork.entry.id);
  assert.ok(entryV1);
  assert.ok(entryFork);

  const beltV1 = parseSavedBelt(entryV1);
  const beltFork = parseSavedBelt(entryFork);
  assert.equal(beltV1.version, "1.0.0");
  assert.equal(beltFork.version, "1.1.0");
  assert.deepEqual(
    beltV1.items.map((item) => item.path),
    [ROOT_PATH, NESTED_PATH],
  );
  assert.deepEqual(
    beltFork.items.map((item) => item.path),
    [ROOT_PATH, NESTED_PATH],
  );
  assert.equal(beltV1.items[0].commit, beltFork.items[0].commit);
  assert.notEqual(beltV1.items[1].commit, beltFork.items[1].commit);

  const cacheRoot = join(sandbox, "cache-primary");
  const reads = [];
  const readSnapshot = async (identity) => {
    reads.push(`${identity.folder}@${identity.commit}`);
    const fixture = fixturesByCommit.get(identity.commit);
    assert.ok(fixture, `unexpected commit lookup: ${identity.commit}`);
    return makeSnapshot(fixture, identity.folder);
  };

  // Populate v1 pins from the actual saved belt entries.
  const cachedRootV1 = await cacheSkillFolder({
    cacheRoot,
    repository: beltV1.items[0].repo,
    folder: beltV1.items[0].path,
    commit: beltV1.items[0].commit,
    readSnapshot,
  });
  const cachedNestedV1 = await cacheSkillFolder({
    cacheRoot,
    repository: beltV1.items[1].repo,
    folder: beltV1.items[1].path,
    commit: beltV1.items[1].commit,
    readSnapshot,
  });

  // Unchanged root pin from the fork must reopen offline without calling the reader.
  const reopenedRoot = await cacheSkillFolder({
    cacheRoot,
    repository: beltFork.items[0].repo,
    folder: beltFork.items[0].path,
    commit: beltFork.items[0].commit,
    readSnapshot: async (identity) => {
      assert.fail(
        `Unchanged pin should reopen offline: ${identity.folder}@${identity.commit}`,
      );
    },
  });

  // Changed nested pin from the fork reads its own commit fixture.
  const cachedNestedV2 = await cacheSkillFolder({
    cacheRoot,
    repository: beltFork.items[1].repo,
    folder: beltFork.items[1].path,
    commit: beltFork.items[1].commit,
    readSnapshot,
  });

  assert.deepEqual(reads, [
    `${ROOT_PATH}@${fixtureV1.commit}`,
    `${NESTED_PATH}@${fixtureV1.commit}`,
    `${NESTED_PATH}@${fixtureV2.commit}`,
  ]);

  assert.equal(reopenedRoot.path, cachedRootV1.path);
  assert.equal(reopenedRoot.identity.folder, ROOT_PATH);
  assert.equal(cachedNestedV1.identity.folder, NESTED_PATH);
  assert.equal(cachedNestedV2.identity.folder, NESTED_PATH);
  assert.notEqual(cachedNestedV1.path, cachedNestedV2.path);
  assert.notEqual(cachedRootV1.path, cachedNestedV1.path);

  assert.deepEqual(reopenedRoot.files, [...FIXTURE_FILES_V1.keys()].sort());
  assert.deepEqual(cachedNestedV1.files, ["SKILL.md", "notes.txt"]);
  assert.deepEqual(cachedNestedV2.files, ["SKILL.md", "notes.txt"]);

  assert.equal(
    await readFile(join(reopenedRoot.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_V1.get("SKILL.md"),
  );
  assert.equal(
    await readFile(join(cachedNestedV1.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_V1.get(`${NESTED_PATH}/SKILL.md`),
  );
  assert.equal(
    await readFile(join(cachedNestedV1.path, "notes.txt"), "utf8"),
    FIXTURE_FILES_V1.get(`${NESTED_PATH}/notes.txt`),
  );
  assert.equal(
    await readFile(join(cachedNestedV2.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_NESTED_CHANGED.get(`${NESTED_PATH}/SKILL.md`),
  );
  assert.equal(
    await readFile(join(cachedNestedV2.path, "notes.txt"), "utf8"),
    FIXTURE_FILES_NESTED_CHANGED.get(`${NESTED_PATH}/notes.txt`),
  );

  // Verify each changed folder returns its own bytes regardless of read order.
  const orderCases = [
    {
      label: "v1-then-v2",
      sequence: [
        { item: beltV1.items[1], expected: FIXTURE_FILES_V1 },
        { item: beltFork.items[1], expected: FIXTURE_FILES_NESTED_CHANGED },
      ],
    },
    {
      label: "v2-then-v1",
      sequence: [
        { item: beltFork.items[1], expected: FIXTURE_FILES_NESTED_CHANGED },
        { item: beltV1.items[1], expected: FIXTURE_FILES_V1 },
      ],
    },
  ];

  for (const orderCase of orderCases) {
    await t.test(
      `changed nested folder returns exact bytes in ${orderCase.label} order`,
      async () => {
        const orderCacheRoot = join(sandbox, `cache-${orderCase.label}`);
        const seen = [];
        for (const step of orderCase.sequence) {
          const cached = await cacheSkillFolder({
            cacheRoot: orderCacheRoot,
            repository: step.item.repo,
            folder: step.item.path,
            commit: step.item.commit,
            readSnapshot: async (identity) => {
              seen.push(identity.commit);
              const fixture = fixturesByCommit.get(identity.commit);
              assert.ok(fixture);
              return makeSnapshot(fixture, identity.folder);
            },
          });
          assert.equal(cached.identity.folder, NESTED_PATH);
          assert.equal(
            await readFile(join(cached.path, "SKILL.md"), "utf8"),
            step.expected.get(`${NESTED_PATH}/SKILL.md`),
          );
          assert.equal(
            await readFile(join(cached.path, "notes.txt"), "utf8"),
            step.expected.get(`${NESTED_PATH}/notes.txt`),
          );
        }
        assert.deepEqual(
          seen,
          orderCase.sequence.map((step) => step.item.commit),
        );
      },
    );
  }
});

test("changing only the root pin keeps the dot-prefixed sibling offline and separates root bytes in either order", async (t) => {
  const sandbox = await createSandbox(t, "root-pin-change");
  const fixtureV1 = buildCommitFixture(
    FIXTURE_FILES_V1,
    "synthetic v1 before root pin change",
  );
  const fixtureV2 = buildCommitFixture(
    FIXTURE_FILES_ROOT_CHANGED,
    "synthetic v2 with root skill updated",
  );
  const fixturesByCommit = new Map([
    [fixtureV1.commit, fixtureV1],
    [fixtureV2.commit, fixtureV2],
  ]);

  let tick = 0;
  const library = openBeltLibrary({
    root: join(sandbox, "library"),
    read: readForLibrary,
    now: () => new Date(Date.UTC(2027, 0, 1, 1, 0, tick++)),
  });

  const savedV1 = await library.put(
    beltText({
      name: "root-fork-base",
      version: "1.0.0",
      items: [
        skillItem("root-skill", ROOT_PATH, fixtureV1.commit),
        skillItem("nested-skill", NESTED_PATH, fixtureV1.commit),
      ],
    }),
    "saved",
  );
  const savedFork = await library.put(
    beltText({
      name: "root-fork-next",
      version: "1.1.0",
      items: [
        skillItem("root-skill", ROOT_PATH, fixtureV2.commit),
        skillItem("nested-skill", NESTED_PATH, fixtureV1.commit),
      ],
    }),
    "saved",
  );
  assert.equal(savedV1.status, "stored");
  assert.equal(savedFork.status, "stored");

  const beltV1 = parseSavedBelt(await library.get(savedV1.entry.id));
  const beltFork = parseSavedBelt(await library.get(savedFork.entry.id));
  const cacheRoot = join(sandbox, "cache");

  const readSnapshot = async (identity) => {
    const fixture = fixturesByCommit.get(identity.commit);
    assert.ok(fixture);
    return makeSnapshot(fixture, identity.folder);
  };

  // Cache nested v1 and root v1.
  const cachedNestedV1 = await cacheSkillFolder({
    cacheRoot,
    repository: beltV1.items[1].repo,
    folder: beltV1.items[1].path,
    commit: beltV1.items[1].commit,
    readSnapshot,
  });
  const cachedRootV1 = await cacheSkillFolder({
    cacheRoot,
    repository: beltV1.items[0].repo,
    folder: beltV1.items[0].path,
    commit: beltV1.items[0].commit,
    readSnapshot,
  });

  // Unchanged dot-prefixed sibling pin must reopen offline.
  const reopenedNested = await cacheSkillFolder({
    cacheRoot,
    repository: beltFork.items[1].repo,
    folder: beltFork.items[1].path,
    commit: beltFork.items[1].commit,
    readSnapshot: async (identity) => {
      assert.fail(
        `Unchanged sibling pin should reopen offline: ${identity.folder}@${identity.commit}`,
      );
    },
  });
  assert.equal(reopenedNested.path, cachedNestedV1.path);

  // Changed root pin reads v2 bytes and keeps v1 root bytes distinct.
  const cachedRootV2 = await cacheSkillFolder({
    cacheRoot,
    repository: beltFork.items[0].repo,
    folder: beltFork.items[0].path,
    commit: beltFork.items[0].commit,
    readSnapshot,
  });
  assert.notEqual(cachedRootV1.path, cachedRootV2.path);
  assert.equal(
    await readFile(join(cachedRootV1.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_V1.get("SKILL.md"),
  );
  assert.equal(
    await readFile(join(cachedRootV2.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_ROOT_CHANGED.get("SKILL.md"),
  );

  // Read changed root folders in reverse order (v2 then v1) in a fresh cache root.
  const reverseRootCache = join(sandbox, "cache-reverse");
  const reverseV2 = await cacheSkillFolder({
    cacheRoot: reverseRootCache,
    repository: beltFork.items[0].repo,
    folder: beltFork.items[0].path,
    commit: beltFork.items[0].commit,
    readSnapshot,
  });
  const reverseV1 = await cacheSkillFolder({
    cacheRoot: reverseRootCache,
    repository: beltV1.items[0].repo,
    folder: beltV1.items[0].path,
    commit: beltV1.items[0].commit,
    readSnapshot,
  });
  assert.equal(
    await readFile(join(reverseV2.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_ROOT_CHANGED.get("SKILL.md"),
  );
  assert.equal(
    await readFile(join(reverseV1.path, "SKILL.md"), "utf8"),
    FIXTURE_FILES_V1.get("SKILL.md"),
  );
});

test("invalid path spelling variants are rejected at the belt boundary and never reach the reader", async (t) => {
  const sandbox = await createSandbox(t, "invalid-spellings");
  const fixture = buildCommitFixture(
    FIXTURE_FILES_V1,
    "synthetic fixture for boundary rejection",
  );
  const libraryRoot = join(sandbox, "library");
  const cacheRoot = join(sandbox, "cache");

  const library = openBeltLibrary({
    root: libraryRoot,
    read: readForLibrary,
    now: () => new Date(Date.UTC(2027, 0, 1, 2, 0, 0)),
  });

  const invalidSpellings = [
    "",
    "./",
    "skills//x",
    "skills/./x",
    "skills/x/",
    "./skills/x",
    "/.agents/skills/nested-helper",
    ".agents/../.agents/skills/nested-helper",
    ".agents\\skills\\nested-helper",
    ".agents/skills/nested-helper/",
    "./.agents/skills/nested-helper",
    ".agents//skills/nested-helper",
  ];

  let readerCalls = 0;
  for (const spelling of invalidSpellings) {
    await t.test(`rejects ${JSON.stringify(spelling)}`, async () => {
      const text = beltText({
        name: "invalid-spelling-belt",
        version: "1.0.0",
        items: [skillItem("bad-path", spelling, fixture.commit)],
      });

      const parsed = readBelt(text, "portable");
      assert.equal(parsed.ok, false);
      assert.ok(
        parsed.problems.some((problem) => problem.field === "items[0].path"),
        `expected items[0].path problem for ${JSON.stringify(spelling)}, got ${JSON.stringify(parsed.problems)}`,
      );

      const putResult = await library.put(text, "saved");
      assert.equal(putResult.status, "invalid");

      await assert.rejects(
        () =>
          cacheSkillFolder({
            cacheRoot,
            repository: BELT_REPO,
            folder: spelling,
            commit: fixture.commit,
            readSnapshot: async () => {
              readerCalls += 1;
              assert.fail(`Reader must not be called for ${spelling}`);
            },
          }),
        { message: "Invalid folder identity" },
      );
    });
  }

  assert.equal(readerCalls, 0);
  const listing = await library.list();
  assert.deepEqual(listing.entries, []);
  assert.deepEqual(listing.unreadable, []);
  assert.deepEqual(await listDirOrEmpty(cacheRoot), []);
});
