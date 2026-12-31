import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareCachedSkillFolderRevisions } from "../packages/core/src/folder-offline-revision-diff.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(directory, ...args) {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snapshotFromGit(directory, identity) {
  const commitBytes = git(directory, "cat-file", "commit", identity.commit);
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(commitBytes.toString())?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  const parseTree = (raw) => {
    const parsed = [];
    for (let offset = 0; offset < raw.length;) {
      const end = raw.indexOf(0, offset);
      const header = raw.toString("utf8", offset, end);
      const space = header.indexOf(" ");
      parsed.push({
        mode: header.slice(0, space),
        name: header.slice(space + 1),
        id: raw.subarray(end + 1, end + 21).toString("hex"),
      });
      offset = end + 21;
    }
    return parsed;
  };
  const walk = (id, prefix = "") => {
    const raw = git(directory, "cat-file", "tree", id);
    trees[id] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") walk(entry.id, path);
      else
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(directory, "cat-file", "blob", entry.id),
        });
    }
  };
  let folderTree = rootTree;
  for (const segment of identity.folder.split("/")) {
    const raw = git(directory, "cat-file", "tree", folderTree);
    trees[folderTree] = raw.toString("base64");
    folderTree = parseTree(raw).find((entry) => entry.name === segment)?.id;
    assert.ok(folderTree);
  }
  walk(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

async function fixture(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "pin-snapshot-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  await mkdir(repositoryPath);
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");
  const folder = "skills/demo";
  const write = async (path, bytes) => {
    const target = join(repositoryPath, folder, ...path.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, bytes);
  };
  await write("SKILL.md", "synthetic fixture\n");
  await write("changed", "old bytes\n");
  await write("mode", "same bytes\n");
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "old snapshot");
  const oldCommit = git(repositoryPath, "rev-parse", "HEAD").toString().trim();
  await write("SKILL.md", "synthetic fixture\n");
  await write("changed", "new bytes\n");
  git(repositoryPath, "add", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode`);
  git(repositoryPath, "commit", "--quiet", "-m", "new snapshot");
  const newCommit = git(repositoryPath, "rev-parse", "HEAD").toString().trim();
  const repository = "example-org/synthetic";
  const from = { repository, folder, commit: oldCommit };
  const to = { repository, folder, commit: newCommit };
  const missing = { repository, folder, commit: "a".repeat(40) };
  const snapshots = new Map(
    [from, to].map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  for (const identity of [from, to]) {
    await cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot: async (requested) => snapshots.get(requested.commit),
    });
  }
  return { cacheRoot, from, to, missing };
}

const reverse = (result) => ({
  added: result.removed,
  removed: result.added,
  byteChanged: result.byteChanged,
  executableOnly: result.executableOnly,
  executableChanged: result.executableChanged,
});

test("snapshots both pins and cache root before the first await", async (t) => {
  const { cacheRoot, from, to } = await fixture(t);
  const options = {
    from: { ...from },
    to: { ...to },
    cacheRoot,
  };
  const pending = compareCachedSkillFolderRevisions(options);
  options.from.commit = "a".repeat(40);
  options.from.folder = "mutated/from";
  options.to.repository = "mutated/repository";
  options.to.commit = "b".repeat(40);
  options.cacheRoot = join(cacheRoot, "wrong");
  const result = await pending;
  assert.equal(result.complete, true);
  assert.deepEqual(result.identities, { from, to });
  assert.deepEqual(result.byteChanged, ["changed"]);
  assert.deepEqual(result.executableOnly, ["mode"]);
  assert.deepEqual(result.executableChanged, []);

  options.from.commit = "c".repeat(40);
  options.to.folder = "mutated/after";
  assert.deepEqual(result.identities, { from, to });
  assert.deepEqual(
    await compareCachedSkillFolderRevisions({ from, to, cacheRoot }),
    result,
  );
});

test("compares both directions and concurrent calls sharing mutable inputs", async (t) => {
  const { cacheRoot, from, to } = await fixture(t);
  const options = { from: { ...from }, to: { ...to }, cacheRoot };
  const forwardPending = compareCachedSkillFolderRevisions(options);
  const backwardPending = compareCachedSkillFolderRevisions({
    from: options.to,
    to: options.from,
    cacheRoot: options.cacheRoot,
  });
  options.from.commit = "c".repeat(40);
  options.to.commit = "d".repeat(40);
  const [forward, backward] = await Promise.all([
    forwardPending,
    backwardPending,
  ]);
  assert.equal(forward.complete, true);
  assert.equal(backward.complete, true);
  assert.deepEqual(reverse(forward), {
    added: backward.added,
    removed: backward.removed,
    byteChanged: backward.byteChanged,
    executableOnly: backward.executableOnly,
    executableChanged: backward.executableChanged,
  });
  assert.deepEqual(forward.identities, { from, to });
  assert.deepEqual(backward.identities, { from: to, to: from });
});

test("returns detached exact identities for a missing pin", async (t) => {
  const { cacheRoot, from, missing } = await fixture(t);
  const options = { from: { ...missing }, to: { ...from }, cacheRoot };
  const pending = compareCachedSkillFolderRevisions(options);
  options.from.commit = "e".repeat(40);
  options.to.folder = "mutated";
  const result = await pending;
  assert.equal(result.complete, false);
  assert.deepEqual(result.identities, { from: missing, to: from });
  assert.deepEqual(result.missing, [missing]);
  options.from.folder = "later mutation";
  assert.deepEqual(result.missing, [missing]);
});
