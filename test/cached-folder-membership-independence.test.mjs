import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { collectBeltCommitEvidence } from "../packages/core/src/belt-commit-evidence.ts";
import { isTrustedCommit } from "../packages/core/src/commit-membership.ts";

const REPOSITORY = "example-org/skills";
const PATH_ALPHA = "skills/alpha";
const PATH_BETA = "skills/beta";
const MAIN_BRANCH = "main";
const BRANCH_TIP = "1".repeat(40);

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "cached-folder-membership-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const entryPath = join(dir, item.name);
      if (item.isDirectory()) await walk(entryPath);
      else found.push(relative(root, entryPath).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

function buildRepositoryRevision(label, contents, parents = []) {
  const trees = {};
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");

  const folderEntries = [];
  const folderFiles = new Map();

  for (const [folder, bodyText] of [
    [PATH_ALPHA, contents.alpha],
    [PATH_BETA, contents.beta],
  ]) {
    const name = folder.split("/").at(-1);
    const skillBytes = Buffer.from(bodyText);
    const skillBlob = objectId("blob", skillBytes);
    const folderBody = Buffer.concat([
      Buffer.from("100644 SKILL.md\0"),
      Buffer.from(skillBlob, "hex"),
    ]);
    const folderTree = objectId("tree", folderBody);
    trees[folderTree] = folderBody.toString("base64");
    folderEntries.push([name, folderTree]);
    folderFiles.set(folder, new Map([["SKILL.md", skillBytes]]));
  }

  folderEntries.sort(([left], [right]) => (left < right ? -1 : 1));
  const skillsBody = Buffer.concat(
    folderEntries.flatMap(([name, treeId]) => [
      Buffer.from(`40000 ${name}\0`),
      Buffer.from(treeId, "hex"),
    ]),
  );
  const skillsTree = objectId("tree", skillsBody);
  trees[skillsTree] = skillsBody.toString("base64");

  const rootBody = Buffer.concat([
    Buffer.from("40000 skills\0"),
    Buffer.from(skillsTree, "hex"),
  ]);
  const rootTree = objectId("tree", rootBody);
  trees[rootTree] = rootBody.toString("base64");

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const parentLines = parents.map((parent) => `parent ${parent}\n`).join("");
  const commitBody = Buffer.from(
    `tree ${rootTree}\n${parentLines}author ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBody);

  return {
    commit,
    snapshot(folder) {
      const files = folderFiles.get(folder);
      assert.ok(files, `unexpected folder ${folder}`);
      return {
        repository: REPOSITORY,
        folder,
        commit,
        complete: true,
        git: { commit: commitBody.toString("base64"), trees },
        entries: [...files].map(([path, bytes]) => ({
          path,
          kind: "file",
          executable: false,
          bytes,
        })),
      };
    },
    expectedFiles(folder) {
      const files = folderFiles.get(folder);
      assert.ok(files, `unexpected folder ${folder}`);
      return files;
    },
  };
}

function skill(name, repo, path, commit) {
  return { kind: "skill", name, repo, path, commit };
}

function tool(server) {
  return {
    kind: "tool",
    server,
    package: `npm:@example/${server}@1.0.0`,
    tools: [{ name: "ping", fingerprint: `sha256:${"0".repeat(64)}` }],
  };
}

async function assertCachedFolder(result, folder, revision) {
  const expected = revision.expectedFiles(folder);
  const expectedPaths = [...expected.keys()].sort();
  assert.deepEqual(result.identity, {
    repository: REPOSITORY,
    folder,
    commit: revision.commit,
  });
  assert.deepEqual(result.files, expectedPaths);
  assert.deepEqual(await listFiles(result.path), expectedPaths);
  for (const [path, bytes] of expected) {
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
  }
}

async function reopenAllOffline(cacheRoot, targets) {
  let readerCalls = 0;
  const offlineReader = async () => {
    readerCalls += 1;
    throw new Error("offline reader must not be called for cached folder");
  };
  const results = [];
  for (const { folder, revision } of targets) {
    const cached = await cacheSkillFolder({
      repository: REPOSITORY,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    await assertCachedFolder(cached, folder, revision);
    results.push(cached);
  }
  assert.equal(readerCalls, 0);
  return results;
}

test("valid offline cache hits never establish branch membership across offline, negative, and member evidence", async (t) => {
  const cacheRoot = await sandbox(t);
  const revA = buildRepositoryRevision("first revision", {
    alpha: "# Alpha v1\n",
    beta: "# Beta v1\n",
  });
  const revB = buildRepositoryRevision(
    "second revision",
    {
      alpha: "# Alpha v2\n",
      beta: "# Beta v2\n",
    },
    [revA.commit],
  );
  assert.notEqual(revA.commit, revB.commit);

  const cachedTargets = [
    { folder: PATH_ALPHA, revision: revA },
    { folder: PATH_BETA, revision: revA },
    { folder: PATH_ALPHA, revision: revB },
  ];

  // Warm the temporary cache from synthetic Git fixtures.
  const warmCalls = [];
  const warmed = [];
  for (const { folder, revision } of cachedTargets) {
    const result = await cacheSkillFolder({
      repository: REPOSITORY,
      folder,
      commit: revision.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        warmCalls.push({ ...identity });
        return revision.snapshot(identity.folder);
      },
    });
    await assertCachedFolder(result, folder, revision);
    warmed.push(result);
  }
  assert.deepEqual(warmCalls, [
    { repository: REPOSITORY, folder: PATH_ALPHA, commit: revA.commit },
    { repository: REPOSITORY, folder: PATH_BETA, commit: revA.commit },
    { repository: REPOSITORY, folder: PATH_ALPHA, commit: revB.commit },
  ]);

  // Confirm all three folders reopen cleanly with no reader available.
  const reopenedOffline = await reopenAllOffline(cacheRoot, cachedTargets);
  assert.deepEqual(
    reopenedOffline.map((entry) => entry.path),
    warmed.map((entry) => entry.path),
  );

  // Two paths at revA, a tool entry, and another revision of the same repo.
  const items = [
    skill("alpha-v1", `github.com/${REPOSITORY}`, PATH_ALPHA, revA.commit),
    tool("helper"),
    skill("beta-v1", REPOSITORY, PATH_BETA, revA.commit.toUpperCase()),
    skill("alpha-v2", REPOSITORY, PATH_ALPHA, revB.commit),
  ];

  // Step 1: Offline membership check. Valid cache hits still yield unknown.
  const offlineCalls = [];
  const offlineEvidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      offlineCalls.push({ repository, commit });
      if (commit === revA.commit) throw new Error("network unavailable");
      return { status: "unknown", reason: "offline" };
    },
  );
  assert.deepEqual(offlineCalls, [
    { repository: REPOSITORY, commit: revA.commit },
    { repository: REPOSITORY, commit: revB.commit },
  ]);
  assert.equal(offlineEvidence.status, "unknown");
  assert.equal(offlineEvidence.checkedGroups, 2);
  assert.equal(offlineEvidence.memberCount, 0);
  assert.equal(offlineEvidence.notMemberCount, 0);
  assert.equal(offlineEvidence.unknownCount, 3);
  assert.deepEqual(offlineEvidence.groups, [
    {
      repository: REPOSITORY,
      commit: revA.commit,
      membership: { status: "unknown", reason: "offline" },
      skillCount: 2,
    },
    {
      repository: REPOSITORY,
      commit: revB.commit,
      membership: { status: "unknown", reason: "offline" },
      skillCount: 1,
    },
  ]);
  assert.deepEqual(
    offlineEvidence.skills.map((entry) => ({
      index: entry.index,
      name: entry.name,
      path: entry.path,
      fullCommit: entry.fullCommit,
      status: entry.membership.status,
      trusted: isTrustedCommit(entry.membership),
    })),
    [
      {
        index: 0,
        name: "alpha-v1",
        path: PATH_ALPHA,
        fullCommit: revA.commit,
        status: "unknown",
        trusted: false,
      },
      {
        index: 2,
        name: "beta-v1",
        path: PATH_BETA,
        fullCommit: revA.commit,
        status: "unknown",
        trusted: false,
      },
      {
        index: 3,
        name: "alpha-v2",
        path: PATH_ALPHA,
        fullCommit: revB.commit,
        status: "unknown",
        trusted: false,
      },
    ],
  );
  await reopenAllOffline(cacheRoot, cachedTargets);

  // Step 2: Negative result for revB while revA stays offline.
  const negativeCalls = [];
  const negativeEvidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      negativeCalls.push({ repository, commit });
      if (commit === revB.commit) {
        return { status: "not-member", branch: MAIN_BRANCH, tip: BRANCH_TIP };
      }
      return { status: "unknown", reason: "offline" };
    },
  );
  assert.deepEqual(negativeCalls, [
    { repository: REPOSITORY, commit: revA.commit },
    { repository: REPOSITORY, commit: revB.commit },
  ]);
  assert.equal(negativeEvidence.status, "has-not-member");
  assert.equal(negativeEvidence.checkedGroups, 2);
  assert.equal(negativeEvidence.memberCount, 0);
  assert.equal(negativeEvidence.notMemberCount, 1);
  assert.equal(negativeEvidence.unknownCount, 2);
  assert.deepEqual(negativeEvidence.groups, [
    {
      repository: REPOSITORY,
      commit: revA.commit,
      membership: { status: "unknown", reason: "offline" },
      skillCount: 2,
    },
    {
      repository: REPOSITORY,
      commit: revB.commit,
      membership: {
        status: "not-member",
        branch: MAIN_BRANCH,
        tip: BRANCH_TIP,
      },
      skillCount: 1,
    },
  ]);
  assert.ok(
    negativeEvidence.skills.every(
      (entry) => !isTrustedCommit(entry.membership),
    ),
  );
  await reopenAllOffline(cacheRoot, cachedTargets);

  // Step 3: Supplied member evidence for revA while revB remains not-member.
  const mixedCalls = [];
  const mixedEvidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      mixedCalls.push({ repository, commit });
      return {
        status: commit === revA.commit ? "member" : "not-member",
        branch: MAIN_BRANCH,
        tip: BRANCH_TIP,
      };
    },
  );
  assert.deepEqual(mixedCalls, [
    { repository: REPOSITORY, commit: revA.commit },
    { repository: REPOSITORY, commit: revB.commit },
  ]);
  assert.equal(mixedEvidence.status, "has-not-member");
  assert.equal(mixedEvidence.checkedGroups, 2);
  assert.equal(mixedEvidence.memberCount, 2);
  assert.equal(mixedEvidence.notMemberCount, 1);
  assert.equal(mixedEvidence.unknownCount, 0);
  assert.deepEqual(mixedEvidence.groups, [
    {
      repository: REPOSITORY,
      commit: revA.commit,
      membership: { status: "member", branch: MAIN_BRANCH, tip: BRANCH_TIP },
      skillCount: 2,
    },
    {
      repository: REPOSITORY,
      commit: revB.commit,
      membership: {
        status: "not-member",
        branch: MAIN_BRANCH,
        tip: BRANCH_TIP,
      },
      skillCount: 1,
    },
  ]);
  assert.deepEqual(
    mixedEvidence.skills.map((entry) => ({
      name: entry.name,
      trusted: isTrustedCommit(entry.membership),
    })),
    [
      { name: "alpha-v1", trusted: true },
      { name: "beta-v1", trusted: true },
      { name: "alpha-v2", trusted: false },
    ],
  );

  // Step 4: Supplied member evidence for both revisions yields all-members.
  const memberCalls = [];
  const memberEvidence = await collectBeltCommitEvidence(
    items,
    async (repository, commit) => {
      memberCalls.push({ repository, commit });
      return { status: "member", branch: MAIN_BRANCH, tip: BRANCH_TIP };
    },
  );
  assert.deepEqual(memberCalls, [
    { repository: REPOSITORY, commit: revA.commit },
    { repository: REPOSITORY, commit: revB.commit },
  ]);
  assert.equal(memberEvidence.status, "all-members");
  assert.equal(memberEvidence.checkedGroups, 2);
  assert.equal(memberEvidence.memberCount, 3);
  assert.equal(memberEvidence.notMemberCount, 0);
  assert.equal(memberEvidence.unknownCount, 0);
  assert.deepEqual(memberEvidence.groups, [
    {
      repository: REPOSITORY,
      commit: revA.commit,
      membership: { status: "member", branch: MAIN_BRANCH, tip: BRANCH_TIP },
      skillCount: 2,
    },
    {
      repository: REPOSITORY,
      commit: revB.commit,
      membership: { status: "member", branch: MAIN_BRANCH, tip: BRANCH_TIP },
      skillCount: 1,
    },
  ]);
  assert.ok(
    memberEvidence.skills.every((entry) => isTrustedCommit(entry.membership)),
  );

  // Earlier evidence results are unaffected by later calls, and cache stays valid offline.
  assert.equal(offlineEvidence.status, "unknown");
  assert.equal(negativeEvidence.status, "has-not-member");
  assert.equal(mixedEvidence.status, "has-not-member");
  await reopenAllOffline(cacheRoot, cachedTargets);
});
