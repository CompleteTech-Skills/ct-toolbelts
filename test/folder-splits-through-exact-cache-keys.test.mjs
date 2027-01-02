import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  comparePublicListFolderVersionSplits,
  formatPublicListFolderVersionSplits,
} from "../packages/core/src/public-list-folder-version-split.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const BELT_REPO = "github.com/example-org/shared-skills";
const CANONICAL_REPO = "example-org/shared-skills";
const ROOT_PATH = ".";
const DOTTED_PATH = ".skills/check.v1";
const NESTED_PATH = "skills/nested/audit";
const ALL_PATHS = [ROOT_PATH, DOTTED_PATH, NESTED_PATH];

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function expectedCacheKey(repository, folder, commit) {
  return createHash("sha256")
    .update(JSON.stringify([repository, folder, commit.toLowerCase()]))
    .digest("hex");
}

function makeCommitFixture(label) {
  const trees = {};
  function tree(...entries) {
    const body = Buffer.concat(
      entries.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const pickTrees = (ids) =>
    Object.fromEntries(ids.map((id) => [id, trees[id]]));

  const file = (path, contents) => ({
    path,
    kind: "file",
    executable: false,
    bytes: Buffer.from(contents),
  });

  const rootSkill = file(
    "SKILL.md",
    `---\nname: root-skill\ndescription: Root fixture ${label}\n---\nroot:${label}\n`,
  );
  const dottedSkill = file(
    "SKILL.md",
    `---\nname: dotted-skill\ndescription: Dotted fixture ${label}\n---\ndotted:${label}\n`,
  );
  const nestedSkill = file(
    "SKILL.md",
    `---\nname: nested-skill\ndescription: Nested fixture ${label}\n---\nnested:${label}\n`,
  );

  const dottedCheckTree = tree([
    "100644",
    "SKILL.md",
    objectId("blob", dottedSkill.bytes),
  ]);
  const dottedParentTree = tree(["40000", "check.v1", dottedCheckTree]);

  const nestedAuditTree = tree([
    "100644",
    "SKILL.md",
    objectId("blob", nestedSkill.bytes),
  ]);
  const nestedParentTree = tree(["40000", "audit", nestedAuditTree]);
  const skillsTree = tree(["40000", "nested", nestedParentTree]);

  const rootTree = tree(
    ["40000", ".skills", dottedParentTree],
    ["100644", "SKILL.md", objectId("blob", rootSkill.bytes)],
    ["40000", "skills", skillsTree],
  );

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic fixture ${label}\n`,
  );
  const commit = objectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const snapshots = new Map([
    [
      ROOT_PATH,
      {
        repository: BELT_REPO,
        folder: ROOT_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([
            rootTree,
            dottedParentTree,
            dottedCheckTree,
            skillsTree,
            nestedParentTree,
            nestedAuditTree,
          ]),
        },
        entries: [
          rootSkill,
          file(".skills/check.v1/SKILL.md", dottedSkill.bytes),
          file("skills/nested/audit/SKILL.md", nestedSkill.bytes),
        ],
      },
    ],
    [
      DOTTED_PATH,
      {
        repository: BELT_REPO,
        folder: DOTTED_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, dottedParentTree, dottedCheckTree]),
        },
        entries: [dottedSkill],
      },
    ],
    [
      NESTED_PATH,
      {
        repository: BELT_REPO,
        folder: NESTED_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([
            rootTree,
            skillsTree,
            nestedParentTree,
            nestedAuditTree,
          ]),
        },
        entries: [nestedSkill],
      },
    ],
  ]);

  const skillBytesByPath = new Map([
    [ROOT_PATH, rootSkill.bytes],
    [DOTTED_PATH, dottedSkill.bytes],
    [NESTED_PATH, nestedSkill.bytes],
  ]);

  return { commit, snapshots, skillBytesByPath };
}

function portableBeltYaml(name, items) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "description: Synthetic belt for folder split cache key verification.",
    "license: CC-BY-4.0",
    "tasks:",
    "  - verify folder split keys",
    "category: testing-and-quality",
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

function parsePortableBeltOrThrow(text, expectedPins) {
  const parsed = readBelt(text, "portable");
  assert.equal(
    parsed.ok,
    true,
    parsed.ok
      ? ""
      : parsed.problems.map((p) => `${p.field}: ${p.message}`).join("\n"),
  );
  assert.equal(parsed.belt.items.length, expectedPins.length);
  for (let i = 0; i < expectedPins.length; i += 1) {
    const item = parsed.belt.items[i];
    const expected = expectedPins[i];
    assert.equal(item.kind, "skill");
    assert.equal(item.repo, expected.repo);
    assert.equal(item.path, expected.path);
    assert.equal(item.commit, expected.commit);
  }
  return text;
}

function buildListOrThrow(files) {
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return built.text;
}

function makeBeltFiles(pinsA, pinsB) {
  const itemsA = [
    {
      name: "root-skill",
      repo: BELT_REPO,
      path: ROOT_PATH,
      commit: pinsA.root,
    },
    {
      name: "dotted-skill",
      repo: BELT_REPO,
      path: DOTTED_PATH,
      commit: pinsA.dotted,
    },
    {
      name: "nested-skill",
      repo: BELT_REPO,
      path: NESTED_PATH,
      commit: pinsA.nested,
    },
  ];
  const itemsB = [
    {
      name: "root-skill",
      repo: BELT_REPO,
      path: ROOT_PATH,
      commit: pinsB.root,
    },
    {
      name: "dotted-skill",
      repo: BELT_REPO,
      path: DOTTED_PATH,
      commit: pinsB.dotted,
    },
    {
      name: "nested-skill",
      repo: BELT_REPO,
      path: NESTED_PATH,
      commit: pinsB.nested,
    },
  ];
  return [
    {
      name: "belt-a.yaml",
      text: parsePortableBeltOrThrow(
        portableBeltYaml("belt-a", itemsA),
        itemsA,
      ),
    },
    {
      name: "belt-b.yaml",
      text: parsePortableBeltOrThrow(
        portableBeltYaml("belt-b", itemsB),
        itemsB,
      ),
    },
  ];
}

function collectReportIdentities(report) {
  const seen = new Set();
  const out = [];
  for (const group of [
    ...report.newlySplit,
    ...report.stillSplit,
    ...report.reunited,
  ]) {
    for (const commit of new Set([
      ...group.beforeCommits,
      ...group.afterCommits,
    ])) {
      const id = JSON.stringify([group.repo, group.path, commit]);
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ repo: group.repo, path: group.path, commit });
    }
  }
  return out;
}

test("folder version splits survive from readBelt to exact cache keys and offline hits", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-splits-cache-keys-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const fixtureA = makeCommitFixture("pin-a");
  const fixtureB = makeCommitFixture("pin-b");
  assert.notEqual(fixtureA.commit, fixtureB.commit);

  const fixturesByCommit = new Map([
    [fixtureA.commit, fixtureA],
    [fixtureB.commit, fixtureB],
  ]);

  const listAlignedA = buildListOrThrow(
    makeBeltFiles(
      {
        root: fixtureA.commit,
        dotted: fixtureA.commit,
        nested: fixtureA.commit,
      },
      {
        root: fixtureA.commit,
        dotted: fixtureA.commit,
        nested: fixtureA.commit,
      },
    ),
  );
  const listAllSplit = buildListOrThrow(
    makeBeltFiles(
      {
        root: fixtureA.commit,
        dotted: fixtureA.commit,
        nested: fixtureA.commit,
      },
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureB.commit,
      },
    ),
  );
  const listRootReunited = buildListOrThrow(
    makeBeltFiles(
      {
        root: fixtureB.commit,
        dotted: fixtureA.commit,
        nested: fixtureA.commit,
      },
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureB.commit,
      },
    ),
  );
  const listDottedReunited = buildListOrThrow(
    makeBeltFiles(
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureA.commit,
      },
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureB.commit,
      },
    ),
  );
  const listAllReunited = buildListOrThrow(
    makeBeltFiles(
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureB.commit,
      },
      {
        root: fixtureB.commit,
        dotted: fixtureB.commit,
        nested: fixtureB.commit,
      },
    ),
  );

  // Warm the cache from the split list and record every fixture reader call.
  const readerCalls = [];
  const cachedByKey = new Map();
  const parsedSplitList = JSON.parse(listAllSplit);
  for (const entry of parsedSplitList.belts) {
    for (const item of entry.belt.items) {
      assert.equal(item.kind, "skill");
      const cached = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          readerCalls.push(identity);
          const fixture = fixturesByCommit.get(identity.commit);
          assert.ok(fixture, `Unexpected commit ${identity.commit}`);
          const snapshot = fixture.snapshots.get(identity.folder);
          assert.ok(snapshot, `Unexpected folder ${identity.folder}`);
          return snapshot;
        },
      });
      const key = expectedCacheKey(CANONICAL_REPO, item.path, item.commit);
      assert.deepEqual(cached.identity, {
        repository: CANONICAL_REPO,
        folder: item.path,
        commit: item.commit,
      });
      cachedByKey.set(key, cached);
    }
  }

  // Exactly 3 paths * 2 commits = 6 distinct fixture reader calls.
  assert.equal(readerCalls.length, 6);
  const readerCallIds = readerCalls.map((call) =>
    JSON.stringify([call.repository, call.folder, call.commit]),
  );
  assert.equal(new Set(readerCallIds).size, 6);

  // Publication slot files in cacheRoot match the exact SHA-256 cache keys.
  const rootEntries = await readdir(cacheRoot);
  const expectedKeys = ALL_PATHS.flatMap((path) => [
    expectedCacheKey(CANONICAL_REPO, path, fixtureA.commit),
    expectedCacheKey(CANONICAL_REPO, path, fixtureB.commit),
  ]);
  for (const key of expectedKeys) {
    assert.ok(rootEntries.includes(key), `Missing publication key ${key}`);
    const record = await readFile(join(cacheRoot, key), "utf8");
    assert.ok(record.startsWith(`${key} `));
  }

  // Identical pins across different paths still retrieve distinct bytes and paths.
  for (const fixture of [fixtureA, fixtureB]) {
    const cachedPaths = [];
    const skillContents = [];
    for (const path of ALL_PATHS) {
      const key = expectedCacheKey(CANONICAL_REPO, path, fixture.commit);
      const cached = cachedByKey.get(key);
      assert.ok(cached);
      const skillBytes = await readFile(join(cached.path, "SKILL.md"));
      assert.deepEqual(skillBytes, fixture.skillBytesByPath.get(path));
      cachedPaths.push(cached.path);
      skillContents.push(skillBytes.toString("utf8"));
    }
    assert.equal(new Set(cachedPaths).size, 3);
    assert.equal(new Set(skillContents).size, 3);
  }

  // Compare each step transition and verify offline cache hits for every reported pin.
  const stepNewlySplit = comparePublicListFolderVersionSplits(
    listAlignedA,
    listAllSplit,
  );
  assert.deepEqual(
    stepNewlySplit.newlySplit.map((g) => g.path),
    [ROOT_PATH, DOTTED_PATH, NESTED_PATH],
  );
  assert.equal(stepNewlySplit.stillSplit.length, 0);
  assert.equal(stepNewlySplit.reunited.length, 0);

  const stepRootReunited = comparePublicListFolderVersionSplits(
    listAllSplit,
    listRootReunited,
  );
  assert.equal(stepRootReunited.newlySplit.length, 0);
  assert.deepEqual(
    stepRootReunited.reunited.map((g) => g.path),
    [ROOT_PATH],
  );
  assert.deepEqual(
    stepRootReunited.stillSplit.map((g) => g.path),
    [DOTTED_PATH, NESTED_PATH],
  );

  const stepDottedReunited = comparePublicListFolderVersionSplits(
    listRootReunited,
    listDottedReunited,
  );
  assert.equal(stepDottedReunited.newlySplit.length, 0);
  assert.deepEqual(
    stepDottedReunited.reunited.map((g) => g.path),
    [DOTTED_PATH],
  );
  assert.deepEqual(
    stepDottedReunited.stillSplit.map((g) => g.path),
    [NESTED_PATH],
  );

  const stepAllReunited = comparePublicListFolderVersionSplits(
    listDottedReunited,
    listAllReunited,
  );
  assert.equal(stepAllReunited.newlySplit.length, 0);
  assert.equal(stepAllReunited.stillSplit.length, 0);
  assert.deepEqual(
    stepAllReunited.reunited.map((g) => g.path),
    [NESTED_PATH],
  );

  const formatted = formatPublicListFolderVersionSplits(stepRootReunited);
  assert.match(formatted, /Reunited \(1\):/);
  assert.match(formatted, /Still split \(2\):/);
  assert.ok(formatted.includes(`(${ROOT_PATH})`));
  assert.ok(formatted.includes(`(${DOTTED_PATH})`));
  assert.ok(formatted.includes(`(${NESTED_PATH})`));
  assert.match(formatted, /informational only/);

  const offlineIdentities = [
    ...collectReportIdentities(stepNewlySplit),
    ...collectReportIdentities(stepRootReunited),
    ...collectReportIdentities(stepDottedReunited),
    ...collectReportIdentities(stepAllReunited),
  ];
  assert.ok(offlineIdentities.length >= 6);

  let offlineReaderCalls = 0;
  for (const ref of offlineIdentities) {
    const cached = await cacheSkillFolder({
      repository: ref.repo,
      folder: ref.path,
      commit: ref.commit,
      cacheRoot,
      readSnapshot: async () => {
        offlineReaderCalls += 1;
        throw new Error(
          `Expected offline cache hit for ${ref.path}@${ref.commit}`,
        );
      },
    });
    assert.deepEqual(cached.identity, {
      repository: CANONICAL_REPO,
      folder: ref.path,
      commit: ref.commit,
    });
    const expectedFixture = fixturesByCommit.get(ref.commit);
    const actualBytes = await readFile(join(cached.path, "SKILL.md"));
    assert.deepEqual(
      actualBytes,
      expectedFixture.skillBytesByPath.get(ref.path),
    );
  }
  assert.equal(offlineReaderCalls, 0);
});

test("ordinary invalid separator spellings are rejected by both readBelt and cacheSkillFolder", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-splits-invalid-sep-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = await realpath(temporary);

  const fixture = makeCommitFixture("invalid-control");
  const invalidPaths = [
    "./",
    "skills//nested/audit",
    "skills/./nested/audit",
    "skills/nested/audit/",
    "./skills/nested/audit",
    "/skills/nested/audit",
    "skills\\nested\\audit",
  ];

  for (const badPath of invalidPaths) {
    const beltText = portableBeltYaml("invalid-sep", [
      {
        name: "bad-skill",
        repo: BELT_REPO,
        path: badPath,
        commit: fixture.commit,
      },
    ]);
    const parsed = readBelt(beltText, "portable");
    assert.equal(
      parsed.ok,
      false,
      `Expected readBelt to reject invalid separator spelling: ${JSON.stringify(badPath)}`,
    );

    let readerCalls = 0;
    await assert.rejects(
      () =>
        cacheSkillFolder({
          repository: BELT_REPO,
          folder: badPath,
          commit: fixture.commit,
          cacheRoot,
          readSnapshot: async () => {
            readerCalls += 1;
            throw new Error("readSnapshot must not run for invalid folder");
          },
        }),
      /Invalid folder identity/,
      `Expected cacheSkillFolder to reject invalid separator spelling: ${JSON.stringify(badPath)}`,
    );
    assert.equal(readerCalls, 0);
  }

  assert.deepEqual(await readdir(cacheRoot), []);
});
