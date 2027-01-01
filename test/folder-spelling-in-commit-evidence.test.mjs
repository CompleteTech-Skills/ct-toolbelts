import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import test from "node:test";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { summarizeMembershipFolderCoverage } from "../packages/core/src/membership-folder-coverage.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const repository = "example-org/shared-skills";
const paths = {
  root: ".",
  guide: "skills/guide",
  extra: "skills/guide-extra",
  nested: "skills/team/guide",
  dotted: "skills/.draft/Guide_v2",
  limit: "skills/long-".padEnd(240, "x"),
};
const sortedPaths = Object.values(paths).sort();
const tool = {
  kind: "tool",
  server: "fixture-tools",
  package: "npm:fixture-tools@1.0.0",
  tools: [{ name: "inspect", fingerprint: `sha256:${"0".repeat(64)}` }],
};

function skill(name, commit) {
  return {
    kind: "skill",
    name,
    repo: `github.com/${repository}`,
    path: paths[name],
    commit,
  };
}

function beltText(items, version) {
  return JSON.stringify({ format_version: 1, name: "shared", version, items });
}

function objectId(type, bytes) {
  return createHash("sha1")
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest();
}

// All folders, including the root and its descendants, share a single Git tree.
function revision(files, parent) {
  const root = new Map();
  for (const [path, bytes] of Object.entries(files)) {
    const segments = path.split("/");
    const filename = segments.pop();
    let directory = root;
    for (const segment of segments) {
      // Git sorts a directory as if its name ended in a slash.
      const key = `${segment}/`;
      if (!directory.has(key)) directory.set(key, new Map());
      directory = directory.get(key);
    }
    directory.set(filename, bytes);
  }

  const trees = {};
  function tree(directory) {
    const body = Buffer.concat(
      [...directory.keys()].sort().flatMap((key) => {
        const value = directory.get(key);
        return key.endsWith("/")
          ? [Buffer.from(`40000 ${key.slice(0, -1)}\0`), tree(value)]
          : [Buffer.from(`100644 ${key}\0`), objectId("blob", value)];
      }),
    );
    const id = objectId("tree", body);
    trees[id.toString("hex")] = body.toString("base64");
    return id;
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const parentLine = parent ? `parent ${parent}\n` : "";
  const body = Buffer.from(
    `tree ${tree(root).toString("hex")}\n${parentLine}author ${author}\ncommitter ${author}\n\nShared skills\n`,
  );
  const commit = objectId("commit", body).toString("hex");
  return {
    commit,
    snapshot(folder) {
      const prefix = folder === "." ? "" : `${folder}/`;
      return {
        repository,
        folder,
        commit,
        complete: true,
        git: { commit: body.toString("base64"), trees },
        entries: Object.entries(files)
          .filter(([path]) => path.startsWith(prefix))
          .map(([path, bytes]) => ({
            path: path.slice(prefix.length),
            kind: "file",
            executable: false,
            bytes,
          })),
      };
    },
  };
}

const offline = { status: "unknown", reason: "offline" };

async function review({ items, version }, answers) {
  const parsed = readBelt(beltText(items, version), "portable");
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  assert.deepEqual(parsed.belt.items, items);

  const calls = [];
  const evidence = await collectBeltCommitEvidence(
    parsed.belt.items,
    async (repo, commit) => {
      calls.push([repo, commit]);
      return { ...answers[commit] };
    },
  );
  const skills = [];
  for (const [index, { kind, ...item }] of items.entries()) {
    if (kind !== "skill") continue;
    skills.push({
      ...item,
      index,
      repository,
      fullCommit: item.commit,
      membership: answers[item.commit],
    });
  }
  const groups = Object.entries(answers).map(([commit, membership]) => ({
    repository,
    commit,
    membership,
    skillCount: skills.filter((skill) => skill.commit === commit).length,
  }));
  assert.deepEqual(
    calls,
    groups.map((group) => [repository, group.commit]),
  );
  const unknownCount = skills.filter(
    (skill) => skill.membership.status === "unknown",
  ).length;
  const counts = {
    memberCount: skills.length - unknownCount,
    notMemberCount: 0,
    unknownCount,
  };
  const status = unknownCount ? "unknown" : "all-members";
  assert.deepEqual(evidence, {
    status,
    checkedGroups: groups.length,
    groups,
    skills,
    ...counts,
  });

  const { folders, ...totals } = summarizeMembershipFolderCoverage(evidence);
  assert.deepEqual(totals, {
    overallStatus: status,
    checkedGroupCount: groups.length,
    folderCount: skills.length,
    skillCount: skills.length,
    ...counts,
    unknownReasons: unknownCount
      ? [
          {
            reason: "offline",
            folderCount: unknownCount,
            skillCount: unknownCount,
            groupCount: groups.filter(
              (group) => group.membership.status === "unknown",
            ).length,
          },
        ]
      : [],
  });
  assert.deepEqual(
    folders.map((folder) => folder.path),
    sortedPaths,
  );
  for (const folder of folders) {
    const { index, name, commit, membership } = skills.find(
      (skill) => skill.path === folder.path,
    );
    const { status, ...details } = membership;
    const ref = { index, name, commit, fullCommit: commit };
    const revision = {
      fullCommit: commit,
      ...details,
      indices: [index],
      skills: [ref],
    };
    assert.deepEqual(folder, {
      repository,
      path: paths[name],
      indices: [index],
      skillCount: 1,
      revisionCount: 1,
      hasMultipleRevisions: false,
      memberCount: status === "member" ? 1 : 0,
      unknownCount: status === "unknown" ? 1 : 0,
      notMemberCount: 0,
      members: status === "member" ? [revision] : [],
      unknowns: status === "unknown" ? [revision] : [],
      notMembers: [],
    });
  }
  return folders;
}

test("one branch check preserves each folder and belt position through a pin change and offline reuse", async (t) => {
  const cacheRoot = await realpath(
    await mkdtemp(join(tmpdir(), "belt-folders-")),
  );
  t.after(() => rm(cacheRoot, { recursive: true, force: true }));
  const originalFiles = {};
  for (const [name, folder] of Object.entries(paths)) {
    originalFiles[posix.join(folder, "SKILL.md")] = Buffer.from(`# ${name}\n`);
  }
  const revisedFiles = {
    ...originalFiles,
    "skills/guide/SKILL.md": Buffer.from("# revised guide\n"),
  };
  const first = revision(originalFiles);
  const second = revision(revisedFiles, first.commit);
  assert.notEqual(first.commit, second.commit);

  const { root, guide, extra, nested, dotted, limit } = Object.fromEntries(
    Object.keys(paths).map((name) => [name, skill(name, first.commit)]),
  );
  const original = {
    version: "1.0.0",
    items: [extra, tool, root, dotted, guide, limit, nested],
  };
  const repinned = { ...guide, commit: second.commit };
  const updated = {
    version: "1.1.0",
    items: [repinned, nested, limit, tool, extra, root, dotted],
  };
  const member = { status: "member", branch: "main", tip: second.commit };
  const reads = [];
  async function readSnapshot(identity) {
    reads.push(identity);
    const source = [first, second].find(
      ({ commit }) => commit === identity.commit,
    );
    return source.snapshot(identity.folder);
  }

  async function checkFiles(belt, answers, reader) {
    const folders = await review(belt, answers);
    const locations = new Map();
    for (const folder of folders) {
      const [revision] = [...folder.members, ...folder.unknowns];
      const item = belt.items[revision.skills[0].index];
      const cached = await cacheSkillFolder({
        repository: folder.repository,
        folder: folder.path,
        commit: revision.fullCommit,
        cacheRoot,
        readSnapshot: reader,
      });
      assert.deepEqual(cached.identity, {
        repository,
        folder: item.path,
        commit: item.commit,
      });
      const files = item.commit === first.commit ? originalFiles : revisedFiles;
      const expected =
        item.path === "."
          ? files
          : { "SKILL.md": files[`${item.path}/SKILL.md`] };
      assert.deepEqual(cached.files, Object.keys(expected).sort());
      for (const [path, bytes] of Object.entries(expected)) {
        assert.deepEqual(
          await readFile(join(cached.path, ...path.split("/"))),
          bytes,
          path,
        );
      }
      locations.set(item.path, cached.path);
    }
    assert.equal(new Set(locations.values()).size, sortedPaths.length);
    return locations;
  }

  const before = await checkFiles(
    original,
    { [first.commit]: member },
    readSnapshot,
  );
  assert.deepEqual(
    reads,
    sortedPaths.map((folder) => ({ repository, folder, commit: first.commit })),
  );

  reads.length = 0;
  const after = await checkFiles(
    updated,
    { [second.commit]: member, [first.commit]: offline },
    readSnapshot,
  );
  assert.deepEqual(reads, [
    { repository, folder: paths.guide, commit: second.commit },
  ]);
  for (const [path, location] of before) {
    if (path === paths.guide) assert.notEqual(after.get(path), location);
    else assert.equal(after.get(path), location);
  }

  const unavailable = async (identity) => {
    reads.push(identity);
    throw new Error("Fixture source offline");
  };
  reads.length = 0;
  assert.deepEqual(
    await checkFiles(
      updated,
      { [second.commit]: offline, [first.commit]: offline },
      unavailable,
    ),
    after,
  );
  assert.deepEqual(
    await checkFiles(original, { [first.commit]: offline }, unavailable),
    before,
  );
  assert.deepEqual(reads, []);
});

test("the reader rejects alternate folder spellings at the skill's mixed-belt index", () => {
  const guide = skill("guide", "a".repeat(40));
  for (const path of [
    "",
    "./",
    "/",
    "..",
    "./skills/guide",
    "../skills/guide",
    "/skills/guide",
    "skills//guide",
    "skills/./guide",
    "skills/../guide",
    "skills/guide/",
    "skills/guide/.",
    "skills/guide/..",
    "skills\\guide",
    paths.limit + "x",
  ]) {
    const text = beltText([tool, { ...guide, path }], "1.0.0");
    for (const mode of ["local", "portable"]) {
      const result = readBelt(text, mode);
      assert.equal(
        result.ok,
        false,
        `${mode} accepted ${JSON.stringify(path)}`,
      );
      assert.deepEqual(
        result.problems.map((problem) => problem.field),
        ["items[1].path"],
      );
    }
  }
});
