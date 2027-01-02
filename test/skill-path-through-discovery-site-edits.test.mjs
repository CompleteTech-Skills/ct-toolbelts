import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
  readBeltFolder,
} from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  comparePublicListDiscoverySiteChanges,
  formatPublicListDiscoverySiteChanges,
} from "../packages/core/src/public-list-discovery-site-changes.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/path-discovery-skills";
const REPO_OWNER = "example-org";
const CANONICAL_REPO = "example-org/path-discovery-skills";

const ROOT_PATH = ".";
const DOTTED_CHILD_PATH = "skills/.dotted-child";
const GROUP_A_SHARED_PATH = "group-a/shared";
const GROUP_B_SHARED_PATH = "group-b/shared";
const MOVED_SHARED_PATH = "moved/shared";

function objectId(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function fileEntry(entryPath, contents, executable = false) {
  return {
    path: entryPath,
    kind: "file",
    executable,
    bytes: Buffer.from(contents, "utf8"),
  };
}

function makeRepoFixture() {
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

  function pickTrees(ids) {
    return Object.fromEntries(ids.map((id) => [id, trees[id]]));
  }

  const rootSkill = fileEntry(
    "SKILL.md",
    "---\nname: root-skill\ndescription: Root fixture skill\n---\n",
  );
  const dottedEntries = [
    fileEntry(
      "SKILL.md",
      "---\nname: dotted-child\ndescription: Dotted child fixture skill\n---\n",
    ),
    fileEntry("notes.txt", "Dotted child notes\n"),
  ];
  const groupAEntries = [
    fileEntry(
      "SKILL.md",
      "---\nname: shared-a\ndescription: Group A shared skill\n---\n",
    ),
    fileEntry("origin.txt", "origin: group-a/shared\n"),
  ];
  const groupBEntries = [
    fileEntry(
      "SKILL.md",
      "---\nname: shared-b\ndescription: Group B shared skill\n---\n",
    ),
    fileEntry("origin.txt", "origin: group-b/shared\n"),
  ];
  // Identical bytes to group-b/shared to prove a real folder move is keyed by
  // exact folder path rather than content or final segment.
  const movedEntries = [
    fileEntry(
      "SKILL.md",
      "---\nname: shared-b\ndescription: Group B shared skill\n---\n",
    ),
    fileEntry("origin.txt", "origin: group-b/shared\n"),
  ];

  const dottedTree = tree(
    ["100644", "SKILL.md", objectId("blob", dottedEntries[0].bytes)],
    ["100644", "notes.txt", objectId("blob", dottedEntries[1].bytes)],
  );
  const skillsTree = tree(["40000", ".dotted-child", dottedTree]);

  const groupASharedTree = tree(
    ["100644", "SKILL.md", objectId("blob", groupAEntries[0].bytes)],
    ["100644", "origin.txt", objectId("blob", groupAEntries[1].bytes)],
  );
  const groupATree = tree(["40000", "shared", groupASharedTree]);

  const groupBSharedTree = tree(
    ["100644", "SKILL.md", objectId("blob", groupBEntries[0].bytes)],
    ["100644", "origin.txt", objectId("blob", groupBEntries[1].bytes)],
  );
  const groupBTree = tree(["40000", "shared", groupBSharedTree]);

  const movedSharedTree = tree(
    ["100644", "SKILL.md", objectId("blob", movedEntries[0].bytes)],
    ["100644", "origin.txt", objectId("blob", movedEntries[1].bytes)],
  );
  const movedTree = tree(["40000", "shared", movedSharedTree]);

  const rootTree = tree(
    ["100644", "SKILL.md", objectId("blob", rootSkill.bytes)],
    ["40000", "group-a", groupATree],
    ["40000", "group-b", groupBTree],
    ["40000", "moved", movedTree],
    ["40000", "skills", skillsTree],
  );

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor ${author}\ncommitter ${author}\n\nsynthetic path discovery fixture\n`,
  );
  const commit = objectId("commit", commitBody);
  const commitBase64 = commitBody.toString("base64");

  const prefixEntries = (prefix, entries) =>
    entries.map((entry) => ({
      ...entry,
      path: `${prefix}/${entry.path}`,
    }));

  const rootEntries = [
    rootSkill,
    ...prefixEntries(DOTTED_CHILD_PATH, dottedEntries),
    ...prefixEntries(GROUP_A_SHARED_PATH, groupAEntries),
    ...prefixEntries(GROUP_B_SHARED_PATH, groupBEntries),
    ...prefixEntries(MOVED_SHARED_PATH, movedEntries),
  ];

  const snapshots = new Map([
    [
      ROOT_PATH,
      {
        repository: REPO,
        folder: ROOT_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([
            rootTree,
            skillsTree,
            dottedTree,
            groupATree,
            groupASharedTree,
            groupBTree,
            groupBSharedTree,
            movedTree,
            movedSharedTree,
          ]),
        },
        entries: rootEntries,
      },
    ],
    [
      DOTTED_CHILD_PATH,
      {
        repository: REPO,
        folder: DOTTED_CHILD_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, skillsTree, dottedTree]),
        },
        entries: dottedEntries,
      },
    ],
    [
      GROUP_A_SHARED_PATH,
      {
        repository: REPO,
        folder: GROUP_A_SHARED_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, groupATree, groupASharedTree]),
        },
        entries: groupAEntries,
      },
    ],
    [
      GROUP_B_SHARED_PATH,
      {
        repository: REPO,
        folder: GROUP_B_SHARED_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, groupBTree, groupBSharedTree]),
        },
        entries: groupBEntries,
      },
    ],
    [
      MOVED_SHARED_PATH,
      {
        repository: REPO,
        folder: MOVED_SHARED_PATH,
        commit,
        complete: true,
        git: {
          commit: commitBase64,
          trees: pickTrees([rootTree, movedTree, movedSharedTree]),
        },
        entries: movedEntries,
      },
    ],
  ]);

  return { commit, snapshots };
}

function beltYaml({ name, version = "1.0.0", skills }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt for discovery site edits.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - verify cached skill paths",
    "category: testing-and-quality",
    "items:",
  ];
  for (const skill of skills) {
    lines.push(
      "  - kind: skill",
      `    name: ${skill.name}`,
      `    repo: ${skill.repo}`,
      `    path: ${JSON.stringify(skill.path)}`,
      `    commit: ${skill.commit}`,
    );
    if (skill.foundOn !== undefined) {
      lines.push(
        "    found_on:",
        ...skill.foundOn.map((site) => `      - ${site}`),
      );
    }
  }
  return `${lines.join("\n")}\n`;
}

async function createTempDir(t, prefix) {
  const temporary = await mkdtemp(path.join(os.tmpdir(), prefix));
  const resolved = await realpath(temporary);
  t.after(() => rm(resolved, { recursive: true, force: true }));
  return resolved;
}

async function buildPublicList(t, label, belts) {
  const root = await createTempDir(t, `skill-path-discovery-${label}-`);
  const beltsFolder = path.join(root, "belts");
  await mkdir(beltsFolder);
  for (const [fileName, text] of Object.entries(belts)) {
    await writeFile(path.join(beltsFolder, fileName), text, "utf8");
  }
  const files = await readBeltFolder(beltsFolder);
  const built = buildBeltList(files);
  assert.equal(
    built.ok,
    true,
    built.ok
      ? ""
      : built.problems.map((p) => `${p.file}: ${p.message}`).join("\n"),
  );
  return { ...built, beltsFolder };
}

function readSkillPairs(beltText) {
  const parsed = readBelt(beltText, "portable");
  assert.equal(parsed.ok, true);
  return parsed.belt.items
    .filter((item) => item.kind === "skill")
    .map((item) => ({
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
      foundOn: item.found_on,
    }));
}

test("discovery found_on edit preserves exact repo/path pairs and reopens cached folders without new snapshots", async (t) => {
  const { commit, snapshots } = makeRepoFixture();
  const cacheRoot = await createTempDir(t, "skill-path-discovery-cache-");

  const initialSkills = [
    {
      name: "root-skill",
      repo: REPO,
      path: ROOT_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
    {
      name: "dotted-child",
      repo: REPO,
      path: DOTTED_CHILD_PATH,
      commit,
      foundOn: ["catalog.example", "skills.example"],
    },
    {
      name: "shared-a",
      repo: REPO,
      path: GROUP_A_SHARED_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
    {
      name: "shared-b",
      repo: REPO,
      path: GROUP_B_SHARED_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
  ];

  // Only found_on changes for the dotted child; repo, path, and commit stay identical.
  const revisedSkills = initialSkills.map((skill) =>
    skill.path === DOTTED_CHILD_PATH
      ? { ...skill, foundOn: ["skills.example", "registry.example"] }
      : skill,
  );

  const beforeYaml = beltYaml({ name: "path-check", skills: initialSkills });
  const afterYaml = beltYaml({ name: "path-check", skills: revisedSkills });

  const beforeList = await buildPublicList(t, "before", {
    "path-check.yaml": beforeYaml,
  });
  const afterList = await buildPublicList(t, "after", {
    "path-check.yaml": afterYaml,
  });

  assert.equal(isListCurrent(beforeList.text, afterList.text), false);

  const originalPairs = readSkillPairs(beforeYaml).map((s) => [s.repo, s.path]);
  const revisedPairs = readSkillPairs(afterYaml).map((s) => [s.repo, s.path]);
  assert.deepEqual(revisedPairs, originalPairs);
  assert.deepEqual(originalPairs, [
    [REPO, ROOT_PATH],
    [REPO, DOTTED_CHILD_PATH],
    [REPO, GROUP_A_SHARED_PATH],
    [REPO, GROUP_B_SHARED_PATH],
  ]);

  const report = comparePublicListDiscoverySiteChanges(
    beforeList.text,
    afterList.text,
  );
  assert.equal(report.addedSkills.length, 0);
  assert.equal(report.removedSkills.length, 0);
  assert.equal(report.clearedAttribution.length, 0);
  assert.equal(report.reorderedOnly.length, 0);
  assert.equal(report.unchangedCount, 3);
  assert.equal(report.changedAttribution.length, 1);

  const [changed] = report.changedAttribution;
  assert.equal(changed.beltName, "path-check");
  assert.equal(changed.repo, REPO);
  assert.equal(changed.repoOwner, REPO_OWNER);
  assert.equal(changed.path, DOTTED_CHILD_PATH);
  assert.equal(changed.pinChanged, false);
  assert.deepEqual(changed.addedSites, ["registry.example"]);
  assert.deepEqual(changed.removedSites, ["catalog.example"]);

  assert.ok(
    originalPairs.some(
      ([repo, skillPath]) =>
        repo === changed.repo && skillPath === changed.path,
    ),
  );

  const formatted = formatPublicListDiscoverySiteChanges(report);
  assert.match(formatted, /Changed found_on attribution \(1\):/);
  assert.match(formatted, /pin unchanged/);
  assert.match(formatted, /distinct from repository owner/);

  // Populate the exact-folder cache from the original belt document references.
  const initialLookups = [];
  const cachedByPath = new Map();
  for (const skill of readSkillPairs(beforeYaml)) {
    const cached = await cacheSkillFolder({
      repository: skill.repo,
      folder: skill.path,
      commit: skill.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        initialLookups.push(identity.folder);
        const snap = snapshots.get(identity.folder);
        assert.ok(snap, `Missing fixture snapshot for ${identity.folder}`);
        return snap;
      },
    });
    assert.deepEqual(cached.identity, {
      repository: CANONICAL_REPO,
      folder: skill.path,
      commit,
    });
    cachedByPath.set(skill.path, cached);
  }

  assert.deepEqual(initialLookups, [
    ROOT_PATH,
    DOTTED_CHILD_PATH,
    GROUP_A_SHARED_PATH,
    GROUP_B_SHARED_PATH,
  ]);
  assert.equal(new Set([...cachedByPath.values()].map((c) => c.path)).size, 4);

  // Confirm the two distinct folders with the same final segment hold distinct bytes.
  const originA = await readFile(
    path.join(cachedByPath.get(GROUP_A_SHARED_PATH).path, "origin.txt"),
    "utf8",
  );
  const originB = await readFile(
    path.join(cachedByPath.get(GROUP_B_SHARED_PATH).path, "origin.txt"),
    "utf8",
  );
  assert.equal(originA, "origin: group-a/shared\n");
  assert.equal(originB, "origin: group-b/shared\n");

  // Reopen every cache entry using the revised belt references; no new snapshot may be requested.
  const revisedLookups = [];
  for (const skill of readSkillPairs(afterYaml)) {
    const reopened = await cacheSkillFolder({
      repository: skill.repo,
      folder: skill.path,
      commit: skill.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        revisedLookups.push(identity.folder);
        assert.fail(`Unexpected snapshot lookup for ${identity.folder}`);
      },
    });
    const original = cachedByPath.get(skill.path);
    assert.equal(reopened.path, original.path);
    assert.deepEqual(reopened.files, original.files);
    assert.deepEqual(reopened.identity, original.identity);
  }
  assert.deepEqual(revisedLookups, []);
});

test("real folder move requires its own snapshot lookup even at the same commit and final segment", async (t) => {
  const { commit, snapshots } = makeRepoFixture();
  const cacheRoot = await createTempDir(t, "skill-path-move-cache-");

  const initialSkills = [
    {
      name: "root-skill",
      repo: REPO,
      path: ROOT_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
    {
      name: "dotted-child",
      repo: REPO,
      path: DOTTED_CHILD_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
    {
      name: "shared-a",
      repo: REPO,
      path: GROUP_A_SHARED_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
    {
      name: "shared-b",
      repo: REPO,
      path: GROUP_B_SHARED_PATH,
      commit,
      foundOn: ["catalog.example"],
    },
  ];

  const movedSkills = initialSkills.map((skill) =>
    skill.path === GROUP_B_SHARED_PATH
      ? { ...skill, path: MOVED_SHARED_PATH }
      : skill,
  );

  const beforeYaml = beltYaml({ name: "move-check", skills: initialSkills });
  const afterYaml = beltYaml({ name: "move-check", skills: movedSkills });

  const beforeList = await buildPublicList(t, "move-before", {
    "move-check.yaml": beforeYaml,
  });
  const afterList = await buildPublicList(t, "move-after", {
    "move-check.yaml": afterYaml,
  });

  const report = comparePublicListDiscoverySiteChanges(
    beforeList.text,
    afterList.text,
  );
  assert.equal(report.changedAttribution.length, 0);
  assert.equal(report.clearedAttribution.length, 0);
  assert.equal(report.reorderedOnly.length, 0);
  assert.equal(report.unchangedCount, 3);
  assert.deepEqual(
    report.removedSkills.map((c) => [c.repo, c.path]),
    [[REPO, GROUP_B_SHARED_PATH]],
  );
  assert.deepEqual(
    report.addedSkills.map((c) => [c.repo, c.path]),
    [[REPO, MOVED_SHARED_PATH]],
  );

  const cachedByPath = new Map();
  for (const skill of readSkillPairs(beforeYaml)) {
    const cached = await cacheSkillFolder({
      repository: skill.repo,
      folder: skill.path,
      commit: skill.commit,
      cacheRoot,
      readSnapshot: async (identity) => snapshots.get(identity.folder),
    });
    cachedByPath.set(skill.path, cached);
  }

  // Reopening after the real move hits the cache for unchanged folders and
  // performs exactly one new snapshot lookup for moved/shared.
  const moveLookups = [];
  const movedCached = new Map();
  for (const skill of readSkillPairs(afterYaml)) {
    const cached = await cacheSkillFolder({
      repository: skill.repo,
      folder: skill.path,
      commit: skill.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        moveLookups.push(identity.folder);
        return snapshots.get(identity.folder);
      },
    });
    movedCached.set(skill.path, cached);
  }

  assert.deepEqual(moveLookups, [MOVED_SHARED_PATH]);
  assert.notEqual(
    movedCached.get(MOVED_SHARED_PATH).path,
    cachedByPath.get(GROUP_B_SHARED_PATH).path,
  );

  // Reopening the moved folder again is now a cache hit.
  await cacheSkillFolder({
    repository: REPO,
    folder: MOVED_SHARED_PATH,
    commit,
    cacheRoot,
    readSnapshot: async (identity) => {
      assert.fail(`Unexpected second lookup for ${identity.folder}`);
    },
  });
});
