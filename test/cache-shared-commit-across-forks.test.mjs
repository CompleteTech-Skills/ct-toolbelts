import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const folder = "skills/example";
const repositoryA = "example-org/fork-a";
const repositoryB = "example-org/fork-b";

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "shared-commit-forks-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function listFiles(root) {
  const found = [];
  async function walk(dir) {
    for (const item of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, item.name);
      if (item.isDirectory()) await walk(path);
      else found.push(relative(root, path).split(sep).join("/"));
    }
  }
  await walk(root);
  return found.sort();
}

function buildFixture() {
  const objectId = (type, bytes) =>
    createHash("sha1")
      .update(Buffer.from(`${type} ${bytes.length}\0`))
      .update(bytes)
      .digest("hex");

  function revision(label, nestedText, parents = []) {
    const trees = {};
    const files = new Map([
      ["SKILL.md", Buffer.from("# Shared synthetic skill\n")],
      ["references/nested.md", Buffer.from(nestedText)],
    ]);
    const nestedBlob = objectId("blob", files.get("references/nested.md"));
    const referencesBody = Buffer.concat([
      Buffer.from("100644 nested.md\0"),
      Buffer.from(nestedBlob, "hex"),
    ]);
    const referencesTree = objectId("tree", referencesBody);
    trees[referencesTree] = referencesBody.toString("base64");
    const skillBlob = objectId("blob", files.get("SKILL.md"));
    const folderBody = Buffer.concat([
      Buffer.from("100644 SKILL.md\0"),
      Buffer.from(skillBlob, "hex"),
      Buffer.from("40000 references\0"),
      Buffer.from(referencesTree, "hex"),
    ]);
    const folderTree = objectId("tree", folderBody);
    trees[folderTree] = folderBody.toString("base64");
    const skillsBody = Buffer.concat([
      Buffer.from("40000 example\0"),
      Buffer.from(folderTree, "hex"),
    ]);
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
      snapshot: {
        repository: repositoryA,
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
      },
      expected: files,
    };
  }

  const common = revision("common ancestor", "common nested bytes\n");
  const diverged = revision(
    "fork B diverged",
    "fork B changed nested bytes\n",
    [common.commit],
  );
  const unavailable = revision(
    "unavailable later",
    "never cached nested bytes\n",
    [common.commit],
  );
  assert.equal(common.commit.length, 40);
  return { common, diverged, unavailable };
}

async function assertCachedTree(result, repository, fixture) {
  const expectedPaths = [...fixture.expected.keys()].sort();
  assert.deepEqual(result.identity, {
    repository,
    folder,
    commit: fixture.commit,
  });
  assert.deepEqual(result.files, expectedPaths);
  assert.deepEqual(await listFiles(result.path), expectedPaths);
  for (const [path, bytes] of fixture.expected) {
    assert.deepEqual(
      await readFile(join(result.path, ...path.split("/"))),
      bytes,
    );
  }
}

test("keeps exact folder revisions separate across repositories sharing a commit", async (t) => {
  const cacheRoot = await sandbox(t);
  const fixture = buildFixture();
  const readCalls = [];
  const readSnapshot = async (identity) => {
    readCalls.push({ ...identity });
    const revision =
      identity.commit === fixture.common.commit
        ? fixture.common
        : identity.commit === fixture.diverged.commit
          ? fixture.diverged
          : undefined;
    assert.ok(revision, `unexpected requested commit ${identity.commit}`);
    return { ...revision.snapshot, repository: identity.repository };
  };

  const original = await cacheSkillFolder({
    repository: repositoryA,
    folder,
    commit: fixture.common.commit,
    cacheRoot,
    readSnapshot,
  });
  await assertCachedTree(original, repositoryA, fixture.common);

  const forkCommon = await cacheSkillFolder({
    repository: repositoryB,
    folder,
    commit: fixture.common.commit,
    cacheRoot,
    readSnapshot,
  });
  await assertCachedTree(forkCommon, repositoryB, fixture.common);

  const diverged = await cacheSkillFolder({
    repository: repositoryB,
    folder,
    commit: fixture.diverged.commit,
    cacheRoot,
    readSnapshot,
  });
  await assertCachedTree(diverged, repositoryB, fixture.diverged);
  assert.deepEqual(readCalls, [
    { repository: repositoryA, folder, commit: fixture.common.commit },
    { repository: repositoryB, folder, commit: fixture.common.commit },
    { repository: repositoryB, folder, commit: fixture.diverged.commit },
  ]);

  await assert.rejects(
    cacheSkillFolder({
      repository: repositoryA,
      folder,
      commit: fixture.unavailable.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        assert.deepEqual(identity, {
          repository: repositoryA,
          folder,
          commit: fixture.unavailable.commit,
        });
        throw new Error("later revision unavailable");
      },
    }),
    /later revision unavailable/,
  );

  let offlineCalls = 0;
  const offlineReader = async () => {
    offlineCalls++;
    throw new Error("offline reader was contacted");
  };
  for (const [repository, target] of [
    [repositoryA, fixture.common],
    [repositoryB, fixture.diverged],
    [repositoryA, fixture.common],
    [repositoryB, fixture.diverged],
  ]) {
    const reopened = await cacheSkillFolder({
      repository,
      folder,
      commit: target.commit,
      cacheRoot,
      readSnapshot: offlineReader,
    });
    await assertCachedTree(reopened, repository, target);
  }
  assert.equal(offlineCalls, 0);
});
