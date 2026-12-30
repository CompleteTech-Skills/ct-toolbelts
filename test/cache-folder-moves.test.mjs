import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

function git(repositoryPath, ...args) {
  return execFileSync("git", ["-C", repositoryPath, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function snapshotFromGit(repositoryPath, identity) {
  const commitBytes = git(
    repositoryPath,
    "cat-file",
    "commit",
    identity.commit,
  );
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(
    commitBytes.toString("utf8"),
  )?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  let folderTree = rootTree;

  for (const segment of identity.folder.split("/")) {
    const raw = git(repositoryPath, "cat-file", "tree", folderTree);
    trees[folderTree] = raw.toString("base64");
    const child = parseTree(raw).find(
      (entry) => entry.name === segment && entry.mode === "40000",
    );
    if (!child) throw new Error(`Folder missing: ${identity.folder}`);
    folderTree = child.id;
  }

  const visit = (treeId, prefix = "") => {
    const raw = git(repositoryPath, "cat-file", "tree", treeId);
    trees[treeId] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") visit(entry.id, path);
      else if (entry.mode === "100644" || entry.mode === "100755") {
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(repositoryPath, "cat-file", "blob", entry.id),
        });
      }
    }
  };
  visit(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

function parseTree(raw) {
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const field = raw.toString("utf8", offset, end);
    const space = field.indexOf(" ");
    const mode = field.slice(0, space);
    const name = field.slice(space + 1);
    const id = raw.subarray(end + 1, end + 21).toString("hex");
    entries.push({ mode, name, id });
    offset = end + 21;
  }
  return entries;
}

test("cache keeps skill identities distinct across a folder move", async (t) => {
  const temporary = await mkdtemp(join(tmpdir(), "cache-folder-moves-"));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repository");
  const cacheRoot = join(temporary, "cache");
  await mkdir(repositoryPath);
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const originalFolder = "skills/original";
  const movedFolder = "skills/moved";
  const oldBytes = new Map([
    ["SKILL.md", Buffer.from("original skill bytes\n")],
    ["references/guide.md", Buffer.from("original guide bytes\n")],
  ]);
  const newBytes = new Map([
    ["SKILL.md", Buffer.from("replacement skill bytes\n")],
    ["references/guide.md", Buffer.from("replacement guide bytes\n")],
  ]);
  const writeFolder = async (folder, files) => {
    for (const [path, bytes] of files) {
      const target = join(repositoryPath, folder, path);
      await mkdir(join(target, ".."), { recursive: true });
      await writeFile(target, bytes);
    }
  };
  await writeFolder(originalFolder, oldBytes);
  git(repositoryPath, "add", "skills");
  git(repositoryPath, "commit", "--quiet", "-m", "add original skill");
  const firstCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString("utf8")
    .trim();

  await writeFolder(originalFolder, newBytes);
  await writeFolder(movedFolder, oldBytes);
  git(repositoryPath, "add", "skills");
  git(repositoryPath, "commit", "--quiet", "-m", "move original skill");
  const secondCommit = git(repositoryPath, "rev-parse", "HEAD")
    .toString("utf8")
    .trim();

  const repository = "example-org/synthetic-skills";
  const identities = [
    { repository, folder: originalFolder, commit: firstCommit },
    { repository, folder: originalFolder, commit: secondCommit },
    { repository, folder: movedFolder, commit: secondCommit },
  ];
  const snapshots = new Map(
    identities.map((identity) => [
      JSON.stringify(identity),
      snapshotFromGit(repositoryPath, identity),
    ]),
  );
  const calls = [];
  const readSnapshot = async (identity) => {
    calls.push(identity);
    const snapshot = snapshots.get(JSON.stringify(identity));
    return snapshot ?? snapshotFromGit(repositoryPath, identity);
  };
  const open = (identity, reader = readSnapshot) =>
    cacheSkillFolder({ ...identity, cacheRoot, readSnapshot: reader });
  const expectedBytes = [oldBytes, newBytes, oldBytes];
  const assertFiles = async (cached, files) => {
    assert.deepEqual(cached.files, [...files.keys()].sort());
    for (const [path, bytes] of files)
      assert.deepEqual(await readFile(join(cached.path, path)), bytes);
  };

  const filled = new Map();
  for (const [index, identity] of identities.entries()) {
    const cached = await open(identity);
    filled.set(JSON.stringify(identity), cached);
    await assertFiles(cached, expectedBytes[index]);
  }
  assert.deepEqual(calls, identities);

  const unexpectedMisses = [];
  const offlineReader = async (identity) => {
    unexpectedMisses.push(identity);
    throw new Error("unexpected offline cache miss");
  };
  for (const index of [2, 0, 1]) {
    const identity = identities[index];
    const cached = await open(identity, offlineReader);
    assert.deepEqual(cached, filled.get(JSON.stringify(identity)));
    await assertFiles(cached, expectedBytes[index]);
  }
  assert.deepEqual(unexpectedMisses, []);

  const missing = {
    repository,
    folder: movedFolder,
    commit: firstCommit,
  };
  await assert.rejects(open(missing), /Folder missing: skills\/moved/);
  assert.deepEqual(calls, [...identities, missing]);
  for (const index of [1, 2, 0]) {
    const identity = identities[index];
    const cached = await open(identity, offlineReader);
    assert.deepEqual(cached, filled.get(JSON.stringify(identity)));
    await assertFiles(cached, expectedBytes[index]);
  }
  assert.deepEqual(unexpectedMisses, []);
});
