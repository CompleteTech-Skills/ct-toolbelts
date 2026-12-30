import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

test("compares verified cached pins offline and leaves both reusable", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "folder-offline-diff-"));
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
  await write("SKILL.md", "base\n");
  await write("same-mode.md", "same\n");
  await write("mode-only", "mode\n");
  await write("both", "old\n");
  await write("binary", Buffer.from([0, 255, 1]));
  await write("replace", "file\n");
  git(repositoryPath, "add", folder);
  // Set Git's executable bit in the index so this fixture has the same tree
  // on filesystems that do not preserve POSIX file modes (including Windows).
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/mode-only`);
  git(repositoryPath, "update-index", "--chmod=-x", `${folder}/both`);
  git(repositoryPath, "commit", "--quiet", "-m", "first");
  const first = git(repositoryPath, "rev-parse", "HEAD").toString().trim();
  git(
    repositoryPath,
    "commit",
    "--quiet",
    "--allow-empty",
    "-m",
    "same tree new pin",
  );
  const sameTree = git(repositoryPath, "rev-parse", "HEAD").toString().trim();
  assert.notEqual(first, sameTree);

  await write("SKILL.md", "base\n");
  await write("same-mode.md", "changed\n");
  await write("mode-only", "mode\n");
  await write("both", "new\n");
  await write("binary", Buffer.from([0, 254, 1]));
  await rm(join(repositoryPath, folder, "replace"));
  await write("replace/child", "now a directory\n");
  await write("added", "new file\n");
  git(repositoryPath, "add", "-A", folder);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/mode-only`);
  git(repositoryPath, "update-index", "--chmod=+x", `${folder}/both`);
  git(repositoryPath, "commit", "--quiet", "-m", "second");
  const second = git(repositoryPath, "rev-parse", "HEAD").toString().trim();
  const repository = "example-org/synthetic";
  const oldIdentity = { repository, folder, commit: first };
  const sameIdentity = { repository, folder, commit: sameTree };
  const newIdentity = { repository, folder, commit: second };
  const snapshots = new Map(
    [oldIdentity, sameIdentity, newIdentity].map((identity) => [
      identity.commit,
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  const cache = (identity, reader) =>
    cacheSkillFolder({
      ...identity,
      cacheRoot,
      readSnapshot:
        reader ?? (async (requested) => snapshots.get(requested.commit)),
    });
  await cache(oldIdentity);
  await cache(sameIdentity);
  await cache(newIdentity);
  const offline = async () => {
    throw new Error("offline sentinel");
  };

  const unchanged = await compareCachedSkillFolderRevisions({
    from: oldIdentity,
    to: sameIdentity,
    cacheRoot,
  });
  assert.equal(unchanged.complete, true);
  assert.deepEqual(unchanged.added, []);
  assert.deepEqual(unchanged.removed, []);
  assert.deepEqual(unchanged.byteChanged, []);
  assert.deepEqual(unchanged.executableOnly, []);

  const diff = await compareCachedSkillFolderRevisions({
    from: oldIdentity,
    to: newIdentity,
    cacheRoot,
  });
  assert.deepEqual(diff.identities, { from: oldIdentity, to: newIdentity });
  assert.deepEqual(diff.added, ["added", "replace/child"]);
  assert.deepEqual(diff.removed, ["replace"]);
  assert.deepEqual(diff.byteChanged, ["binary", "both", "same-mode.md"]);
  assert.deepEqual(diff.executableOnly, ["mode-only"]);
  assert.deepEqual(diff.executableChanged, ["both"]);

  const missingIdentity = { repository, folder, commit: "a".repeat(40) };
  const incomplete = await compareCachedSkillFolderRevisions({
    from: missingIdentity,
    to: newIdentity,
    cacheRoot,
  });
  assert.equal(incomplete.complete, false);
  assert.deepEqual(incomplete.missing, [missingIdentity]);
  assert.deepEqual(incomplete.identities, {
    from: missingIdentity,
    to: newIdentity,
  });

  for (const identity of [oldIdentity, sameIdentity, newIdentity]) {
    const reopened = await cache(identity, offline);
    assert.deepEqual(reopened.identity, identity);
  }
  await assert.rejects(cache(missingIdentity, offline), /offline sentinel/);
  assert.deepEqual(
    await readFile(join((await cache(oldIdentity, offline)).path, "replace")),
    Buffer.from("file\n"),
  );
});
